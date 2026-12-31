import type { ticketPatch } from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, first, forbidden, found, log, notify, rule, type Row } from '../shared.ts';
import { assignTask, startWorkflow, syncWorkflow, teamOf } from '../workflow/engine.ts';

export const ticketColumns = sql`t.id, t.number::int AS number, t.category, t.subject, t.description, t.priority, t.status, t.resolution,
  t.attachment_id AS "attachmentId", t.created_at AS "createdAt", t.updated_at AS "updatedAt", a.name AS area, c.name AS club, ev.title AS event`;
export const ticketFrom = sql`helpdesk_tickets t JOIN operational_areas a ON a.id = t.area_id LEFT JOIN clubs c ON c.id = t.club_id LEFT JOIN events ev ON ev.id = t.event_id`;

/** SQL for "tickets this person is responsible for". */
export function handledBy(p: Principal) {
  if (p.permissions.has('helpdesk.manage')) return sql`true`;
  const departments = [...p.departments.values()].filter((d) => d.permissions.has('helpdesk.handle')).map((d) => d.id);
  const clubs = [...p.clubs].filter(([, c]) => c.permissions.has('helpdesk.handle')).map(([id]) => id);
  return sql`(t.club_id = ANY(${clubs}::uuid[]) OR (t.club_id IS NULL AND (a.delegated_department_id = ANY(${departments}::uuid[])
    OR a.delegated_user_id = ${p.userId})))`;
}

/** The ticket, if this person raised it or handles it. Otherwise it does not exist. */
export async function readTicket(trx: Database, p: Principal, id: string, lock = false): Promise<Row & { handler: boolean; mine: boolean }> {
  const row = await found(trx, sql`SELECT ${ticketColumns}, t.created_by, t.assignee_id, t.area_id, t.club_id, ${handledBy(p)} AS handler FROM ${ticketFrom}
    WHERE t.id = ${id} AND (t.created_by = ${p.userId} OR ${handledBy(p)}) ${lock ? sql`FOR UPDATE OF t` : sql``}`, 'Ticket');
  return { ...row, handler: !!row.handler, mine: row.created_by === p.userId };
}
export const ticketHistory = (trx: Database, ticketId: string, p: Principal, change: string) =>
  sql`INSERT INTO helpdesk_history (ticket_id, actor_id, change) VALUES (${ticketId}, ${p.userId}, ${change})`.execute(trx);

export const startTicketWorkflow = (trx: Database, actor: string, t: { id: string; number: number; subject: string }) =>
  startWorkflow(trx, actor, 'help_ticket', `#${t.number} ${t.subject}`, { type: 'ticket', id: t.id });

export async function assignTicket(trx: Database, req: Request, p: Principal, id: string, userId: string) {
  const t = await readTicket(trx, p, id, true);
  if (!t.handler) throw forbidden();
  if (['resolved', 'closed'].includes(t.status)) throw rule('This ticket is already finished');
  const admin = await first(trx, sql`SELECT 1 FROM users WHERE id = ${userId} AND role_key = 'super_admin' AND status = 'active'`);
  if (!admin && !(await teamOf(trx, { area_id: t.area_id, club_id: t.club_id, completes_with: 'ticket_resolved' })).includes(userId)) {
    throw rule('That person does not handle these tickets');
  }
  await sql`UPDATE helpdesk_tickets SET assignee_id = ${userId} WHERE id = ${id}`.execute(trx);
  await ticketHistory(trx, id, p, t.assignee_id ? 'Reassigned' : 'Assigned');
  await log(trx, req, p, 'helpdesk.assign', 'helpdesk_ticket', id, { userId });
  const resolving = await first(trx, sql`SELECT t.id FROM workflow_tasks t JOIN workflow_instances i ON i.id = t.instance_id
    WHERE i.subject_type = 'ticket' AND i.subject_id = ${id} AND i.status = 'running' AND t.completes_with = 'ticket_resolved' AND t.status IN ('ready','in_progress')`);
  if (resolving) await assignTask(trx, p.userId, resolving.id, userId);
  else await syncWorkflow(trx, p.userId, 'ticket', id);
  await broadcast(trx, 'helpdesk', [`user:${p.userId}`, `user:${t.created_by}`, 'admin']);
}

export async function updateTicket(trx: Database, req: Request, p: Principal, id: string, body: z.infer<typeof ticketPatch>) {
  const t = await readTicket(trx, p, id, true);
  // The person who raised it may only close it.
  if (!t.handler && !(t.mine && body.status === 'closed' && !body.priority && !body.resolution)) throw forbidden();
  if (body.status === 'resolved' && !body.resolution && !t.resolution) throw rule('Describe how it was resolved');
  // Whoever takes up an unassigned ticket becomes responsible for it.
  const claim = t.handler && !t.assignee_id && ['in_progress', 'waiting', 'resolved'].includes(body.status ?? '');
  await sql`UPDATE helpdesk_tickets SET status = coalesce(${body.status ?? null}, status), priority = coalesce(${body.priority ?? null}, priority),
    resolution = coalesce(${body.resolution ?? null}, resolution), assignee_id = coalesce(${claim ? p.userId : null}::uuid, assignee_id),
    resolved_at = CASE WHEN ${body.status ?? null} = 'resolved' THEN now() ELSE resolved_at END WHERE id = ${id}`.execute(trx);
  const changes = [body.status && `Status: ${body.status.replace('_', ' ')}`, body.priority && `Priority: ${body.priority}`, body.resolution && 'Resolution added'].filter(Boolean);
  await ticketHistory(trx, id, p, changes.join('. ') || 'No change');
  await log(trx, req, p, 'helpdesk.update', 'helpdesk_ticket', id, body);

  const reopened = ['resolved', 'closed'].includes(t.status) && ['open', 'in_progress', 'waiting'].includes(body.status ?? '');
  let running = await syncWorkflow(trx, p.userId, 'ticket', id);
  if (!running && reopened) running = !!await startTicketWorkflow(trx, t.created_by, t as unknown as { id: string; number: number; subject: string });
  // The workflow's last step tells the person that it was resolved.
  if (!t.mine && !(running && body.status === 'resolved')) {
    await notify(trx, [t.created_by], { kind: 'helpdesk', title: `Ticket #${t.number} updated`, link: `/help/${id}` });
  }
  await broadcast(trx, 'helpdesk', [`user:${p.userId}`, 'admin']);
}
