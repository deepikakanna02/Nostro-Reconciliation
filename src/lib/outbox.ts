import { withTx, type Db } from './db.js';
import { queue, type IngestJob, type QueueName, type ReconcileJob } from './queues.js';

/** Call inside the transaction that makes the change. The relay sends it after commit. */
export async function enqueue(db: Db, name: 'ingest', payloads: IngestJob[]): Promise<void>;
export async function enqueue(db: Db, name: 'reconcile', payloads: ReconcileJob[]): Promise<void>;
export async function enqueue(db: Db, name: QueueName, payloads: object[]): Promise<void> {
  await db.query('INSERT INTO outbox (queue, payload) SELECT $1, p FROM jsonb_array_elements($2::jsonb) p', [
    name, JSON.stringify(payloads),
  ]);
}

/**
 * Moves unsent events to their queues. SKIP LOCKED lets several relays run without sending an event
 * twice. A crash after addBulk but before commit does send it again, which is why jobs are repeatable.
 */
export async function relayOutbox(limit = 500): Promise<number> {
  return withTx(async (db) => {
    const { rows } = await db.query<{ id: number; queue: QueueName; payload: object }>(
      'SELECT id, queue, payload FROM outbox WHERE sent_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED', [limit],
    );
    if (rows.length === 0) return 0;
    for (const name of new Set(rows.map((r) => r.queue))) {
      await queue(name).addBulk(
        rows.filter((r) => r.queue === name).map((r) => ({ name, data: r.payload, opts: { jobId: `outbox-${r.id}` } })),
      );
    }
    await db.query('UPDATE outbox SET sent_at = now() WHERE id = ANY($1)', [rows.map((r) => r.id)]);
    return rows.length;
  });
}
