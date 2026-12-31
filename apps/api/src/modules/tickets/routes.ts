import { randomBytes } from 'node:crypto';
import { groupBody, groupMembersBody, reasonBody, ticketCancelBody, ticketKinds, ticketOrderBody, ticketPayBody, ticketTypePatch } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import { initialsOf } from '../auth/me.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, first, found, idParam, log, notify, rows, rule, tx } from '../shared.ts';
import { cancelTicket, orderTickets, passUsed, payOrder, reference, refundTicket, refundUntil } from './service.ts';

const MAX_GROUP = 200;
const codeParam = z.object({ code: z.string().regex(/^[\w-]{10,64}$/) });
const memberParam = z.object({ id: z.uuid(), memberId: z.uuid() });
const typeColumns = sql`k.key, k.name, k.price_paise::float8 AS "pricePaise", k.quantity, k.sold, k.on_sale AS "onSale", k.refund_cutoff_hours AS "refundCutoffHours", ${refundUntil} AS "refundUntil"`;

export function ticketRoutes({ db }: ModuleDeps): Route[] {
  const buy = { kind: 'permission', permission: 'tickets.buy' } as const;
  const manage = { kind: 'permission', permission: 'tickets.manage' } as const;
  const ledBy = (trx: Database, id: string, userId: string) => found(trx, sql`SELECT * FROM group_bookings WHERE id = ${id} AND leader_id = ${userId} AND status <> 'cancelled' FOR UPDATE`, 'Group');
  const roomFor = async (trx: Database, id: string, extra: number) => {
    const { n } = await found(trx, sql`SELECT count(*)::int AS n FROM group_members WHERE group_id = ${id} AND status <> 'cancelled'`, 'Members');
    if (n + extra > MAX_GROUP) throw rule(`A group can have at most ${MAX_GROUP} people`);
  };
  const groupChanged = async (trx: Database, id: string) => broadcast(trx, 'groups', (await rows(trx, sql`SELECT leader_id AS id FROM group_bookings WHERE id = ${id}
    UNION SELECT user_id FROM group_members WHERE group_id = ${id} AND user_id IS NOT NULL`)).map((u) => `user:${u.id}`));

  return [
    // ---- Buying
    route({
      method: 'get', path: '/ticket-types', policy: buy,
      handler: async () => ({
        types: await rows(db, sql`SELECT k.key, k.name, k.price_paise::float8 AS "pricePaise", k.on_sale AS "onSale", greatest(k.quantity - k.sold, 0) AS left, ${refundUntil} AS "refundUntil",
          EXISTS (SELECT 1 FROM ticket_entitlements x WHERE x.ticket_type_id = k.id AND x.scope = 'proshows') AS proshows FROM ticket_types k ORDER BY k.key = 'gold'`),
        shows: await rows(db, sql`SELECT id, title, starts_at AS "from" FROM events WHERE kind = 'proshow' AND status = 'published' AND gold_eligible AND ends_at > now() ORDER BY starts_at`),
      }),
    }),
    /** Tickets this person holds or bought. Nobody else's. */
    route({
      method: 'get', path: '/me/tickets', policy: buy,
      handler: async ({ principal }) => ({
        orders: await rows(db, sql`SELECT o.id, coalesce(g.reference, o.reference) AS reference, o.group_id AS "groupId", g.name AS "group", o.total_paise::float8 AS "totalPaise", o.expires_at AS "expiresAt",
            (SELECT k.name FROM tickets t JOIN ticket_types k ON k.id = t.ticket_type_id WHERE t.order_id = o.id LIMIT 1) AS type, (SELECT count(*)::int FROM tickets t WHERE t.order_id = o.id) AS count
          FROM ticket_orders o LEFT JOIN group_bookings g ON g.id = o.group_id WHERE o.buyer_id = ${principal.userId} AND o.status = 'pending' AND o.expires_at > now()`),
        tickets: await rows(db, sql`SELECT t.id, k.name AS type, k.key, t.status, t.unit_price_paise::float8 AS "pricePaise", coalesce(g.reference, o.reference) AS reference, g.id AS "groupId", g.name AS "group",
            m.full_name AS member, o.buyer_id = ${principal.userId} AS "boughtByMe", t.cancel_reason AS "cancelReason", o.paid_at AS "paidAt", ${refundUntil} AS "refundUntil",
            coalesce(now() < ${refundUntil}, true) AS refundable, ${passUsed} AS used
          FROM tickets t JOIN ticket_orders o ON o.id = t.order_id JOIN ticket_types k ON k.id = t.ticket_type_id LEFT JOIN group_members m ON m.id = t.group_member_id LEFT JOIN group_bookings g ON g.id = m.group_id
          WHERE o.paid_at IS NOT NULL AND (o.buyer_id = ${principal.userId} OR t.holder_id = ${principal.userId} OR m.user_id = ${principal.userId}) ORDER BY o.paid_at DESC, m.full_name`),
      }),
    }),
    route({
      method: 'post', path: '/ticket-orders', policy: buy, body: ticketOrderBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        res.status(201);
        return orderTickets(trx, req, principal, body);
      }),
    }),
    route({
      method: 'post', path: '/ticket-orders/:id/pay', policy: buy, params: idParam, body: ticketPayBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => payOrder(trx, req, principal, params.id, body)),
    }),
    route({
      method: 'post', path: '/me/tickets/:id/cancel', policy: buy, params: idParam, body: ticketCancelBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => cancelTicket(trx, req, principal, params.id, body.refund)),
    }),

    // ---- Groups and schools
    route({
      method: 'get', path: '/me/groups', policy: buy,
      handler: ({ principal }) => rows(db, sql`SELECT g.id, g.name, g.kind, g.reference, g.leader_id = ${principal.userId} AS leading,
          (SELECT m.status FROM group_members m WHERE m.group_id = g.id AND m.user_id = ${principal.userId} AND m.status <> 'cancelled') AS "myStatus"
        FROM group_bookings g WHERE g.status <> 'cancelled' AND (g.leader_id = ${principal.userId}
          OR EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = g.id AND m.user_id = ${principal.userId} AND m.status <> 'cancelled')) ORDER BY g.created_at DESC`),
    }),
    route({
      method: 'post', path: '/groups', policy: buy, body: groupBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO group_bookings (reference, kind, name, leader_id, join_code)
          VALUES (${reference(body.kind === 'school' ? 'S' : 'G')}, ${body.kind}, ${body.name}, ${principal.userId}, ${randomBytes(12).toString('base64url')}) RETURNING id, reference`, 'Group');
        await log(trx, req, principal, 'group.create', 'group_booking', row.id);
        await groupChanged(trx, row.id);
        res.status(201);
        return row;
      }),
    }),
    /** The leader's view. Members do not see each other's names. */
    route({
      method: 'get', path: '/groups/:id', policy: buy, params: idParam,
      handler: async ({ params, principal }) => ({
        ...await found(db, sql`SELECT id, name, kind, reference, join_code AS "joinCode" FROM group_bookings WHERE id = ${params.id} AND leader_id = ${principal.userId} AND status <> 'cancelled'`, 'Group'),
        members: await rows(db, sql`SELECT m.id, m.full_name AS name, m.status, m.user_id IS NOT NULL AS "hasAccount", m.user_id = ${principal.userId} AS me, t.id AS "ticketId", t.status AS "ticketStatus", k.name AS ticket
          FROM group_members m LEFT JOIN tickets t ON t.group_member_id = m.id AND t.status IN ('reserved','active') LEFT JOIN ticket_types k ON k.id = t.ticket_type_id
          WHERE m.group_id = ${params.id} AND m.status <> 'cancelled' ORDER BY m.status = 'pending' DESC, m.full_name`),
      }),
    }),
    route({
      method: 'post', path: '/groups/:id/members', policy: buy, params: idParam, body: groupMembersBody,
      handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
        await ledBy(trx, params.id, principal.userId);
        await roomFor(trx, params.id, body.names.length);
        for (const name of body.names) await sql`INSERT INTO group_members (group_id, full_name, initials, status) VALUES (${params.id}, ${name}, ${initialsOf(name)}, 'approved')`.execute(trx);
        await log(trx, req, principal, 'group.add_members', 'group_booking', params.id, { count: body.names.length });
        await groupChanged(trx, params.id);
        res.status(201);
        return {};
      }),
    }),
    route({
      method: 'post', path: '/groups/:id/members/:memberId/approve', policy: buy, params: memberParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const group = await ledBy(trx, params.id, principal.userId);
        const m = await found(trx, sql`UPDATE group_members SET status = 'approved' WHERE id = ${params.memberId} AND group_id = ${params.id} AND status = 'pending' RETURNING user_id`, 'Request');
        await log(trx, req, principal, 'group.approve_member', 'group_booking', params.id, { memberId: params.memberId });
        await notify(trx, [m.user_id], { kind: 'groups', title: `You are in ${group.name}`, body: 'The group leader buys your ticket', link: '/tickets' });
        await groupChanged(trx, params.id);
      }),
    }),
    /** The leader removes someone, or a member leaves. Not while they hold a ticket: that is cancelled first, by its own rules. */
    route({
      method: 'delete', path: '/groups/:id/members/:memberId', policy: buy, params: memberParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const m = await found(trx, sql`SELECT m.id, m.user_id FROM group_members m JOIN group_bookings g ON g.id = m.group_id
          WHERE m.id = ${params.memberId} AND g.id = ${params.id} AND m.status <> 'cancelled' AND ${principal.userId} IN (g.leader_id, m.user_id) FOR UPDATE`, 'Member');
        if (await first(trx, sql`SELECT 1 FROM tickets WHERE group_member_id = ${m.id} AND status IN ('reserved','active')`)) throw rule('Cancel their ticket first');
        await sql`UPDATE group_members SET status = 'cancelled' WHERE id = ${m.id}`.execute(trx);
        await log(trx, req, principal, 'group.remove_member', 'group_booking', params.id, { memberId: m.id });
        await groupChanged(trx, params.id);
      }),
    }),
    route({
      method: 'get', path: '/join/:code', policy: buy, params: codeParam,
      handler: ({ params, principal }) => found(db, sql`SELECT g.name, g.kind, g.leader_id = ${principal.userId} AS leading,
          (SELECT m.status FROM group_members m WHERE m.group_id = g.id AND m.user_id = ${principal.userId} AND m.status <> 'cancelled') AS "myStatus"
        FROM group_bookings g WHERE g.join_code = ${params.code} AND g.status <> 'cancelled'`, 'Group'),
    }),
    /** Asks to join with this account, so only this person can open the pass. The leader still has to approve. */
    route({
      method: 'post', path: '/join/:code', policy: buy, params: codeParam,
      handler: ({ params, principal, req, res }) => tx(db, async (trx) => {
        const g = await found(trx, sql`SELECT id, name, leader_id FROM group_bookings WHERE join_code = ${params.code} AND status <> 'cancelled' FOR UPDATE`, 'Group');
        if (await first(trx, sql`SELECT 1 FROM group_members WHERE group_id = ${g.id} AND user_id = ${principal.userId} AND status <> 'cancelled'`)) throw rule('You have already asked to join');
        await roomFor(trx, g.id, 1);
        const leading = g.leader_id === principal.userId;
        await sql`INSERT INTO group_members (group_id, full_name, initials, user_id, status)
          SELECT ${g.id}, full_name, initials, id, ${leading ? 'approved' : 'pending'} FROM users WHERE id = ${principal.userId}`.execute(trx);
        await log(trx, req, principal, 'group.join', 'group_booking', g.id);
        if (!leading) await notify(trx, [g.leader_id], { kind: 'groups', title: `Someone asked to join ${g.name}`, link: `/groups/${g.id}` });
        await groupChanged(trx, g.id);
        res.status(201);
        return {};
      }),
    }),

    // ---- DoPE and Super Admin
    route({
      method: 'get', path: '/ticket-sales', policy: manage, query: z.object({ q: z.string().trim().max(100).optional() }),
      handler: async ({ query }) => ({
        types: await rows(db, sql`SELECT ${typeColumns},
            (SELECT count(*)::int FROM tickets t WHERE t.ticket_type_id = k.id AND t.status = 'active') AS paid,
            (SELECT count(*)::int FROM tickets t WHERE t.ticket_type_id = k.id AND t.status = 'refunded') AS refunded,
            (SELECT coalesce(sum(t.unit_price_paise), 0)::float8 FROM tickets t WHERE t.ticket_type_id = k.id AND t.ledger_transaction_id IS NOT NULL AND t.status <> 'refunded') AS "revenuePaise"
          FROM ticket_types k ORDER BY k.key = 'gold'`),
        tickets: await rows(db, sql`SELECT * FROM (SELECT t.id, k.name AS type, t.status, t.unit_price_paise::float8 AS "pricePaise", coalesce(g.reference, o.reference) AS reference, g.name AS "group",
              coalesce(m.full_name, u.full_name) AS holder, o.paid_at AS "paidAt", t.cancel_reason AS "cancelReason", ${passUsed} AS used
            FROM tickets t JOIN ticket_orders o ON o.id = t.order_id JOIN ticket_types k ON k.id = t.ticket_type_id LEFT JOIN users u ON u.id = t.holder_id
            LEFT JOIN group_members m ON m.id = t.group_member_id LEFT JOIN group_bookings g ON g.id = m.group_id WHERE o.paid_at IS NOT NULL) x
          WHERE ${query.q ?? ''} = '' OR strpos(lower(concat_ws(' ', holder, reference, "group")), lower(${query.q ?? ''})) > 0 ORDER BY "paidAt" DESC, holder LIMIT 100`),
      }),
    }),
    route({
      method: 'patch', path: '/ticket-types/:key', policy: manage, params: z.object({ key: z.enum(ticketKinds) }), body: ticketTypePatch,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const type = await found(trx, sql`SELECT id, sold FROM ticket_types WHERE key = ${params.key} FOR UPDATE`, 'Ticket');
        if (body.quantity < type.sold) throw rule(`${type.sold} are already sold or held`);
        await sql`UPDATE ticket_types SET price_paise = ${body.pricePaise}, quantity = ${body.quantity}, on_sale = ${body.onSale}, refund_cutoff_hours = ${body.refundCutoffHours} WHERE id = ${type.id}`.execute(trx);
        await log(trx, req, principal, 'ticket_type.update', 'ticket_type', type.id, body);
        await broadcast(trx, 'tickets', ['members', 'dept:dope', 'admin']);
      }),
    }),
    route({
      method: 'post', path: '/tickets/:id/refund', policy: manage, params: idParam, body: reasonBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => refundTicket(trx, req, principal, params.id, body.reason)),
    }),
  ];
}
