// Gives each test file its own database and Redis index, so files run side by side.
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll } from 'vitest';

const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://nostro:nostro@localhost:55432/nostro';
const redisUrl = `${process.env.TEST_REDIS_URL ?? 'redis://localhost:56379'}/${Number(process.env.VITEST_POOL_ID ?? 1) % 16}`;
const name = `test_${randomBytes(6).toString('hex')}`;

const admin = new pg.Client(adminUrl);
await admin.connect();
await admin.query(`CREATE DATABASE ${name}`);
await admin.end();
const r = new Redis(redisUrl);
await r.flushdb();
r.disconnect();

const url = new URL(adminUrl);
url.pathname = `/${name}`;
Object.assign(process.env, {
  DATABASE_URL: url.toString(), REDIS_URL: redisUrl, LOG_LEVEL: 'silent',
  UPLOAD_DIR: mkdtempSync(path.join(tmpdir(), 'nostro-')),
  RATE_LIMIT_PER_MINUTE: '100000', LOGIN_LIMIT_PER_MINUTE: '100000',
});

const { migrate } = await import('../src/lib/migrate.js');
await migrate();

afterAll(async () => {
  const { pool } = await import('../src/lib/db.js');
  const { redis } = await import('../src/lib/redis.js');
  const { closeQueues } = await import('../src/lib/queues.js');
  await closeQueues();
  redis.disconnect();
  await pool.end();
  const c = new pg.Client(adminUrl);
  await c.connect();
  await c.query(`DROP DATABASE ${name} WITH (FORCE)`);
  await c.end();
});
