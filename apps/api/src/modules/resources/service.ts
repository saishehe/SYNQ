import type { Request } from 'express';
import { sql } from 'kysely';
import { holds, type Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, forbidden, found, log, notify, rule } from '../shared.ts';
import { syncWorkflow } from '../workflow/engine.ts';

/** Clubs and departments choose from the list of items. */
export const itemListChanged = (trx: Database) => broadcast(trx, 'resources', ['members']);
export const resourcesChanged = (trx: Database) => broadcast(trx, 'resources', ['dept:controlz', 'admin']);

export async function decideResourceRequest(trx: Database, req: Request, p: Principal, id: string, decision: 'approve' | 'reject', note?: string) {
  if (!holds(p, 'resources.manage')) throw forbidden();
  const q = await found(trx, sql`SELECT q.*, e.status AS event_status FROM resource_requests q LEFT JOIN events e ON e.id = q.event_id
    WHERE q.id = ${id} FOR UPDATE OF q`, 'Request');
  if (q.status !== 'requested') throw rule('This request has already been decided');
  if (q.event_id && !['approved', 'published'].includes(q.event_status)) throw rule('Its event has not been approved yet');
  if (decision === 'approve') {
    // The database refuses the insert if this would exceed what is available in the period.
    await sql`INSERT INTO resource_allocations (resource_id, request_id, department_id, club_id, event_id, quantity, during, allocated_by)
      SELECT resource_id, id, department_id, club_id, event_id, quantity, during, ${p.userId} FROM resource_requests WHERE id = ${id}`.execute(trx);
  }
  const status = decision === 'approve' ? 'approved' : 'rejected';
  await sql`UPDATE resource_requests SET status = ${status}, decided_by = ${p.userId}, decision_note = ${note ?? null} WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, `resource.${decision}`, 'resource_request', id);
  await notify(trx, [q.requested_by], { kind: 'resources', title: `Equipment request ${status}`, ...(note && { body: note }) });
  if (q.event_id) await syncWorkflow(trx, p.userId, 'event', q.event_id);
  await syncWorkflow(trx, p.userId, 'resource_request', id);
  await resourcesChanged(trx);
}

export async function stepAllocation(trx: Database, req: Request, p: Principal, id: string, step: 'issue' | 'return' | 'cancel') {
  if (!holds(p, 'resources.manage')) throw forbidden();
  const a = await found(trx, sql`SELECT status, request_id FROM resource_allocations WHERE id = ${id} FOR UPDATE`, 'Allocation');
  const [from, to] = step === 'issue' ? ['reserved', 'issued'] : step === 'return' ? ['issued', 'returned'] : ['reserved', 'cancelled'];
  if (a.status !== from) throw rule(`Only ${from} equipment can be ${to}`);
  await sql`UPDATE resource_allocations SET status = ${to}, returned_at = ${step === 'return' ? sql`now()` : null} WHERE id = ${id}`.execute(trx);
  if (step === 'return') await sql`UPDATE alerts SET resolved_at = now() WHERE dedupe_key = ${`overdue:${id}`} AND resolved_at IS NULL`.execute(trx);
  await log(trx, req, p, `resource.${step}`, 'resource_allocation', id);
  if (a.request_id) await syncWorkflow(trx, p.userId, 'resource_request', a.request_id);
  await resourcesChanged(trx);
}
