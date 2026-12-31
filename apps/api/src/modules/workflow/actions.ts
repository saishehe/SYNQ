import type { Request } from 'express';
import { sql } from 'kysely';
import type { Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { assignTicket, updateTicket } from '../comms/tickets.ts';
import { publishEvent, reviewEvent, reviewProshow, submitProshow } from '../events/service.ts';
import { decideResourceRequest, stepAllocation } from '../resources/service.ts';
import { closeReservation, decideReservation } from '../spaces/service.ts';
import { found, rule, type Row } from '../shared.ts';
import type { Binding } from './subjects.ts';

type Perform = (trx: Database, req: Request, p: Principal, task: Row, approve: boolean, note?: string) => Promise<unknown>;
const allocation = async (trx: Database, requestId: string) =>
  (await found(trx, sql`SELECT id FROM resource_allocations WHERE request_id = ${requestId}`, 'Allocation')).id as string;
const choice = (approve: boolean) => (approve ? 'approve' as const : 'reject' as const);

/**
 * What a task button does when the step belongs to a record: exactly what the department's own screen does,
 * with the same checks. The record then finishes the step. A step missing here is done on its own screen.
 */
export const performers: Partial<Record<Binding, Perform>> = {
  event_review: (trx, req, p, t, approve, note) => reviewEvent(trx, req, p, t.subjectId, approve ? 'approve' : 'changes', note),
  event_publication: (trx, req, p, t) => publishEvent(trx, req, p, t.subjectId),
  proshow_plan: (trx, req, p, t) => submitProshow(trx, req, p, t.subjectId),
  proshow_approval: (trx, req, p, t, approve, note) => reviewProshow(trx, req, p, t.subjectId, choice(approve), note),
  proshow_publication: (trx, req, p, t) => publishEvent(trx, req, p, t.subjectId),
  async reservation(trx, req, p, t, approve, note) {
    if (!approve && !note) throw rule('Say why, so it can be put right');
    const id = t.subjectType === 'reservation' ? t.subjectId : (await found(trx, sql`SELECT id FROM reservations
      WHERE event_id = ${t.subjectId} AND status = 'requested' ORDER BY created_at DESC LIMIT 1`, 'Venue request')).id;
    await decideReservation(trx, req, p, id, choice(approve), note);
  },
  reservation_closed: (trx, req, p, t) => closeReservation(trx, req, p, t.subjectId),
  resource_request: (trx, req, p, t, approve, note) => {
    if (!approve && !note) throw rule('Say why, so it can be put right');
    return decideResourceRequest(trx, req, p, t.subjectId, choice(approve), note);
  },
  allocation_issued: async (trx, req, p, t) => stepAllocation(trx, req, p, await allocation(trx, t.subjectId), 'issue'),
  allocation_returned: async (trx, req, p, t) => stepAllocation(trx, req, p, await allocation(trx, t.subjectId), 'return'),
  ticket_assigned: (trx, req, p, t) => assignTicket(trx, req, p, t.subjectId, p.userId),
  ticket_resolved: (trx, req, p, t, _approve, note) => updateTicket(trx, req, p, t.subjectId, { status: 'resolved', ...(note && { resolution: note }) }),
};
