import { config } from '../config.js';
import { pool } from '../lib/db.js';
import { logger } from '../lib/logger.js';
import { closeQueues } from '../lib/queues.js';
import { redis } from '../lib/redis.js';
import { buildApp } from './app.js';

const server = buildApp().listen(config.PORT, () => logger.info({ port: config.PORT }, 'api listening'));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    // Stop taking connections, finish the open requests, then leave.
    server.close(async () => {
      await closeQueues();
      redis.disconnect();
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
