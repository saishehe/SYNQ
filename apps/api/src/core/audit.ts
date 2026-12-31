import type { Request } from 'express';
import type { Database } from '../db/client.ts';

export interface AuditEntry { actorId: string | null; action: string; entityType: string; entityId?: string; details?: object }

/** Pass the transaction, so the record exists exactly when the change does. Never log secrets. */
export async function audit(db: Database, req: Request, entry: AuditEntry): Promise<void> {
  await db.insertInto('audit_logs').values({
    actor_id: entry.actorId, action: entry.action, entity_type: entry.entityType, entity_id: entry.entityId ?? null,
    details: JSON.stringify(entry.details ?? {}), request_id: String(req.id), ip: req.ip ?? null,
  }).execute();
}
