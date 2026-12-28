import { Redis } from 'ioredis';
import { config } from '../config.js';

// Used for cache and rate limits only. It fails fast, so a Redis outage degrades requests
// instead of hanging them. BullMQ opens its own connections.
export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  commandTimeout: 500,
  retryStrategy: (n) => Math.min(n * 200, 2000),
});
redis.on('error', () => { /* callers handle failures; ioredis reconnects */ });
