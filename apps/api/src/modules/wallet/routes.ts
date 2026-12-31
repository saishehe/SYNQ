import { refillBody, resolveRefillBody, shiftCloseBody, shiftOpenBody } from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import type { Principal } from '../../core/principal.ts';
import { holds } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, first, forbidden, found, idParam, log, notify, rows, rule, tx } from '../shared.ts';
import { cashTaken, ensureWallet } from './service.ts';

const attendee = (db: Database, account: string) => first(db, sql`SELECT id, role_key AS role, full_name AS "fullName", student_id AS "studentId", email
  FROM users WHERE (email = lower(${account}) OR student_id = upper(${account})) AND role_key IN ('student','guest') AND status = 'active'`);

const refillColumns = sql`f.id, f.amount_paise::int AS "amountPaise", f.method, f.status, f.failure_reason AS "failureReason",
  f.submitted_account AS account, f.receipt_code AS "receiptCode", f.captured_offline AS offline, f.captured_at AS "capturedAt",
  o.full_name AS operator, u.full_name AS "accountName", f.returned_at AS "returnedAt",
  f.ledger_transaction_id AS "transactionId", EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = f.ledger_transaction_id) AS reversed`;
const refillFrom = sql`refills f JOIN users o ON o.id = f.operator_id LEFT JOIN wallets w ON w.id = f.wallet_id LEFT JOIN users u ON u.id = w.user_id`;

export function walletRoutes({ db }: ModuleDeps): Route[] {
  const readRefill = (trx: Database, id: string) => found(trx, sql`SELECT ${refillColumns} FROM ${refillFrom} WHERE f.id = ${id}`, 'Refill');

  /** Moves the money and marks the refill done, inside the caller's transaction. */
  async function credit(trx: Database, id: string, userId: string, amount: number, method: 'cash' | 'swd', p: Principal) {
    const wallet = await ensureWallet(trx, userId);
    const source = await found(trx, sql`SELECT id FROM ledger_accounts WHERE kind = ${method === 'cash' ? 'cash_on_hand' : 'swd_receivable'}
      AND wallet_id IS NULL AND vendor_id IS NULL`, 'Account');
    const entry = await found(trx, sql`INSERT INTO ledger_transactions (kind, actor_id) VALUES (${`refill_${method}`}, ${p.userId}) RETURNING id`, 'Entry');
    await sql`INSERT INTO ledger_entries (transaction_id, account_id, amount_paise)
      VALUES (${entry.id}, ${source.id}, ${-amount}), (${entry.id}, ${wallet.account}, ${amount})`.execute(trx);
    await sql`UPDATE refills SET status = 'succeeded', wallet_id = ${wallet.id}, failure_reason = NULL, ledger_transaction_id = ${entry.id}
      WHERE id = ${id}`.execute(trx);
    await notify(trx, [userId], { kind: 'wallet', title: `₹${(amount / 100).toFixed(2)} added to your wallet`, link: `/wallet/receipts/${entry.id}` });
    await broadcast(trx, 'wallet', ['dept:dosm', 'admin']);
  }

  /** Safe to call again with the same ID: the money is credited once. */
  async function refill(body: z.infer<typeof refillBody>, p: Principal, req: Request) {
    if (!holds(p, body.method === 'cash' ? 'refills.cash' : 'refills.swd')) throw forbidden();
    if (body.method === 'swd' && body.capturedOffline) throw rule('SWD deductions do not work offline');
    if (body.method === 'cash' && !body.receiptCode) throw rule('A cash refill needs a receipt code');
    return tx(db, async (trx) => {
      // Copies of one refill take turns. Inserting them together can deadlock between the ID and the receipt code.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${body.id}, 0))`.execute(trx);
      const shift = body.method === 'cash'
        // The shift that was open when the money was taken, even if it has been closed since.
        ? await first(trx, sql`SELECT id FROM cash_shifts WHERE operator_id = ${p.userId}
            AND (closed_at IS NULL OR ${body.capturedAt}::timestamptz <= closed_at) ORDER BY opened_at <= ${body.capturedAt}::timestamptz DESC, opened_at DESC LIMIT 1`)
        : undefined;
      if (body.method === 'cash' && !shift) throw rule('Open a cash shift first');
      const user = await attendee(trx, body.account);
      const problem = !user ? 'No active student or guest matches that account'
        : user.id === p.userId ? 'Another operator must refill your own wallet'
        : body.method === 'swd' && user.role !== 'student' ? 'SWD refills are for students only' : null;
      // The database checks who owns an SWD refill as it is written, so the wallet is named from the start.
      const walletId = user && !problem ? (await ensureWallet(trx, user.id)).id : null;
      const replay = async () => {
        const existing = await readRefill(trx, body.id);
        if (existing.amountPaise !== body.amountPaise || existing.method !== body.method || existing.account !== body.account) {
          throw new AppError(409, 'id_reused', 'That refill ID was already used for a different refill');
        }
        return existing;
      };
      if (await first(trx, sql`SELECT 1 FROM refills WHERE id = ${body.id}`)) return replay();
      // Cash already taken offline is never dropped: it waits to be sorted out.
      if (problem && !body.capturedOffline) throw rule(problem);
      const inserted = await first(trx, sql`INSERT INTO refills
        (id, wallet_id, submitted_account, amount_paise, method, operator_id, shift_id, receipt_code, captured_offline, captured_at)
        VALUES (${body.id}, ${walletId}, ${body.account}, ${body.amountPaise}, ${body.method}, ${p.userId}, ${shift?.id ?? null},
          ${body.method === 'cash' ? body.receiptCode : null}, ${body.capturedOffline}, ${body.capturedAt})
        ON CONFLICT (id) DO NOTHING RETURNING id`);
      if (!inserted) return replay();
      if (problem) {
        await sql`UPDATE refills SET status = 'failed', failure_reason = ${problem} WHERE id = ${body.id}`.execute(trx);
        await broadcast(trx, 'wallet', ['dept:dosm', 'admin']);
      } else await credit(trx, body.id, user!.id, body.amountPaise, body.method, p);
      await log(trx, req, p, `wallet.refill_${body.method}`, 'refill', body.id, { amountPaise: body.amountPaise, failed: !!problem });
      return readRefill(trx, body.id);
    });
  }

  const operator = { kind: 'permission', permission: 'wallet.lookup' } as const;
  const openShift = (trx: Database, p: Principal) => first(trx, sql`SELECT s.id, s.opened_at AS "openedAt", s.opening_float_paise::int AS "openingFloatPaise",
    ${cashTaken}::int AS "takenPaise"
    FROM cash_shifts s WHERE s.operator_id = ${p.userId} AND s.closed_at IS NULL`);

  return [
    route({
      method: 'get', path: '/me/wallet', policy: { kind: 'permission', permission: 'wallet.own' },
      handler: ({ principal }) => tx(db, async (trx) => {
        const wallet = await ensureWallet(trx, principal.userId);
        return {
          ...await found(trx, sql`SELECT balance_paise::int AS "balancePaise" FROM wallets WHERE id = ${wallet.id}`, 'Wallet'),
          transactions: await rows(trx, sql`SELECT t.id, t.kind, e.amount_paise::int AS "amountPaise", t.created_at AS at, v.name AS stall, o.code
            FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
            LEFT JOIN orders o ON o.ledger_transaction_id IN (t.id, t.reverses_id) LEFT JOIN vendors v ON v.id = o.vendor_id WHERE e.account_id = ${wallet.account}
            ORDER BY e.id DESC LIMIT 100`),
        };
      }),
    }),
    route({
      method: 'get', path: '/wallet/lookup', policy: operator, query: z.object({ account: z.string().trim().min(3).max(254) }),
      handler: async ({ query }) => {
        const user = await attendee(db, query.account);
        if (!user) throw new AppError(404, 'not_found', 'No active student or guest matches that account');
        const wallet = await first(db, sql`SELECT balance_paise::int AS "balancePaise" FROM wallets WHERE user_id = ${user.id}`);
        return { fullName: user.fullName, studentId: user.studentId, kind: user.role, balancePaise: wallet?.balancePaise ?? 0 };
      },
    }),
    route({
      method: 'get', path: '/shifts/current', policy: { kind: 'permission', permission: 'refills.cash' },
      handler: async ({ principal }) => ({ shift: await openShift(db, principal) ?? null }),
    }),
    route({
      method: 'post', path: '/shifts', policy: { kind: 'permission', permission: 'refills.cash' }, body: shiftOpenBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        if (await openShift(trx, principal)) throw rule('You already have an open shift');
        const row = await found(trx, sql`INSERT INTO cash_shifts (operator_id, opening_float_paise) VALUES (${principal.userId}, ${body.openingFloatPaise}) RETURNING id`, 'Shift');
        await log(trx, req, principal, 'wallet.shift_open', 'cash_shift', row.id, body);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'post', path: '/shifts/:id/close', policy: { kind: 'permission', permission: 'refills.cash' }, params: idParam, body: shiftCloseBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const shift = await openShift(trx, principal);
        if (shift?.id !== params.id) throw new AppError(404, 'not_found', 'Shift not found');
        await sql`UPDATE cash_shifts SET closed_at = now(), counted_paise = ${body.countedPaise} WHERE id = ${params.id}`.execute(trx);
        const expectedPaise = shift.openingFloatPaise + shift.takenPaise;
        await log(trx, req, principal, 'wallet.shift_close', 'cash_shift', params.id, { countedPaise: body.countedPaise, expectedPaise });
        return { expectedPaise, countedPaise: body.countedPaise };
      }),
    }),
    route({
      method: 'post', path: '/refills', policy: operator, body: refillBody,
      handler: ({ body, principal, req }) => refill(body, principal, req),
    }),
    route({
      method: 'get', path: '/refills', policy: operator,
      handler: () => rows(db, sql`SELECT ${refillColumns} FROM ${refillFrom} ORDER BY f.status = 'failed' DESC, f.created_at DESC LIMIT 100`),
    }),
    route({
      method: 'post', path: '/refills/:id/resolve', policy: { kind: 'permission', permission: 'refills.cash' }, params: idParam, body: resolveRefillBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const f = await found(trx, sql`SELECT status, method, returned_at, amount_paise::int AS amount FROM refills WHERE id = ${params.id} FOR UPDATE`, 'Refill');
        if (f.status !== 'failed' || f.method !== 'cash' || f.returned_at) throw rule('Only a failed cash refill can be corrected');
        const user = await attendee(trx, body.account);
        if (!user) throw rule('No active student or guest matches that account');
        if (user.id === principal.userId) throw rule('Another operator must refill your own wallet');
        await credit(trx, params.id, user.id, f.amount, 'cash', principal);
        await log(trx, req, principal, 'wallet.refill_resolve', 'refill', params.id, { account: body.account });
        return readRefill(trx, params.id);
      }),
    }),
  ];
}
