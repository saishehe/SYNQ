import type { Request } from 'express';
import { sql } from 'kysely';
import type { Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, forbidden, found, holdersOf, log, notify, rows, rule, tx } from '../shared.ts';
import { money } from '../payments/service.ts';
import { reverse } from '../wallet/service.ts';

/** Each compares two independent records of the same money. Zero means they agree. */
export async function ledgerChecks(db: Database) {
  const n = await found(db, sql`SELECT
    (SELECT count(*)::int FROM wallets w WHERE w.balance_paise <> coalesce((SELECT sum(e.amount_paise) FROM ledger_entries e
      JOIN ledger_accounts a ON a.id = e.account_id WHERE a.wallet_id = w.id), 0)) AS wallets,
    (SELECT count(*)::int FROM (SELECT transaction_id FROM ledger_entries GROUP BY 1 HAVING sum(amount_paise) <> 0) x) AS entries,
    (SELECT count(*)::int FROM orders o WHERE NOT EXISTS (SELECT 1 FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
      WHERE e.transaction_id = o.ledger_transaction_id AND a.vendor_id = o.vendor_id AND e.amount_paise = o.total_paise)) AS orders,
    (SELECT count(*)::int FROM orders o WHERE (o.status = 'refunded') <> EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = o.ledger_transaction_id)) AS refunds,
    (SELECT count(*)::int FROM refills f WHERE f.status = 'succeeded' AND NOT EXISTS (SELECT 1 FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
      WHERE e.transaction_id = f.ledger_transaction_id AND a.wallet_id = f.wallet_id AND e.amount_paise = f.amount_paise)) AS refills,
    (SELECT count(*)::int FROM tickets t WHERE t.unit_price_paise > 0 AND CASE t.status
      WHEN 'active' THEN NOT EXISTS (SELECT 1 FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE e.transaction_id = t.ledger_transaction_id AND a.kind = 'ticket_revenue' AND e.amount_paise = t.unit_price_paise)
      ELSE (t.status = 'refunded') <> EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = t.ledger_transaction_id) END) AS tickets`, 'Checks');
  return [
    { name: 'Every wallet balance equals its ledger', problems: n.wallets as number },
    { name: 'Every transaction adds up to zero', problems: n.entries as number },
    { name: 'Every order was paid in full', problems: n.orders as number },
    { name: 'Every refunded order was paid back', problems: n.refunds as number },
    { name: 'Every credited refill reached its wallet', problems: n.refills as number },
    { name: 'Every ticket was paid for, or paid back if refunded', problems: n.tickets as number },
  ];
}

/** Run by the scheduler. Opens one alert while anything disagrees, and closes it once everything agrees. */
export async function checkLedger(db: Database) {
  await tx(db, async (trx) => {
    const wrong = (await ledgerChecks(trx)).filter((c) => c.problems);
    if (!wrong.length) {
      await sql`UPDATE alerts SET resolved_at = now() WHERE dedupe_key = 'ledger' AND resolved_at IS NULL`.execute(trx);
      return;
    }
    const message = `The ledger does not reconcile. ${wrong.map((c) => `${c.name}: ${c.problems} wrong`).join('. ')}`;
    const opened = await rows(trx, sql`INSERT INTO alerts (kind, severity, dedupe_key, message) VALUES ('ledger_mismatch', 'critical', 'ledger', ${message})
      ON CONFLICT (dedupe_key) WHERE resolved_at IS NULL DO NOTHING RETURNING id`);
    if (opened.length) await notify(trx, await holdersOf(trx, 'finance.read'), { kind: 'wallet', title: message });
  });
}

/** DOSM's decision on a stall's request. Approving pays the attendee back in full. */
export async function decideRefund(trx: Database, req: Request, p: Principal, id: string, approve: boolean, note?: string) {
  const r = await found(trx, sql`SELECT r.*, o.attendee_id, o.code, o.ledger_transaction_id AS payment, o.total_paise::int AS total, v.name AS stall
    FROM refund_requests r JOIN orders o ON o.id = r.order_id JOIN vendors v ON v.id = r.vendor_id WHERE r.id = ${id} FOR UPDATE OF r, o`, 'Refund request');
  if (r.status !== 'requested') throw rule('This refund has already been decided');
  if (r.attendee_id === p.userId) throw rule('Someone else must decide a refund to your own wallet');
  if (!approve && !note) throw rule('Say why, so the stall can explain it');
  const entry = approve ? await reverse(trx, p.userId, r.payment, 'refund', r.reason) : null;
  await sql`UPDATE orders SET status = ${approve ? 'refunded' : r.previous_status} WHERE id = ${r.order_id}`.execute(trx);
  await sql`UPDATE refund_requests SET status = ${approve ? 'approved' : 'refused'}, decided_by = ${p.userId}, decided_at = now(),
    decision_note = ${note ?? null}, ledger_transaction_id = ${entry} WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, approve ? 'refund.approve' : 'refund.refuse', 'order', r.order_id, { amountPaise: r.total, ...(note && { note }) });
  if (approve) await notify(trx, [r.attendee_id], { kind: 'wallet', title: `${money(r.total)} refunded by ${r.stall}`, body: `Order ${r.code}`, link: `/wallet/receipts/${entry}` });
  await broadcast(trx, 'stall', [`vendor:${r.vendor_id}`, 'dept:dosm', 'admin']);
}

/** A refill entered by mistake. Taken back only by someone other than the operator, and only if the money is still there. */
export async function reverseRefill(trx: Database, req: Request, p: Principal, id: string, reason: string) {
  const f = await found(trx, sql`SELECT f.operator_id, f.status, f.amount_paise::int AS amount, f.ledger_transaction_id AS entry, w.user_id
    FROM refills f LEFT JOIN wallets w ON w.id = f.wallet_id WHERE f.id = ${id} FOR UPDATE OF f`, 'Refill');
  if (f.status !== 'succeeded') throw rule('Only a credited refill can be taken back');
  if ([f.operator_id, f.user_id].includes(p.userId)) throw forbidden();
  if ((await rows(trx, sql`SELECT 1 FROM ledger_transactions WHERE reverses_id = ${f.entry}`)).length) throw rule('This refill was already taken back');
  const entry = await reverse(trx, p.userId, f.entry, 'correction', reason);
  await log(trx, req, p, 'wallet.refill_reverse', 'refill', id, { amountPaise: f.amount, reason });
  await notify(trx, [f.user_id], { kind: 'wallet', title: `${money(f.amount)} refill taken back`, body: reason, link: `/wallet/receipts/${entry}` });
  await broadcast(trx, 'wallet', ['dept:dosm', 'admin']);
}

/** Cash that could not be credited, handed back. Confirmed by someone other than the person who took it. */
export async function returnCash(trx: Database, req: Request, p: Principal, id: string, reason: string) {
  const f = await found(trx, sql`SELECT operator_id, status, method, returned_at, amount_paise::int AS amount FROM refills WHERE id = ${id} FOR UPDATE`, 'Refill');
  if (f.status !== 'failed' || f.method !== 'cash' || f.returned_at) throw rule('Only cash that could not be credited can be returned');
  if (f.operator_id === p.userId) throw forbidden();
  await sql`UPDATE refills SET returned_at = now(), returned_by = ${p.userId} WHERE id = ${id}`.execute(trx);
  await log(trx, req, p, 'wallet.cash_returned', 'refill', id, { amountPaise: f.amount, reason });
  await broadcast(trx, 'wallet', ['dept:dosm', 'admin']);
}
