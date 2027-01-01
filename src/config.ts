import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  WORKER_METRICS_PORT: z.coerce.number().default(4001),
  DATABASE_URL: z.string().default('postgres://nostro:nostro@localhost:5432/nostro'),
  DB_POOL_SIZE: z.coerce.number().default(10),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().default('dev-only-secret-dev-only-secret-dev'),
  JWT_TTL_SECONDS: z.coerce.number().default(3600),
  UPLOAD_DIR: z.string().default('./data/uploads'),
  MAX_UPLOAD_MB: z.coerce.number().default(200),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().default(300),
  LOGIN_LIMIT_PER_MINUTE: z.coerce.number().default(10),
  // Reverse proxies in front of the API. Needed to see the real client address.
  TRUST_PROXY_HOPS: z.coerce.number().default(0),
  CACHE_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  STATS_TTL_SECONDS: z.coerce.number().default(30),
  RECONCILE_CONCURRENCY: z.coerce.number().default(2),
  // The built website. Left out when the folder doesn't exist.
  WEB_DIR: z.string().default('./web/dist'),
  // Set only on a public demo: it is shown to every visitor so they can sign in as the sample users.
  DEMO_PASSWORD: z.string().optional().transform((v) => v || null),
  LOG_LEVEL: z.string().default('info'),
});

export const config = schema.parse(process.env);

if (config.NODE_ENV === 'production' && (!process.env.JWT_SECRET || config.JWT_SECRET.length < 32)) {
  throw new Error('JWT_SECRET must be set to at least 32 characters in production');
}
