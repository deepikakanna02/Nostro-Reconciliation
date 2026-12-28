import { createServer } from 'node:http';
import { config } from '../config.js';
import { pool } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { registry } from '../lib/metrics.js';
import { ensurePartitions } from '../lib/migrate.js';
import { closeQueues } from '../lib/queues.js';
import { redis } from '../lib/redis.js';
import { startWorker } from './runtime.js';

await ensurePartitions();
const runtime = startWorker();
const metrics = createServer(async (_req, res) => {
  res.setHeader('Content-Type', registry.contentType);
  res.end(await registry.metrics());
}).listen(config.WORKER_METRICS_PORT);
logger.info('worker started');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    setTimeout(() => process.exit(1), 25_000).unref();
    metrics.close();
    await runtime.stop();
    await closeQueues();
    redis.disconnect();
    await pool.end();
    process.exit(0);
  });
}
