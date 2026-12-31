import type { Request } from 'express';
import { sql } from 'kysely';
import type { Principal } from '../../core/principal.ts';
import { holds } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, first, forbidden, found, log, notify, rows, rule, type Row } from '../shared.ts';
import { requireTurn, startWorkflow, syncWorkflow } from '../workflow/engine.ts';

export const eventsChanged = (trx: Database, clubId?: string | null) =>
  broadcast(trx, 'events', ['members', 'dept:dora', 'dept:dope', 'admin', ...(clubId ? [`club:${clubId}`] : [])]);

const lockEvent = (trx: Database, id: string) => found(trx, sql`SELECT * FROM events WHERE id = ${id} FOR UPDATE`, 'Event');

/** People who saved the event hear about changes to it. */
export async function tellSavers(trx: Database, eventId: string, title: string) {
  const savers = await rows<{ user_id: string }>(trx, sql`SELECT user_id FROM personal_schedule_items WHERE event_id = ${eventId}`);
  await notify(trx, savers.map((s) => s.user_id), { kind: 'events', title, link: `/events/${eventId}` });
}

export const startEventWorkflow = (trx: Database, actor: string, e: { id: string; kind: string; title: string }) =>
  startWorkflow(trx, actor, e.kind === 'proshow' ? 'pro_show' : 'cultural_event', e.title, { type: 'event', id: e.id });

/** Replaces the venue booking with a fresh request. The workflow tells whoever owns that space. */
export async function requestVenue(trx: Database, eventId: string) {
  await sql`UPDATE reservations SET status = 'cancelled' WHERE event_id = ${eventId} AND status IN ('requested','held','confirmed')`.execute(trx);
  await sql`INSERT INTO reservations (space_id, event_id, requested_by, department_id, club_id, purpose, during, headcount)
    SELECT e.space_id, e.id, e.created_by, e.department_id, e.club_id, e.title, tstzrange(e.starts_at, e.ends_at, '[)'), coalesce(s.capacity, 1)
    FROM events e JOIN spaces s ON s.id = e.space_id WHERE e.id = ${eventId}`.execute(trx);
  await broadcast(trx, 'room', ['dept:controlz', 'admin']);
}

/** Once an event is approved, its venue and equipment go to the people who allocate them. */
async function openAllocation(trx: Database, eventId: string, actor: string) {
  await requestVenue(trx, eventId);
  const requests = await rows(trx, sql`SELECT q.id, q.requested_by, q.quantity, r.name FROM resource_requests q JOIN resources r ON r.id = q.resource_id
    WHERE q.event_id = ${eventId} AND q.status = 'requested' AND NOT EXISTS (SELECT 1 FROM workflow_instances i
      WHERE i.subject_type = 'resource_request' AND i.subject_id = q.id AND i.status = 'running')`);
  for (const q of requests) await startWorkflow(trx, actor, 'equipment_request', `${q.quantity} × ${q.name}`, { type: 'resource_request', id: q.id });
}

/** Gives back everything a cancelled event was holding. */
export async function cancelEvent(trx: Database, req: Request, p: Principal, e: Row) {
  await sql`UPDATE events SET status = 'cancelled' WHERE id = ${e.id}`.execute(trx);
  await sql`UPDATE reservations SET status = 'cancelled' WHERE event_id = ${e.id} AND status IN ('requested','held','confirmed')`.execute(trx);
  await sql`UPDATE resource_requests SET status = 'cancelled' WHERE event_id = ${e.id} AND status = 'requested'`.execute(trx);
  // Equipment already handed over still has to come back.
  await sql`UPDATE resource_allocations SET status = 'cancelled' WHERE event_id = ${e.id} AND status = 'reserved'`.execute(trx);
  for (const q of await rows(trx, sql`SELECT id FROM resource_requests WHERE event_id = ${e.id}`)) await syncWorkflow(trx, p.userId, 'resource_request', q.id);
  await log(trx, req, p, e.kind === 'proshow' ? 'proshow.cancel' : 'event.cancel', 'event', e.id);
  await tellSavers(trx, e.id, `${e.title} was cancelled`);
  await syncWorkflow(trx, p.userId, 'event', e.id);
  await eventsChanged(trx, e.club_id);
}

/** The venue was refused or taken back: the organiser has to choose again. */
export async function returnEvent(trx: Database, req: Request, p: Principal, eventId: string, note: string) {
  const e = await lockEvent(trx, eventId);
  if (!['approved', 'published'].includes(e.status)) return;
  await sql`UPDATE events SET status = 'changes_requested', review_note = ${note}, approved_by = NULL, published_at = NULL WHERE id = ${eventId}`.execute(trx);
  await log(trx, req, p, 'event.returned', 'event', eventId, { note });
  await notify(trx, [e.created_by], { kind: 'events', title: `${e.title} needs changes`, body: note });
  if (e.status === 'published') await tellSavers(trx, eventId, `${e.title} is being rearranged`);
  const running = await syncWorkflow(trx, p.userId, 'event', eventId);
  if (!running && e.kind === 'proshow') await startEventWorkflow(trx, p.userId, e as { id: string; kind: string; title: string });
  await eventsChanged(trx, e.club_id);
}

/** DoRA's decision on a club event. */
export async function reviewEvent(trx: Database, req: Request, p: Principal, id: string, decision: 'approve' | 'changes' | 'reject', note?: string) {
  if (!holds(p, 'events.review')) throw forbidden();
  const e = await lockEvent(trx, id);
  if (e.kind !== 'cultural' || e.status !== 'submitted') throw rule('This event is not waiting for review');
  if (decision !== 'approve' && !note) throw rule('Say why, so the club can act on it');
  const status = { approve: 'approved', changes: 'changes_requested', reject: 'cancelled' }[decision];
  await sql`UPDATE events SET status = ${status}, review_note = ${note ?? null}, approved_by = ${decision === 'approve' ? p.userId : null} WHERE id = ${id}`.execute(trx);
  if (decision === 'approve') await openAllocation(trx, id, p.userId);
  await log(trx, req, p, `event.${decision}`, 'event', id);
  await notify(trx, [e.created_by], { kind: 'events', title: `${e.title}: ${status.replace('_', ' ')}`, ...(note && { body: note }) });
  await syncWorkflow(trx, p.userId, 'event', id);
  await eventsChanged(trx, e.club_id);
}

/** An event DoRA runs itself is approved by DoRA creating it; the venue and security steps still apply. */
export async function openApprovedEvent(trx: Database, p: Principal, e: { id: string; kind: string; title: string }) {
  await openAllocation(trx, e.id, p.userId);
  await startEventWorkflow(trx, p.userId, e);
}

/** DoPE finishes planning and asks Super Admin to approve. */
export async function submitProshow(trx: Database, req: Request, p: Principal, id: string) {
  if (!holds(p, 'proshows.manage')) throw forbidden();
  const e = await lockEvent(trx, id);
  if (e.kind !== 'proshow' || !['draft', 'changes_requested'].includes(e.status)) throw rule('This show is not being planned');
  if (!e.starts_at || !e.space_id) throw rule('Choose the time and venue first');
  await sql`UPDATE events SET status = 'submitted', review_note = NULL WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, 'proshow.submit', 'event', id);
  if (!await syncWorkflow(trx, p.userId, 'event', id)) await startEventWorkflow(trx, p.userId, e as { id: string; kind: string; title: string });
  await eventsChanged(trx);
}

/** Super Admin's decision on a pro-show. Refusing sends it back to DoPE. */
export async function reviewProshow(trx: Database, req: Request, p: Principal, id: string, decision: 'approve' | 'reject', note?: string) {
  if (!p.permissions.has('events.manage')) throw forbidden();
  const e = await lockEvent(trx, id);
  if (e.kind !== 'proshow' || e.status !== 'submitted') throw rule('This show is not waiting for approval');
  if (decision === 'reject' && !note) throw rule('Say why, so DoPE can put it right');
  const approve = decision === 'approve';
  await sql`UPDATE events SET status = ${approve ? 'approved' : 'changes_requested'}, review_note = ${note ?? null},
    approved_by = ${approve ? p.userId : null} WHERE id = ${id}`.execute(trx);
  if (approve) await openAllocation(trx, id, p.userId);
  await log(trx, req, p, `proshow.${decision}`, 'event', id);
  await notify(trx, [e.created_by], { kind: 'events', title: `${e.title}: ${approve ? 'approved' : 'sent back'}`, ...(note && { body: note }) });
  await syncWorkflow(trx, p.userId, 'event', id);
  await eventsChanged(trx);
}

/** Those who saved it or follow the club; for a pro-show, also everyone who may attend. */
const audience = (trx: Database, e: Row) => rows<{ id: string }>(trx, sql`SELECT u.id FROM users u WHERE u.status = 'active' AND u.role_key IN ('student','guest') AND (
  EXISTS (SELECT 1 FROM personal_schedule_items p WHERE p.user_id = u.id AND p.event_id = ${e.id})
  OR EXISTS (SELECT 1 FROM favourites f WHERE f.user_id = u.id AND (f.event_id = ${e.id} OR f.club_id = ${e.club_id}))
  OR (${e.kind === 'proshow'} AND (u.role_key = 'student'
    OR EXISTS (SELECT 1 FROM guest_invitations i WHERE i.accepted_by = u.id AND i.revoked_at IS NULL AND i.event_id = ${e.id})
    OR (${e.gold_eligible} AND EXISTS (SELECT 1 FROM tickets t JOIN ticket_types k ON k.id = t.ticket_type_id
      LEFT JOIN group_members m ON m.id = t.group_member_id WHERE u.id IN (t.holder_id, m.user_id) AND t.status = 'active' AND k.key = 'gold')))))`);

/** Attendees see it only after every earlier step of its workflow. */
export async function publishEvent(trx: Database, req: Request, p: Principal, id: string) {
  const e = await lockEvent(trx, id);
  const show = e.kind === 'proshow';
  if (!holds(p, show ? 'proshows.manage' : 'events.review')) throw forbidden();
  if (e.status !== 'approved') throw rule('Only an approved event can be published');
  await requireTurn(trx, 'event', id, show ? 'proshow_publication' : 'event_publication');
  if (e.space_id && !await first(trx, sql`SELECT 1 FROM reservations WHERE event_id = ${id} AND space_id = ${e.space_id}
    AND status = 'confirmed' AND during @> tstzrange(${e.starts_at}, ${e.ends_at}, '[)')`)) throw rule('The venue has not been confirmed yet');
  await sql`UPDATE events SET status = 'published', published_at = now() WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, 'event.publish', 'event', id);
  const when = new Date(e.starts_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  await notify(trx, (await audience(trx, e)).map((u) => u.id), { kind: 'events', title: `${e.title} is confirmed`, body: when, link: `/events/${id}` });
  await syncWorkflow(trx, p.userId, 'event', id);
  await eventsChanged(trx, e.club_id);
}
