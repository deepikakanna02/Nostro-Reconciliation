import { config } from '../config.js';
import { redis } from './redis.js';
import { cacheReads } from './metrics.js';

const VERSION_KEY = 'stats:version';
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Cache-aside with a version in the key. A change bumps the version, so later reads miss and
 * recompute. A slow reader can only write to the version it started from, never over a newer one.
 * If Redis is down, everything still works from the database.
 */
export async function cachedStats<T>(name: string, compute: () => Promise<T>): Promise<{ value: T; cache: 'hit' | 'miss' | 'off' }> {
  if (!config.CACHE_ENABLED) return { value: await compute(), cache: 'off' };
  let key: string;
  try {
    key = `stats:${(await redis.get(VERSION_KEY)) ?? '0'}:${name}`;
    const hit = await redis.get(key);
    if (hit !== null) {
      cacheReads.inc({ result: 'hit' });
      return { value: JSON.parse(hit) as T, cache: 'hit' };
    }
  } catch {
    cacheReads.inc({ result: 'error' });
    return { value: await compute(), cache: 'off' };
  }
  cacheReads.inc({ result: 'miss' });
  // Many requests missing at once share one query instead of all hitting the database.
  let work = inFlight.get(key) as Promise<T> | undefined;
  if (!work) {
    work = compute().then(async (value) => {
      await redis.set(key, JSON.stringify(value), 'EX', config.STATS_TTL_SECONDS).catch(() => undefined);
      return value;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, work);
  }
  return { value: await work, cache: 'miss' };
}

/** Call after commit. If this fails, the TTL still limits how old the numbers can get. */
export async function statsChanged(): Promise<void> {
  await redis.incr(VERSION_KEY).catch(() => undefined);
}
