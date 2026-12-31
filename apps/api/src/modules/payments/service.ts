import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { confirmPaymentBody } from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import { verifyPassword } from '../../core/password.ts';
import type { Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, first, found, log, notify, rows, rule, type Row, tx } from '../shared.ts';
import { ensureWallet } from '../wallet/service.ts';

/**
 * Paying a stall (decision D1). The attendee scans the stall's code, sees a quote the server priced, and approves its exact amount.
 * A quote moves no money. Only `confirmPayment` does, only for the signed-in attendee's own wallet, and there is no vendor route to it.
 */
const QUOTE_MINUTES = 5;
const hash = (text: string) => createHash('sha256').update(text).digest();
export const money = (paise: number) => `₹${(paise / 100).toFixed(2)}`;
const conflict = (code: string, message: string) => new AppError(409, code, message);

export interface Line { itemId: string; quantity: number }

/** Prices come from the menu, never from the request. */
export async function createQuote(trx: Database, q: { vendorId: string; attendeeId: string | null; items: Line[] }) {
  const menu = new Map((await rows(trx, sql`SELECT id, name, price_paise::int AS price, available, stock FROM menu_items
    WHERE vendor_id = ${q.vendorId} AND archived_at IS NULL AND id = ANY(${q.items.map((i) => i.itemId)}::uuid[])`)).map((m) => [m.id as string, m]));
  let total = 0;
  for (const line of q.items) {
    const item = menu.get(line.itemId);
    if (!item) throw new AppError(404, 'not_found', 'That item is not on this menu');
    checkStock(item, line.quantity);
    total += item.price * line.quantity;
  }
  const token = randomBytes(32).toString('base64url');
  const quote = await found(trx, sql`INSERT INTO payment_intents (vendor_id, attendee_id, origin, token_hash, total_paise, expires_at)
    VALUES (${q.vendorId}, ${q.attendeeId}, ${q.attendeeId ? 'stall_qr' : 'order_qr'}, ${hash(token)}, ${total}, now() + make_interval(mins => ${QUOTE_MINUTES}))
    RETURNING id, expires_at AS "expiresAt"`, 'Quote');
  for (const line of q.items) {
    const item = menu.get(line.itemId)!;
    await sql`INSERT INTO payment_intent_items (intent_id, vendor_id, menu_item_id, name, unit_price_paise, quantity)
      VALUES (${quote.id}, ${q.vendorId}, ${line.itemId}, ${item.name}, ${item.price}, ${line.quantity})`.execute(trx);
  }
  return { id: quote.id as string, token, totalPaise: total, expiresAt: quote.expiresAt as Date };
}

function checkStock(item: Row, quantity: number) {
  if (!item.available || item.stock === 0) throw rule(`${item.name} is sold out`);
  if (item.stock !== null && item.stock < quantity) throw rule(`Only ${item.stock} of ${item.name} left`);
}

const quoteState = sql`CASE WHEN q.status = 'open' AND q.expires_at <= now() THEN 'expired' ELSE q.status END`;
const quoteItems = sql`(SELECT json_agg(json_build_object('name', i.name, 'quantity', i.quantity, 'unitPricePaise', i.unit_price_paise) ORDER BY i.name)
  FROM payment_intent_items i WHERE i.intent_id = q.id)`;

/** What the attendee is asked to approve. A quote belonging to someone else does not exist for them. */
export async function readQuote(db: Database, p: Principal, token: string, passwordAbove: number) {
  const q = await found(db, sql`SELECT ${quoteState} AS status, q.total_paise::int AS "totalPaise", q.expires_at AS "expiresAt", ${quoteItems} AS items,
      json_build_object('name', v.name, 'code', v.stall_code, 'open', v.status = 'active') AS stall,
      (SELECT o.ledger_transaction_id FROM orders o WHERE o.intent_id = q.id AND o.attendee_id = ${p.userId}) AS "receiptId",
      coalesce((SELECT w.balance_paise::int FROM wallets w WHERE w.user_id = ${p.userId}), 0) AS "balancePaise"
    FROM payment_intents q JOIN vendors v ON v.id = q.vendor_id
    WHERE q.token_hash = ${hash(token)} AND (q.attendee_id IS NULL OR q.attendee_id = ${p.userId})`, 'Payment request');
  return { ...q, passwordNeeded: q.totalPaise > passwordAbove };
}

/** What the stall's own screen shows. It never says who is paying, or why an attempt failed. */
export const readStallQuote = (db: Database, vendorId: string, id: string) => found(db, sql`SELECT q.id, ${quoteState} AS status, q.total_paise::int AS "totalPaise",
    q.expires_at AS "expiresAt", q.refused_at AS "refusedAt", ${quoteItems} AS items, o.code AS "orderCode"
  FROM payment_intents q LEFT JOIN orders o ON o.intent_id = q.id WHERE q.id = ${id} AND q.vendor_id = ${vendorId}`, 'Payment request');

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A short code to call out at the stall, unique there. */
async function orderCode(trx: Database, vendorId: string) {
  for (;;) {
    const code = Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
    if (!await first(trx, sql`SELECT 1 FROM orders WHERE vendor_id = ${vendorId} AND code = ${code}`)) return code;
  }
}

async function checkPassword(db: Database, req: Request, p: Principal, password: string | undefined) {
  if (!password) throw new AppError(403, 'password_required', 'Enter your password to approve this amount');
  const failed = await found(db, sql`SELECT count(*)::int AS n FROM audit_logs WHERE actor_id = ${p.userId}
    AND action = 'payment.password_failed' AND created_at > now() - interval '15 minutes'`, 'Attempts');
  if (failed.n >= 10) throw new AppError(429, 'too_many_requests', 'Too many wrong passwords. Wait 15 minutes');
  const user = await found(db, sql`SELECT password_hash FROM users WHERE id = ${p.userId}`, 'Account');
  if (await verifyPassword(password, user.password_hash)) return;
  await log(db, req, p, 'payment.password_failed', 'user', p.userId);
  throw new AppError(403, 'password_wrong', 'That password is not right');
}

export interface Paid { orderId: string; receiptId: string; code: string; totalPaise: number }

/**
 * Debits the wallet and creates the order in one transaction, or does neither.
 * Lock order: idempotency key, quote, menu items by ID, wallet.
 */
export async function confirmPayment(db: Database, req: Request, p: Principal, token: string, body: z.infer<typeof confirmPaymentBody>, passwordAbove: number): Promise<Paid> {
  const request = hash(`${token}:${body.amountPaise}`);
  // Checked before anything is locked, because hashing a password is slow on purpose.
  const repeat = await first(db, sql`SELECT 1 FROM idempotency_keys WHERE actor_id = ${p.userId} AND operation = 'pay' AND key = ${body.key}`);
  if (!repeat && body.amountPaise > passwordAbove) await checkPassword(db, req, p, body.password);
  try {
    return await tx(db, async (trx) => {
      // A second copy of the same approval waits here until the first commits, then returns its result.
      const claimed = await first(trx, sql`INSERT INTO idempotency_keys (actor_id, operation, key, request_hash)
        VALUES (${p.userId}, 'pay', ${body.key}, ${request}) ON CONFLICT DO NOTHING RETURNING key`);
      if (!claimed) {
        const earlier = await found(trx, sql`SELECT request_hash = ${request} AS same, response_body AS result FROM idempotency_keys
          WHERE actor_id = ${p.userId} AND operation = 'pay' AND key = ${body.key}`, 'Payment');
        if (!earlier.same) throw conflict('id_reused', 'That approval was already used for a different payment');
        return earlier.result as Paid;
      }

      const quote = await found(trx, sql`SELECT id, vendor_id, status, total_paise::int AS total, expires_at <= now() AS expired FROM payment_intents
        WHERE token_hash = ${hash(token)} AND (attendee_id IS NULL OR attendee_id = ${p.userId}) FOR UPDATE`, 'Payment request');
      if (quote.status === 'used') throw conflict('already_paid', 'This order has already been paid');
      if (quote.status !== 'open') throw conflict('quote_closed', 'The stall withdrew this order');
      if (quote.expired) throw conflict('quote_expired', 'This order timed out. Start again');
      if (quote.total !== body.amountPaise) throw conflict('amount_changed', `The amount is ${money(quote.total)}. Check it and approve again`);
      const stall = await found(trx, sql`SELECT v.name, v.status, a.id AS account FROM vendors v JOIN ledger_accounts a ON a.vendor_id = v.id WHERE v.id = ${quote.vendor_id}`, 'Stall');
      if (stall.status !== 'active') throw rule('This stall is not taking payments');

      const lines = await rows(trx, sql`SELECT m.id, m.name, m.available, m.stock, m.archived_at, m.price_paise = i.unit_price_paise AS same_price, i.quantity
        FROM payment_intent_items i JOIN menu_items m ON m.id = i.menu_item_id WHERE i.intent_id = ${quote.id} ORDER BY m.id FOR UPDATE OF m`);
      for (const line of lines) {
        if (line.archived_at) throw rule(`${line.name} is no longer sold`);
        checkStock(line, line.quantity);
        if (!line.same_price) throw conflict('price_changed', `The price of ${line.name} changed. Start again to see the new amount`);
      }

      const wallet = await ensureWallet(trx, p.userId);
      const held = await found(trx, sql`SELECT balance_paise::int AS balance, status FROM wallets WHERE id = ${wallet.id} FOR UPDATE`, 'Wallet');
      if (held.status !== 'active') throw rule('Your wallet is frozen. Ask at a DOSM counter');
      if (held.balance < quote.total) throw new AppError(422, 'insufficient_balance', `Your balance is ${money(held.balance)}. You need ${money(quote.total - held.balance)} more`);

      const entry = await found(trx, sql`INSERT INTO ledger_transactions (kind, actor_id) VALUES ('purchase', ${p.userId}) RETURNING id`, 'Entry');
      await sql`INSERT INTO ledger_entries (transaction_id, account_id, amount_paise)
        VALUES (${entry.id}, ${wallet.account}, ${-quote.total}), (${entry.id}, ${stall.account}, ${quote.total})`.execute(trx);
      const order = await found(trx, sql`INSERT INTO orders (code, vendor_id, attendee_id, intent_id, ledger_transaction_id, total_paise)
        VALUES (${await orderCode(trx, quote.vendor_id)}, ${quote.vendor_id}, ${p.userId}, ${quote.id}, ${entry.id}, ${quote.total}) RETURNING id, code`, 'Order');
      await sql`INSERT INTO order_items (order_id, vendor_id, menu_item_id, name, unit_price_paise, quantity)
        SELECT ${order.id}, vendor_id, menu_item_id, name, unit_price_paise, quantity FROM payment_intent_items WHERE intent_id = ${quote.id}`.execute(trx);
      await sql`UPDATE payment_intents SET status = 'used', attendee_id = ${p.userId} WHERE id = ${quote.id}`.execute(trx);
      await takeStock(trx, quote.vendor_id, lines);

      const paid: Paid = { orderId: order.id, receiptId: entry.id, code: order.code, totalPaise: quote.total };
      await sql`UPDATE idempotency_keys SET response_status = 201, response_body = ${JSON.stringify(paid)}::jsonb
        WHERE actor_id = ${p.userId} AND operation = 'pay' AND key = ${body.key}`.execute(trx);
      await log(trx, req, p, 'payment.confirm', 'order', order.id, { amountPaise: quote.total, transactionId: entry.id });
      await notify(trx, [p.userId], { kind: 'wallet', title: `${money(quote.total)} paid to ${stall.name}`, body: `Order ${order.code}`, link: `/wallet/receipts/${entry.id}` });
      await broadcast(trx, 'stall', [`vendor:${quote.vendor_id}`, 'admin']);
      return paid;
    });
  } catch (err) {
    // Recorded after the rollback, so a refused payment leaves a trace but no money moved.
    if (err instanceof AppError && err.status !== 404) await recordRefusal(db, req, p, token, body.amountPaise, err.code);
    throw err;
  }
}

async function takeStock(trx: Database, vendorId: string, lines: Row[]) {
  for (const line of lines.filter((l) => l.stock !== null)) {
    const left = line.stock - line.quantity;
    const item = await found(trx, sql`UPDATE menu_items SET stock = ${left} WHERE id = ${line.id} RETURNING coalesce(low_stock_threshold, 0) AS low`, 'Item');
    if (left > item.low || line.stock <= item.low) continue;
    const people = await rows<{ user_id: string }>(trx, sql`SELECT user_id FROM vendor_members WHERE vendor_id = ${vendorId}`);
    await notify(trx, people.map((v) => v.user_id), { kind: 'stall', title: left ? `${line.name}: only ${left} left` : `${line.name} has sold out`, link: '/vendor' });
  }
}

async function recordRefusal(db: Database, req: Request, p: Principal, token: string, amountPaise: number, reason: string) {
  await tx(db, async (trx) => {
    const quote = await first(trx, sql`SELECT id, vendor_id FROM payment_intents WHERE token_hash = ${hash(token)}`);
    await log(trx, req, p, 'payment.refused', 'payment_intent', quote?.id ?? 'unknown', { reason, amountPaise });
    if (!quote) return;
    const open = await first(trx, sql`UPDATE payment_intents SET refused_at = now() WHERE id = ${quote.id} AND status = 'open' AND origin = 'order_qr' RETURNING id`);
    if (open) await broadcast(trx, 'stall', [`vendor:${quote.vendor_id}`, 'admin']);
  });
}
