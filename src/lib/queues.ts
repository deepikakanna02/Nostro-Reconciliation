import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { config } from '../config.js';

export type QueueName = 'ingest' | 'reconcile';
export interface IngestJob { fileId: string }
export interface ReconcileJob { accountId: number }
export interface DeadJob { queue: QueueName; payload: object; error: string; failedAt: string }

const url = new URL(config.REDIS_URL);
export const queueConnection: ConnectionOptions = {
  host: url.hostname,
  port: Number(url.port || 6379),
  db: Number(url.pathname.slice(1) || 0),
  ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
  maxRetriesPerRequest: null,
};

export const jobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 500 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 1000 },
};

const open = new Map<string, Queue>();

/** Queues connect on first use, so the API doesn't need Redis just to start. */
export function queue(name: QueueName | 'dead-letter' | 'maintenance'): Queue {
  let q = open.get(name);
  if (!q) {
    q = new Queue(name, { connection: queueConnection, defaultJobOptions: jobOptions });
    q.on('error', () => { /* reconnects by itself */ });
    open.set(name, q);
  }
  return q;
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...open.values()].map((q) => q.close()));
  open.clear();
}
