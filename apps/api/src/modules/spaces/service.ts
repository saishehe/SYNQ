import type { Request } from 'express';
import { sql } from 'kysely';
import { holds, type Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { returnEvent } from '../events/service.ts';
import { broadcast, first, forbidden, found, log, notify, rule } from '../shared.ts';
import { syncWorkflow } from '../workflow/engine.ts';

/** Academic spaces belong to Controlz, the auditorium to Super Admin alone. */
export const mayDecide = (p: Principal, kind: string) => holds(p, kind === 'auditorium' ? 'auditorium.allocate' : 'rooms.manage');
/** Anyone may be choosing from the list of rooms. */
export const roomListChanged = (trx: Database) => broadcast(trx, 'room', ['members']);
export const roomsChanged = (trx: Database) => broadcast(trx, 'room', ['dept:controlz', 'admin']);

/** Locks the event before its booking, in the same order as event changes do. */
export async function lockReservation(trx: Database, id: string) {
  const link = await first(trx, sql`SELECT event_id FROM reservations WHERE id = ${id}`);
  if (link?.event_id) await sql`SELECT 1 FROM events WHERE id = ${link.event_id} FOR UPDATE`.execute(trx);
  return found(trx, sql`SELECT r.*, upper(r.during) AS ends, s.kind, s.name FROM reservations r JOIN spaces s ON s.id = r.space_id
    WHERE r.id = ${id} FOR UPDATE OF r`, 'Request');
}

export async function decideReservation(trx: Database, req: Request, p: Principal, id: string, decision: 'approve' | 'reject', note?: string) {
  const r = await lockReservation(trx, id);
  if (!mayDecide(p, r.kind)) throw forbidden();
  if (r.status !== 'requested') throw rule('This request has already been decided');
  const status = decision === 'approve' ? 'confirmed' : 'rejected';
  // The exclusion constraint refuses an overlapping confirmation.
  await sql`UPDATE reservations SET status = ${status}, decided_by = ${p.userId}, decision_note = ${note ?? null} WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, `room.${decision}`, 'reservation', id);
  await notify(trx, [r.requested_by], { kind: 'room', title: `${r.name}: request ${status}`, ...(note && { body: note }) });
  if (!r.event_id) await syncWorkflow(trx, p.userId, 'reservation', id);
  else if (decision === 'approve') await syncWorkflow(trx, p.userId, 'event', r.event_id);
  else await returnEvent(trx, req, p, r.event_id, `${r.name} was refused${note ? `: ${note}` : ''}`);
  await roomsChanged(trx);
}

/** The caller has checked that this person may touch the booking. */
export async function releaseReservation(trx: Database, req: Request, p: Principal, id: string) {
  const r = await lockReservation(trx, id);
  if (!['requested', 'held', 'confirmed'].includes(r.status) || r.closed_at) throw rule('This booking is not active');
  const status = r.status === 'confirmed' && mayDecide(p, r.kind) && r.requested_by !== p.userId ? 'released' : 'cancelled';
  await sql`UPDATE reservations SET status = ${status} WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, `room.${status}`, 'reservation', id);
  if (r.requested_by !== p.userId) await notify(trx, [r.requested_by], { kind: 'room', title: `${r.name}: booking ${status}` });
  if (r.event_id) await returnEvent(trx, req, p, r.event_id, `The booking of ${r.name} was ${status}`);
  else await syncWorkflow(trx, p.userId, 'reservation', id);
  await roomsChanged(trx);
}

/** After use: the room has been checked and handed back. */
export async function closeReservation(trx: Database, req: Request, p: Principal, id: string) {
  const r = await lockReservation(trx, id);
  if (!mayDecide(p, r.kind)) throw forbidden();
  if (r.status !== 'confirmed' || r.closed_at) throw rule('This booking is not open');
  if (r.ends > new Date()) throw rule('The booking has not ended yet. Release it to end it early');
  await sql`UPDATE reservations SET closed_at = now(), closed_by = ${p.userId} WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, 'room.close', 'reservation', id);
  await syncWorkflow(trx, p.userId, 'reservation', id);
  await roomsChanged(trx);
}
