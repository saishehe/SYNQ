import { attendeeQuoteBody, confirmPaymentBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { found, idParam, rows, rule, tx } from '../shared.ts';
import { confirmPayment, createQuote, readQuote } from './service.ts';

const tokenParam = z.object({ token: z.string().regex(/^[\w-]{43}$/) });

/** Only the attendee's side. A vendor account has none of these permissions. */
export function paymentRoutes({ db, config }: ModuleDeps): Route[] {
  const pay = { kind: 'permission', permission: 'wallet.pay' } as const;
  const own = { kind: 'permission', permission: 'wallet.own' } as const;
  const above = config.PAYMENT_PASSWORD_ABOVE_PAISE;
  return [
    /** Opened by the stall's printed QR */
    route({
      method: 'get', path: '/pay/stalls/:code', policy: pay, params: z.object({ code: z.string().max(40) }),
      handler: async ({ params }) => {
        const stall = await found(db, sql`SELECT id, name, stall_code AS code, status = 'active' AS open FROM vendors
          WHERE stall_code = ${params.code} AND status <> 'closed'`, 'Stall');
        const { id, ...rest } = stall;
        return { ...rest, items: await rows(db, sql`SELECT id, name, price_paise::int AS "pricePaise", available AND coalesce(stock, 1) > 0 AS available,
          least(stock, 20) AS most FROM menu_items WHERE vendor_id = ${id} AND archived_at IS NULL ORDER BY name`) };
      },
    }),
    route({
      method: 'post', path: '/pay/quotes', policy: pay, body: attendeeQuoteBody,
      handler: ({ body, principal, res }) => tx(db, async (trx) => {
        const stall = await found(trx, sql`SELECT id, status FROM vendors WHERE stall_code = ${body.stallCode} AND status <> 'closed'`, 'Stall');
        if (stall.status !== 'active') throw rule('This stall is not taking payments');
        const { token } = await createQuote(trx, { vendorId: stall.id, attendeeId: principal.userId, items: body.items });
        res.status(201);
        return { token };
      }),
    }),
    route({
      method: 'get', path: '/pay/quotes/:token', policy: pay, params: tokenParam,
      handler: ({ params, principal }) => readQuote(db, principal, params.token, above),
    }),
    route({
      method: 'post', path: '/pay/quotes/:token/confirm', policy: pay, params: tokenParam, body: confirmPaymentBody,
      handler: async ({ params, body, principal, req, res }) => {
        const paid = await confirmPayment(db, req, principal, params.token, body, above);
        res.status(201);
        return paid;
      },
    }),
    /** After a lost connection: did that approval go through? */
    route({
      method: 'get', path: '/me/payments/:id', policy: own, params: idParam,
      handler: async ({ params, principal }) => (await found(db, sql`SELECT response_body AS paid FROM idempotency_keys
        WHERE actor_id = ${principal.userId} AND operation = 'pay' AND key = ${params.id}`, 'Payment')).paid,
    }),
    route({
      method: 'get', path: '/me/orders', policy: own,
      handler: ({ principal }) => rows(db, sql`SELECT o.id, o.code, o.status, o.total_paise::int AS "totalPaise", o.created_at AS at, v.name AS stall,
          o.ledger_transaction_id AS "receiptId", (SELECT string_agg(i.quantity || ' × ' || i.name, ', ' ORDER BY i.name) FROM order_items i WHERE i.order_id = o.id) AS items
        FROM orders o JOIN vendors v ON v.id = o.vendor_id WHERE o.attendee_id = ${principal.userId} ORDER BY o.created_at DESC LIMIT 100`),
    }),
    /** A receipt for any movement in your own wallet */
    route({
      method: 'get', path: '/me/receipts/:id', policy: own, params: idParam,
      handler: ({ params, principal }) => found(db, sql`SELECT t.id, t.kind, t.created_at AS at, e.amount_paise::int AS "amountPaise", t.note,
          t.reverses_id AS "reversesId", (SELECT r.id FROM ledger_transactions r WHERE r.reverses_id = t.id) AS "reversedBy",
          (SELECT json_build_object('code', o.code, 'status', o.status, 'stall', v.name,
            'items', (SELECT json_agg(json_build_object('name', i.name, 'quantity', i.quantity, 'unitPricePaise', i.unit_price_paise) ORDER BY i.name) FROM order_items i WHERE i.order_id = o.id))
            FROM orders o JOIN vendors v ON v.id = o.vendor_id WHERE o.ledger_transaction_id IN (t.id, t.reverses_id)) AS "order",
          (SELECT json_build_object('method', f.method, 'code', f.receipt_code, 'offline', f.captured_offline, 'takenAt', f.captured_at)
            FROM refills f WHERE f.ledger_transaction_id IN (t.id, t.reverses_id)) AS refill
        FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id JOIN ledger_accounts a ON a.id = e.account_id
        JOIN wallets w ON w.id = a.wallet_id WHERE t.id = ${params.id} AND w.user_id = ${principal.userId}`, 'Receipt'),
    }),
  ];
}
