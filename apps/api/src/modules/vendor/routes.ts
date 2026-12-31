import { orderStatusBody, queueBody, reasonBody, stallItemBody, stallItemPatch, vendorQuoteBody, vendorScheduleBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { AppError } from '../../core/errors.ts';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { createQuote, readStallQuote } from '../payments/service.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, found, holdersOf, idParam, log, notify, rows, rule, tx } from '../shared.ts';

const columns = ['id', 'name', 'price_paise as pricePaise', 'max_price_paise as maxPricePaise', 'available', 'stock', 'low_stock_threshold as lowStockThreshold'] as const;
const overLimit = () => new AppError(422, 'price_limit', 'That price is above the limit set by Admin');

/**
 * No route here takes a vendor ID: the stall is read from the session.
 * No response includes anything that identifies an attendee.
 */
export function vendorRoutes({ db }: ModuleDeps): Route[] {
  const menuChanged = (trx: Database, vendorId: string) => broadcast(trx, 'stall', [`vendor:${vendorId}`, 'admin']);
  return [
    route({
      method: 'get', path: '/vendor/menu', policy: { kind: 'vendor' },
      handler: ({ principal }) => db.selectFrom('menu_items').where('vendor_id', '=', principal.vendor!.id)
        .where('archived_at', 'is', null).select(columns).orderBy('name').execute(),
    }),
    route({
      method: 'post', path: '/vendor/menu', policy: { kind: 'vendor' }, body: stallItemBody,
      handler: async ({ body, principal, req, res }) => {
        res.status(201);
        return db.transaction().execute(async (trx) => {
          const item = await trx.insertInto('menu_items')
            .values({ vendor_id: principal.vendor!.id, name: body.name, price_paise: String(body.pricePaise),
              stock: body.stock ?? null, low_stock_threshold: body.lowStockThreshold ?? null })
            .returning(columns).executeTakeFirstOrThrow();
          await audit(trx, req, { actorId: principal.userId, action: 'menu.create', entityType: 'menu_item', entityId: item.id });
          await menuChanged(trx, principal.vendor!.id);
          return item;
        });
      },
    }),
    route({
      method: 'patch', path: '/vendor/menu/:itemId', policy: { kind: 'vendor' }, params: z.object({ itemId: z.uuid() }), body: stallItemPatch,
      handler: ({ params, body, principal, req }) => db.transaction().execute(async (trx) => {
        const current = await trx.selectFrom('menu_items').where('id', '=', params.itemId)
          .where('vendor_id', '=', principal.vendor!.id).where('archived_at', 'is', null)
          .select('max_price_paise').forUpdate().executeTakeFirst();
        // Another stall's item looks exactly like one that does not exist.
        if (!current) throw new AppError(404, 'not_found', 'Menu item not found');
        if (body.pricePaise && current.max_price_paise && body.pricePaise > Number(current.max_price_paise)) throw overLimit();
        const item = await trx.updateTable('menu_items').set({
          ...(body.name !== undefined && { name: body.name }),
          ...(body.pricePaise !== undefined && { price_paise: String(body.pricePaise) }),
          ...(body.available !== undefined && { available: body.available }),
          ...(body.stock !== undefined && { stock: body.stock }),
          ...(body.lowStockThreshold !== undefined && { low_stock_threshold: body.lowStockThreshold }),
        }).where('id', '=', params.itemId).returning(columns).executeTakeFirstOrThrow();
        await audit(trx, req, { actorId: principal.userId, action: 'menu.update', entityType: 'menu_item', entityId: item.id, details: body });
        await menuChanged(trx, principal.vendor!.id);
        return item;
      }),
    }),
    route({
      method: 'delete', path: '/vendor/menu/:itemId', policy: { kind: 'vendor' }, params: z.object({ itemId: z.uuid() }),
      // Archived rather than deleted, so past orders still make sense.
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`UPDATE menu_items SET archived_at = now(), available = false
          WHERE id = ${params.itemId} AND vendor_id = ${principal.vendor!.id} AND archived_at IS NULL RETURNING id`, 'Menu item');
        await log(trx, req, principal, 'menu.remove', 'menu_item', params.itemId);
        await menuChanged(trx, principal.vendor!.id);
      }),
    }),
    route({
      method: 'get', path: '/vendor/sales', policy: { kind: 'vendor' }, query: z.object({ days: z.coerce.number().int().min(1).max(60).default(7) }),
      handler: async ({ principal, query }) => {
        const local = sql`o.created_at AT TIME ZONE 'Asia/Kolkata'`;
        const today = sql`date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata')`;
        const inRange = sql`o.vendor_id = ${principal.vendor!.id} AND ${local} >= ${today} - make_interval(days => ${query.days - 1})`;
        const counted = sql`${inRange} AND o.status <> 'refunded'`;
        return {
          ...await found(db, sql`SELECT coalesce(sum(total_paise) FILTER (WHERE status <> 'refunded'), 0)::int AS "revenuePaise",
            count(*) FILTER (WHERE status <> 'refunded')::int AS orders, coalesce(round(avg(total_paise) FILTER (WHERE status <> 'refunded')), 0)::int AS "averagePaise",
            coalesce(sum(total_paise) FILTER (WHERE status = 'refunded'), 0)::int AS "refundedPaise", count(*) FILTER (WHERE status = 'refunded')::int AS refunds
            FROM orders o WHERE ${inRange}`, 'Sales'),
          byItem: await rows(db, sql`SELECT i.name, sum(i.quantity)::int AS quantity, sum(i.quantity * i.unit_price_paise)::int AS "revenuePaise"
            FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${counted} GROUP BY i.name ORDER BY 3 DESC, 1`),
          // Days and hours without sales are included, so gaps are visible.
          byDay: await rows(db, sql`SELECT to_char(d, 'YYYY-MM-DD') AS day, count(o.id)::int AS orders, coalesce(sum(o.total_paise), 0)::int AS "revenuePaise"
            FROM generate_series(${today} - make_interval(days => ${query.days - 1}), ${today}, interval '1 day') d
            LEFT JOIN orders o ON ${counted} AND date_trunc('day', ${local}) = d GROUP BY d ORDER BY d`),
          byHour: await rows(db, sql`SELECT h AS hour, count(o.id)::int AS orders, coalesce(sum(o.total_paise), 0)::int AS "revenuePaise"
            FROM generate_series(0, 23) h LEFT JOIN orders o ON ${counted} AND extract(hour FROM ${local}) = h GROUP BY h ORDER BY h`),
        };
      },
    }),
    route({
      method: 'get', path: '/vendor/transactions', policy: { kind: 'vendor' },
      handler: async ({ principal }) => {
        const own = sql`FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id AND a.vendor_id = ${principal.vendor!.id}`;
        return {
          ...await found(db, sql`SELECT coalesce(sum(e.amount_paise), 0)::float8 AS "owedPaise" ${own}`, 'Balance'),
          list: await rows(db, sql`SELECT t.id, t.kind, t.created_at AS at, e.amount_paise::int AS "amountPaise", o.code ${own}
            JOIN ledger_transactions t ON t.id = e.transaction_id LEFT JOIN orders o ON o.ledger_transaction_id IN (t.id, t.reverses_id)
            ORDER BY e.id DESC LIMIT 100`),
        };
      },
    }),

    // ---- Taking a payment: the stall says what is being bought. It cannot say who pays, and nothing here moves money.
    route({
      method: 'post', path: '/vendor/quotes', policy: { kind: 'vendor' }, body: vendorQuoteBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const vendor = await found(trx, sql`SELECT status FROM vendors WHERE id = ${principal.vendor!.id}`, 'Stall');
        if (vendor.status !== 'active') throw rule('Your stall is paused. Ask the organisers');
        const quote = await createQuote(trx, { vendorId: principal.vendor!.id, attendeeId: null, items: body.items });
        await log(trx, req, principal, 'vendor.quote', 'payment_intent', quote.id, { totalPaise: quote.totalPaise });
        res.status(201);
        return quote;
      }),
    }),
    route({
      method: 'get', path: '/vendor/quotes/:id', policy: { kind: 'vendor' }, params: idParam,
      handler: ({ params, principal }) => readStallQuote(db, principal.vendor!.id, params.id),
    }),
    route({
      method: 'post', path: '/vendor/quotes/:id/cancel', policy: { kind: 'vendor' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const quote = await found(trx, sql`SELECT status FROM payment_intents WHERE id = ${params.id} AND vendor_id = ${principal.vendor!.id}
          AND origin = 'order_qr' FOR UPDATE`, 'Payment request');
        if (quote.status === 'used') throw rule('This order has just been paid');
        await sql`UPDATE payment_intents SET status = 'cancelled' WHERE id = ${params.id}`.execute(trx);
        await log(trx, req, principal, 'vendor.quote_cancel', 'payment_intent', params.id);
      }),
    }),
    route({
      method: 'post', path: '/vendor/orders/:id/status', policy: { kind: 'vendor' }, params: idParam, body: orderStatusBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const order = await found(trx, sql`SELECT status, code, attendee_id, ledger_transaction_id AS receipt FROM orders
          WHERE id = ${params.id} AND vendor_id = ${principal.vendor!.id} FOR UPDATE`, 'Order');
        if (order.status === 'refund_requested') throw rule('A refund is being decided for this order');
        await sql`UPDATE orders SET status = ${body.status} WHERE id = ${params.id}`.execute(trx);
        await log(trx, req, principal, `order.${body.status}`, 'order', params.id);
        if (body.status === 'ready' && order.status !== 'ready') {
          await notify(trx, [order.attendee_id], { kind: 'wallet', title: `Order ${order.code} is ready at ${principal.vendor!.name}`, link: `/wallet/receipts/${order.receipt}` });
        } else await broadcast(trx, 'wallet', [`user:${order.attendee_id}`]);
        await broadcast(trx, 'stall', [`vendor:${principal.vendor!.id}`, 'admin']);
      }),
    }),
    /** The stall asks; DOSM decides. A stall cannot send money to a wallet itself. */
    route({
      method: 'post', path: '/vendor/orders/:id/refund', policy: { kind: 'vendor' }, params: idParam, body: reasonBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const order = await found(trx, sql`SELECT status, code FROM orders WHERE id = ${params.id} AND vendor_id = ${principal.vendor!.id} FOR UPDATE`, 'Order');
        if (!['paid', 'ready', 'collected'].includes(order.status)) throw rule('A refund was already requested or made for this order');
        await sql`INSERT INTO refund_requests (order_id, vendor_id, reason, previous_status, requested_by)
          VALUES (${params.id}, ${principal.vendor!.id}, ${body.reason}, ${order.status}, ${principal.userId})`.execute(trx);
        await sql`UPDATE orders SET status = 'refund_requested' WHERE id = ${params.id}`.execute(trx);
        await log(trx, req, principal, 'refund.request', 'order', params.id, body);
        await notify(trx, await holdersOf(trx, 'refunds.approve'), { kind: 'wallet', title: `Refund requested: ${principal.vendor!.name}, order ${order.code}`, body: body.reason });
        await broadcast(trx, 'stall', [`vendor:${principal.vendor!.id}`, 'admin']);
      }),
    }),
    route({
      method: 'get', path: '/vendor/schedule', policy: { kind: 'vendor' },
      handler: ({ principal }) => rows(db, sql`SELECT id, kind, note, starts_at AS "from", ends_at AS "to" FROM vendor_schedule_items
        WHERE vendor_id = ${principal.vendor!.id} ORDER BY starts_at`),
    }),
    route({
      method: 'post', path: '/vendor/schedule', policy: { kind: 'vendor' }, body: vendorScheduleBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO vendor_schedule_items (vendor_id, kind, note, starts_at, ends_at)
          VALUES (${principal.vendor!.id}, ${body.kind}, ${body.note ?? null}, ${body.from}, ${body.to}) RETURNING id`, 'Entry');
        await log(trx, req, principal, 'vendor.schedule_add', 'vendor_schedule_item', row.id, body);
        await broadcast(trx, 'stall', [`vendor:${principal.vendor!.id}`, 'members', 'admin']);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'delete', path: '/vendor/schedule/:id', policy: { kind: 'vendor' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`DELETE FROM vendor_schedule_items WHERE id = ${params.id} AND vendor_id = ${principal.vendor!.id} RETURNING id`, 'Entry');
        await log(trx, req, principal, 'vendor.schedule_remove', 'vendor_schedule_item', params.id);
        await broadcast(trx, 'stall', [`vendor:${principal.vendor!.id}`, 'members', 'admin']);
      }),
    }),
    route({
      method: 'post', path: '/vendor/queue-reports', policy: { kind: 'vendor' }, body: queueBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO queue_reports (vendor_id, level, people_waiting, reported_by)
          VALUES (${principal.vendor!.id}, ${body.level}, ${body.peopleWaiting ?? null}, ${principal.userId}) RETURNING id`, 'Report');
        await log(trx, req, principal, 'vendor.queue_report', 'queue_report', row.id, body);
        await broadcast(trx, 'stall', [`vendor:${principal.vendor!.id}`, 'members', 'admin']);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'get', path: '/admin/vendors/:id/schedule', policy: { kind: 'permission', permission: 'vendors.manage' }, params: idParam,
      handler: ({ params }) => rows(db, sql`SELECT id, kind, note, starts_at AS "from", ends_at AS "to" FROM vendor_schedule_items
        WHERE vendor_id = ${params.id} ORDER BY starts_at`),
    }),
    route({
      method: 'get', path: '/vendor/orders', policy: { kind: 'vendor' },
      handler: ({ principal }) => rows(db, sql`SELECT o.id, o.code, o.status, o.total_paise::int AS "totalPaise", o.created_at AS "createdAt",
          o.ledger_transaction_id AS "transactionId", (SELECT json_agg(json_build_object('name', i.name, 'quantity', i.quantity, 'unitPricePaise', i.unit_price_paise) ORDER BY i.name)
            FROM order_items i WHERE i.order_id = o.id) AS items, r.reason AS "refundReason", r.decision_note AS "refundNote", r.status AS "refundStatus"
        FROM orders o LEFT JOIN LATERAL (SELECT reason, decision_note, status FROM refund_requests WHERE order_id = o.id ORDER BY created_at DESC LIMIT 1) r ON true
        WHERE o.vendor_id = ${principal.vendor!.id} ORDER BY o.status IN ('paid','ready') DESC, o.created_at DESC LIMIT 100`),
    }),
  ];
}
