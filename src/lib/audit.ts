import type { Db } from './db.js';

export interface AuditEvent {
  actorId: number | null; // null = the system
  action: string;
  entity: 'user' | 'account' | 'file' | 'break' | 'fix' | 'job';
  entityId: string | number;
  details?: Record<string, unknown>;
}

/** Pass the transaction's client, so the record commits with the change it describes. */
export async function audit(db: Db, e: AuditEvent): Promise<void> {
  await db.query(
    'INSERT INTO audit_log (actor_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5)',
    [e.actorId, e.action, e.entity, String(e.entityId), e.details ?? {}],
  );
}
