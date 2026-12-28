import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, withTx } from './db.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

/** Applies new .sql files in order. The lock makes it safe for several containers to start at once. */
export async function migrate(): Promise<string[]> {
  return withTx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(727001)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const done = new Set((await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const pending = (await readdir(dir)).filter((f) => f.endsWith('.sql') && !done.has(f)).sort();
    for (const name of pending) {
      await db.query(await readFile(path.join(dir, name), 'utf8'));
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
    return pending;
  });
}

/** Keeps monthly partitions a year ahead. Safe to call repeatedly. */
export async function ensurePartitions(): Promise<void> {
  await pool.query("SELECT ensure_partitions(date_trunc('month', now())::date, (now() + interval '12 months')::date)");
}
