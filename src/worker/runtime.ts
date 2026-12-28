import { Worker, type Job } from 'bullmq';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';
import { deadJobs, jobDuration } from '../lib/metrics.js';
import { relayOutbox } from '../lib/outbox.js';
import { queue as openQueue, queueConnection, type DeadJob, type IngestJob, type QueueName, type ReconcileJob } from '../lib/queues.js';
import { ingestFile } from './ingest.js';
import { pool } from '../lib/db.js';
import { runMaintenance } from './maintenance.js';
import { reconcileAccount } from './reconcile.js';

function timed<T>(queue: string, run: (job: Job<T>) => Promise<object>) {
  return async (job: Job<T>) => {
    const end = jobDuration.startTimer({ queue });
    try {
      const result = await run(job);
      const seconds = end({ result: 'ok' });
      logger.info({ queue, job: job.id, ms: Math.round(seconds * 1000), ...result }, 'job done');
      return result;
    } catch (err) {
      end({ result: 'error' });
      throw err;
    }
  };
}

/** Out of retries: park it where an admin can see it and send it back. */
async function buryJob(queue: QueueName, job: Job, err: Error): Promise<void> {
  const dead: DeadJob = { queue, payload: job.data as object, error: err.message, failedAt: new Date().toISOString() };
  await openQueue('dead-letter').add('dead', dead, { jobId: `dead-${queue}-${job.id}` });
  await pool.query("INSERT INTO alerts (kind, subject, message) VALUES ('JOB_FAILED', $1, $2) ON CONFLICT DO NOTHING", [
    `${queue}/${job.id}`, `A ${queue} job failed ${job.attemptsMade} times: ${err.message}`.slice(0, 500),
  ]);
  deadJobs.inc({ queue });
}

export interface Runtime { stop(): Promise<void> }

export function startWorker(): Runtime {
  // If a worker dies, another takes over its job once the lock runs out. Running jobs keep renewing theirs.
  const recovery = { lockDuration: 15_000, stalledInterval: 5_000, maxStalledCount: 3 };
  const workers = [
    new Worker<IngestJob>('ingest', timed('ingest', async (job) => ({ file: job.data.fileId, rows: await ingestFile(job.data.fileId) })), {
      connection: queueConnection, ...recovery, concurrency: 1,
    }),
    new Worker<ReconcileJob>('reconcile', timed('reconcile', async (job) => ({ account: job.data.accountId, ...(await reconcileAccount(job.data.accountId)) })), {
      connection: queueConnection, ...recovery, concurrency: config.RECONCILE_CONCURRENCY,
    }),
    new Worker('maintenance', timed('maintenance', runMaintenance), { connection: queueConnection }),
  ];
  for (const w of workers) {
    w.on('error', (err) => logger.warn({ err: err.message }, 'queue connection problem'));
    w.on('failed', (job, err) => {
      logger.error({ queue: w.name, job: job?.id, attempt: job?.attemptsMade, err }, 'job failed');
      if (job && w.name !== 'maintenance' && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        void buryJob(w.name as QueueName, job, err).catch((e: Error) => logger.error({ err: e }, 'could not store the dead job'));
      }
    });
  }
  // One schedule shared by all workers, however many there are.
  void openQueue('maintenance').upsertJobScheduler('every-minute', { every: 60_000 }, { opts: { attempts: 1, removeOnComplete: 10, removeOnFail: 10 } })
    .catch((err: Error) => logger.warn({ err: err.message }, 'could not schedule maintenance'));

  let running = true;
  const relay = (async () => {
    while (running) {
      const sent = await relayOutbox().catch((err: Error) => { logger.warn({ err: err.message }, 'outbox relay failed'); return 0; });
      if (sent === 0) await new Promise((r) => setTimeout(r, 200));
    }
  })();

  return {
    async stop() {
      running = false;
      await relay;
      await Promise.all(workers.map((w) => w.close())); // waits for running jobs
    },
  };
}
