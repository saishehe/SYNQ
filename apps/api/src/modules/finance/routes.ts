import { decisionBody, reasonBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { found, idParam, rows, tx } from '../shared.ts';
import { cashTaken } from '../wallet/service.ts';
import { decideRefund, ledgerChecks, returnCash, reverseRefill } from './service.ts';

/** Reconciliation for DOSM and Super Admin. Everything is added up from the ledger when asked. */
export function financeRoutes({ db }: ModuleDeps): Route[] {
  const read = { kind: 'permission', permission: 'finance.read' } as const;
  const approve = { kind: 'permission', permission: 'refunds.approve' } as const;
  return [
    route({
      method: 'get', path: '/finance/reconciliation', policy: read,
      // One snapshot, so payments arriving meanwhile cannot make the parts disagree.
      handler: () => db.transaction().setIsolationLevel('repeatable read').execute(async (trx) => ({
        at: new Date().toISOString(),
        checks: await ledgerChecks(trx),
        // Cash and SWD are held as negatives in the ledger; shown here as what we have.
        money: await found(trx, sql`SELECT
          coalesce(-sum(e.amount_paise) FILTER (WHERE a.kind = 'cash_on_hand'), 0)::bigint::float8 AS "cashPaise",
          coalesce(-sum(e.amount_paise) FILTER (WHERE a.kind = 'swd_receivable'), 0)::bigint::float8 AS "swdPaise",
          coalesce(sum(e.amount_paise) FILTER (WHERE a.kind = 'wallet'), 0)::bigint::float8 AS "walletsPaise",
          coalesce(sum(e.amount_paise) FILTER (WHERE a.kind = 'vendor_payable'), 0)::bigint::float8 AS "stallsPaise",
          coalesce(sum(e.amount_paise) FILTER (WHERE a.kind = 'ticket_revenue'), 0)::bigint::float8 AS "ticketsPaise",
          (SELECT coalesce(sum(amount_paise), 0)::bigint::float8 FROM refills WHERE status = 'failed' AND returned_at IS NULL) AS "uncreditedPaise"
          FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id`, 'Totals'),
        stalls: await rows(trx, sql`SELECT v.id, v.name, count(o.id)::int AS orders, coalesce(sum(o.total_paise), 0)::bigint::float8 AS "salesPaise",
            coalesce(sum(o.total_paise) FILTER (WHERE o.status = 'refunded'), 0)::bigint::float8 AS "refundsPaise",
            coalesce((SELECT sum(e.amount_paise) FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.vendor_id = v.id), 0)::bigint::float8 AS "owedPaise"
          FROM vendors v LEFT JOIN orders o ON o.vendor_id = v.id GROUP BY v.id ORDER BY v.name`),
        shifts: await rows(trx, sql`SELECT s.id, u.full_name AS operator, s.opened_at AS "openedAt", s.closed_at AS "closedAt", s.opening_float_paise::float8 AS "floatPaise",
            ${cashTaken}::float8 AS "takenPaise", (s.opening_float_paise + ${cashTaken})::float8 AS "expectedPaise", s.counted_paise::float8 AS "countedPaise",
            (s.counted_paise - s.opening_float_paise - ${cashTaken})::float8 AS "differencePaise"
          FROM cash_shifts s JOIN users u ON u.id = s.operator_id ORDER BY s.opened_at DESC LIMIT 50`),
        failed: await rows(trx, sql`SELECT f.id, f.submitted_account AS account, f.amount_paise::int AS "amountPaise", f.receipt_code AS "receiptCode", f.failure_reason AS reason,
            f.captured_at AS "capturedAt", u.full_name AS operator FROM refills f JOIN users u ON u.id = f.operator_id
          WHERE f.status = 'failed' AND f.returned_at IS NULL ORDER BY f.captured_at`),
      })),
    }),
    route({
      method: 'get', path: '/finance/transactions', policy: read,
      query: z.object({ q: z.string().trim().max(100).optional(), kind: z.enum(['refill_cash', 'refill_swd', 'purchase', 'refund', 'correction', 'ticket_sale', 'ticket_refund']).optional() }),
      handler: ({ query }) => rows(db, sql`SELECT * FROM (
          SELECT t.id, t.kind, t.created_at AS at, t.note, u.full_name AS actor, coalesce(h.full_name, k.holder) AS holder,
            (SELECT sum(x.amount_paise) FROM ledger_entries x WHERE x.transaction_id = t.id AND x.amount_paise > 0)::float8 AS "amountPaise",
            coalesce(o.code, f.receipt_code, k.reference) AS code, v.name AS stall, f.id AS "refillId", f.operator_id AS "operatorId",
            EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = t.id) AS reversed
          FROM ledger_transactions t JOIN users u ON u.id = t.actor_id
          LEFT JOIN LATERAL (SELECT p.full_name FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id JOIN wallets w ON w.id = a.wallet_id
            JOIN users p ON p.id = w.user_id WHERE e.transaction_id = t.id LIMIT 1) h ON true
          LEFT JOIN orders o ON o.ledger_transaction_id IN (t.id, t.reverses_id) LEFT JOIN vendors v ON v.id = o.vendor_id
          LEFT JOIN refills f ON f.ledger_transaction_id IN (t.id, t.reverses_id)
          LEFT JOIN LATERAL (SELECT coalesce(g.reference, y.reference) AS reference, coalesce(m.full_name, w.full_name) AS holder FROM tickets q JOIN ticket_orders y ON y.id = q.order_id
            LEFT JOIN group_bookings g ON g.id = y.group_id LEFT JOIN group_members m ON m.id = q.group_member_id LEFT JOIN users w ON w.id = q.holder_id WHERE q.ledger_transaction_id IN (t.id, t.reverses_id)) k ON true) x
        WHERE (${query.kind ?? null}::text IS NULL OR kind = ${query.kind ?? null})
          AND (${query.q ?? null}::text IS NULL OR strpos(lower(concat_ws(' ', id, code, holder, stall)), lower(${query.q ?? null})) > 0)
        ORDER BY at DESC LIMIT 100`),
    }),
    route({
      method: 'get', path: '/refunds', policy: approve,
      handler: () => rows(db, sql`SELECT r.id, r.status, r.reason, r.created_at AS at, r.decision_note AS note, r.decided_at AS "decidedAt", d.full_name AS "decidedBy",
          o.code, o.total_paise::int AS "totalPaise", o.created_at AS "paidAt", v.name AS stall, a.full_name AS attendee,
          (SELECT string_agg(i.quantity || ' × ' || i.name, ', ' ORDER BY i.name) FROM order_items i WHERE i.order_id = o.id) AS items
        FROM refund_requests r JOIN orders o ON o.id = r.order_id JOIN vendors v ON v.id = r.vendor_id JOIN users a ON a.id = o.attendee_id
        LEFT JOIN users d ON d.id = r.decided_by ORDER BY r.status = 'requested' DESC, r.created_at DESC LIMIT 100`),
    }),
    route({
      method: 'post', path: '/refunds/:id/decision', policy: approve, params: idParam, body: decisionBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => decideRefund(trx, req, principal, params.id, body.decision === 'approve', body.note)),
    }),
    route({
      method: 'post', path: '/refills/:id/reverse', policy: approve, params: idParam, body: reasonBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => reverseRefill(trx, req, principal, params.id, body.reason)),
    }),
    route({
      method: 'post', path: '/refills/:id/return', policy: approve, params: idParam, body: reasonBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => returnCash(trx, req, principal, params.id, body.reason)),
    }),
  ];
}
