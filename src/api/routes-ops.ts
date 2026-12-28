import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { withTx } from '../lib/db.js';
import { AppError } from '../lib/errors.js';
import { queue, type DeadJob } from '../lib/queues.js';
import { enqueue } from '../lib/outbox.js';
import { requireRole } from './auth.js';

export const opsRoutes = Router();

opsRoutes.get('/ops/queues', requireRole('admin'), async (_req, res) => {
  const names = ['ingest', 'reconcile', 'dead-letter'] as const;
  const counts = await Promise.all(names.map((n) => queue(n).getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed')));
  res.json(Object.fromEntries(names.map((n, i) => [n, counts[i]])));
});

opsRoutes.get('/ops/dead-letter', requireRole('admin'), async (_req, res) => {
  const jobs = await queue('dead-letter').getJobs(['waiting'], 0, 99);
  res.json({ items: jobs.map((j) => ({ id: j.id, ...(j.data as DeadJob) })) });
});

opsRoutes.post('/ops/dead-letter/:id/retry', requireRole('admin'), async (req, res) => {
  const jobId = z.string().parse(req.params.id);
  const job = await queue('dead-letter').getJob(jobId);
  if (!job) throw new AppError(404, 'NOT_FOUND', 'No such dead job');
  const dead = job.data as DeadJob;
  // Queue it again first, then remove it. A crash in between repeats the job, which is safe.
  await withTx(async (db) => {
    await enqueue(db, dead.queue as 'reconcile', [dead.payload as { accountId: number }]);
    await audit(db, { actorId: req.user!.id, action: 'JOB_RETRIED', entity: 'job', entityId: jobId, details: { queue: dead.queue } });
  });
  await job.remove();
  res.status(202).json({ status: 'queued' });
});
