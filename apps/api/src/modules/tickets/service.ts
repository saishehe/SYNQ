import { randomInt } from 'node:crypto';
import type { ticketOrderBody, ticketPayBody } from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import type { Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { syncPasses } from '../passes/service.ts';
import { money } from '../payments/service.ts';
import { broadcast, first, found, log, notify, rows, rule, tx } from '../shared.ts';
import { reverse } from '../wallet/service.ts';

/** How long an unpaid order keeps its places. */
const HOLD_MINUTES = 10;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const reference = (prefix: string) => `${prefix}-${Array.from({ length: 7 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`;

/** Full refund until this moment, none after. Null until the fest days are set: then always refundable. */
export const refundUntil = sql`(SELECT min(d.starts_at) FROM fest_days d) - make_interval(hours => k.refund_cutoff_hours)`;
export const passUsed = sql`EXISTS (SELECT 1 FROM passes p JOIN scan_records s ON s.pass_id = p.id AND s.accepted WHERE p.ticket_id = t.id)`;

/** Attendees are not told of every sale: that would make thousands of phones reload at once. The number left is read when they open the page, and checked again when they buy. */
const ticketsChanged = (trx: Database) => broadcast(trx, 'tickets', ['dept:dope', 'admin']);

/** Gives unpaid places back. */
async function release(trx: Database, orderId: string, status: 'failed' | 'expired' | 'cancelled') {
  await sql`UPDATE tickets SET status = 'cancelled' WHERE order_id = ${orderId} AND status = 'reserved'`.execute(trx);
  await sql`UPDATE ticket_orders SET status = ${status} WHERE id = ${orderId}`.execute(trx);
}

/**
 * Releases holds that ran out, and any unpaid order `buyerId` is replacing. Run by the scheduler and before each sale.
 * Everything locks orders, then ticket types in one order, so two buyers cannot block each other.
 */
export async function clearHolds(trx: Database, buyerId: string | null = null) {
  const mine = buyerId ? await rows(trx, sql`SELECT id, buyer_id, 'cancelled' AS outcome FROM ticket_orders WHERE buyer_id = ${buyerId} AND status = 'pending' ORDER BY id FOR UPDATE`) : [];
  const late = await rows(trx, sql`SELECT id, buyer_id, 'expired' AS outcome FROM ticket_orders WHERE status = 'pending' AND expires_at <= now()
    AND buyer_id IS DISTINCT FROM ${buyerId}::uuid ORDER BY id FOR UPDATE SKIP LOCKED`);
  if (buyerId || late.length) await sql`SELECT 1 FROM ticket_types ORDER BY key FOR UPDATE`.execute(trx);
  for (const order of [...mine, ...late]) await release(trx, order.id, order.outcome);
  if (late.length) await broadcast(trx, 'tickets', late.map((o) => `user:${o.buyer_id}`));
  if (mine.length || late.length) await ticketsChanged(trx);
}

/** Holds places while the buyer pays. The price and the count are the server's. */
export async function orderTickets(trx: Database, req: Request, p: Principal, body: z.infer<typeof ticketOrderBody>) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${p.userId}, 1))`.execute(trx);
  // One unpaid order at a time, so nobody can hold more and more places.
  await clearHolds(trx, p.userId);

  const type = await found(trx, sql`SELECT id, name, price_paise::float8 AS price, quantity, sold, on_sale FROM ticket_types WHERE key = ${body.type}`, 'Ticket');
  if (!type.on_sale) throw rule(`${type.name} tickets are not on sale`);
  if (await first(trx, sql`SELECT 1 FROM fest_days HAVING max(ends_at) <= now()`)) throw rule('The fest is over');

  let members: string[] = [];
  if (body.groupId) {
    await found(trx, sql`SELECT id FROM group_bookings WHERE id = ${body.groupId} AND leader_id = ${p.userId} AND status <> 'cancelled' FOR UPDATE`, 'Group');
    members = [...new Set(body.memberIds)];
    const ready = await rows(trx, sql`SELECT m.id, m.user_id FROM group_members m WHERE m.group_id = ${body.groupId} AND m.id = ANY(${members}::uuid[]) AND m.status = 'approved'
      AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.status IN ('reserved','active') AND (t.group_member_id = m.id OR t.holder_id = m.user_id
        OR t.group_member_id IN (SELECT o.id FROM group_members o WHERE o.user_id = m.user_id)))`);
    if (ready.length !== members.length) throw rule('Someone you chose is not approved, or already has a ticket');
  } else if (await first(trx, sql`SELECT 1 FROM tickets t LEFT JOIN group_members m ON m.id = t.group_member_id WHERE t.status IN ('reserved','active') AND ${p.userId} IN (t.holder_id, m.user_id)`)) {
    throw rule('You already have a ticket');
  }

  const count = members.length || 1;
  const left = type.quantity - type.sold;
  if (left < count) throw rule(left > 0 ? `Only ${left} ${type.name} tickets left` : `${type.name} tickets are sold out`);
  const order = await found(trx, sql`INSERT INTO ticket_orders (buyer_id, group_id, total_paise, reference, expires_at)
    VALUES (${p.userId}, ${body.groupId ?? null}, ${type.price * count}, ${reference('T')}, now() + make_interval(mins => ${HOLD_MINUTES})) RETURNING id, expires_at AS "expiresAt"`, 'Order');
  if (members.length) await sql`INSERT INTO tickets (order_id, ticket_type_id, group_member_id, unit_price_paise) SELECT ${order.id}, ${type.id}, unnest(${members}::uuid[]), ${type.price}`.execute(trx);
  else await sql`INSERT INTO tickets (order_id, ticket_type_id, holder_id, unit_price_paise) VALUES (${order.id}, ${type.id}, ${p.userId}, ${type.price})`.execute(trx);
  await log(trx, req, p, 'ticket.order', 'ticket_order', order.id, { type: body.type, count });
  await ticketsChanged(trx);
  return { ...order, totalPaise: type.price * count, count };
}

/** Mock payment. Paying twice returns the first result; a simulated decline releases the places. */
export async function payOrder(trx: Database, req: Request, p: Principal, id: string, body: z.infer<typeof ticketPayBody>) {
  const order = await found(trx, sql`SELECT id, status, total_paise::float8 AS total, expires_at <= now() AS expired FROM ticket_orders WHERE id = ${id} AND buyer_id = ${p.userId} FOR UPDATE`, 'Order');
  if (['paid', 'refunded'].includes(order.status)) return { status: 'paid' as const };
  if (order.status !== 'pending' || order.expired) throw new AppError(409, 'order_closed', 'This order is no longer held. Start again');
  if (order.total !== body.amountPaise) throw new AppError(409, 'amount_changed', `The amount is ${money(order.total)}. Check it and pay again`);
  if (body.simulateFailure) {
    await release(trx, id, 'failed');
    await log(trx, req, p, 'ticket.payment_failed', 'ticket_order', id);
    await ticketsChanged(trx);
    return { status: 'failed' as const };
  }
  const tickets = await rows(trx, sql`SELECT t.id, t.unit_price_paise::float8 AS price, m.user_id FROM tickets t LEFT JOIN group_members m ON m.id = t.group_member_id WHERE t.order_id = ${id} ORDER BY t.id`);
  for (const ticket of tickets) {
    if (!ticket.price) continue;
    const entry = await found(trx, sql`INSERT INTO ledger_transactions (kind, actor_id) VALUES ('ticket_sale', ${p.userId}) RETURNING id`, 'Entry');
    await sql`INSERT INTO ledger_entries (transaction_id, account_id, amount_paise)
      SELECT ${entry.id}, id, CASE kind WHEN 'ticket_revenue' THEN ${ticket.price}::bigint ELSE -${ticket.price}::bigint END FROM ledger_accounts WHERE kind IN ('ticket_revenue','mock_gateway')`.execute(trx);
    await sql`UPDATE tickets SET ledger_transaction_id = ${entry.id} WHERE id = ${ticket.id}`.execute(trx);
  }
  await sql`UPDATE tickets SET status = 'active' WHERE order_id = ${id}`.execute(trx);
  await sql`UPDATE ticket_orders SET status = 'paid', paid_at = now(), mock_payment_ref = ${reference('MOCK')} WHERE id = ${id}`.execute(trx);
  await syncPasses(trx, p.userId);
  await log(trx, req, p, 'ticket.pay', 'ticket_order', id, { amountPaise: order.total });
  await notify(trx, [p.userId, ...tickets.map((t) => t.user_id)], { kind: 'tickets', title: tickets.length > 1 ? 'The group tickets are paid' : 'Your ticket is paid', body: 'Passes are ready under Passes', link: '/passes' });
  await broadcast(trx, 'passes', [`user:${p.userId}`]);
  await ticketsChanged(trx);
  return { status: 'paid' as const };
}

/** Ends one ticket, and its passes with it. Other members of the same booking keep theirs. */
async function endTicket(trx: Database, req: Request, p: Principal, t: { id: string; entry: string | null; price: number; buyer: string; orderId: string; member: string | null }, refund: boolean, reason: string) {
  const paidBack = refund && t.price > 0;
  if (paidBack) await reverse(trx, p.userId, t.entry!, 'ticket_refund', reason);
  await sql`UPDATE tickets SET status = ${paidBack ? 'refunded' : 'cancelled'}, cancelled_by = ${p.userId}, cancel_reason = ${reason} WHERE id = ${t.id}`.execute(trx);
  await sql`UPDATE ticket_orders o SET status = CASE WHEN EXISTS (SELECT 1 FROM tickets x WHERE x.order_id = o.id AND x.status = 'refunded') THEN 'refunded' ELSE 'cancelled' END
    WHERE id = ${t.orderId} AND NOT EXISTS (SELECT 1 FROM tickets x WHERE x.order_id = o.id AND x.status IN ('reserved','active'))`.execute(trx);
  await syncPasses(trx, t.buyer);
  await log(trx, req, p, paidBack ? 'ticket.refund' : 'ticket.cancel', 'ticket', t.id, { reason, amountPaise: paidBack ? t.price : 0 });
  await notify(trx, [t.buyer, t.member], { kind: 'tickets', title: paidBack ? 'A ticket was cancelled and refunded' : 'A ticket was cancelled', body: reason, link: '/tickets' });
  await broadcast(trx, 'passes', [`user:${t.buyer}`, ...(t.member ? [`user:${t.member}`] : [])]);
  await ticketsChanged(trx);
  return { refundedPaise: paidBack ? t.price : 0 };
}

const lockTicket = (trx: Database, id: string, buyer: string | null) => found<any>(trx, sql`SELECT t.id, t.status, t.ledger_transaction_id AS entry, t.unit_price_paise::float8 AS price, o.buyer_id AS buyer, o.id AS "orderId",
    m.user_id AS member, coalesce(now() < ${refundUntil}, true) AS refundable, ${passUsed} AS used
  FROM tickets t JOIN ticket_orders o ON o.id = t.order_id JOIN ticket_types k ON k.id = t.ticket_type_id LEFT JOIN group_members m ON m.id = t.group_member_id
  WHERE t.id = ${id} AND (${buyer}::uuid IS NULL OR o.buyer_id = ${buyer}) FOR UPDATE OF t`, 'Ticket');

export async function cancelTicket(trx: Database, req: Request, p: Principal, id: string, expectsRefund: boolean) {
  const t = await lockTicket(trx, id, p.userId);
  if (t.status !== 'active') throw rule('This ticket is not active');
  if (t.used) throw rule('This ticket has been used to enter, so it cannot be cancelled');
  if (expectsRefund !== t.refundable) throw new AppError(409, 'refund_changed', t.refundable ? 'This ticket can be refunded. Check and try again' : 'The refund deadline has passed. You can still cancel without a refund');
  return endTicket(trx, req, p, t, t.refundable, 'Cancelled by the buyer');
}

/** For a cancelled fest or show, or a mistake. Ignores the deadline, so it needs a reason. */
export async function refundTicket(trx: Database, req: Request, p: Principal, id: string, reason: string) {
  const t = await lockTicket(trx, id, null);
  if (t.status !== 'active') throw rule('This ticket is not active');
  return endTicket(trx, req, p, t, true, reason);
}

/** Passes follow days, shows, claims and tickets even when nobody opens the app. One server does this at a time. */
export const keepPassesCurrent = (db: Database) => tx(db, async (trx) => {
  if (!(await found(trx, sql`SELECT pg_try_advisory_xact_lock(hashtext('passes')) AS ok`, 'Lock')).ok) return;
  await clearHolds(trx);
  await syncPasses(trx);
});
