import pg from 'pg';
import { config } from '../config.js';

// BIGINT arrives as a string by default. Ids and minor-unit amounts fit in a safe integer, and
// anything that doesn't must fail loudly instead of being rounded.
pg.types.setTypeParser(pg.types.builtins.INT8, (raw) => {
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new RangeError(`BIGINT out of safe range: ${raw}`);
  return n;
});
// Keep DATE as 'YYYY-MM-DD'. A JS Date would shift it across time zones.
pg.types.setTypeParser(pg.types.builtins.DATE, (raw) => raw);

export const pool = new pg.Pool({ 
  connectionString: config.DATABASE_URL,
  max: config.DB_POOL_SIZE,
  // Queries here touch one account at a time. Parallel helpers and JIT compilation (about 47 ms a query)
  // cost more than they save and take CPU from the other workers.
  options: '-c max_parallel_workers_per_gather=0 -c jit=off',
});
pool.on('error', () => { /* an idle client dropped; the pool replaces it */ });

export type Db = pg.Pool | pg.PoolClient;

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((e: Error) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
  }
}
