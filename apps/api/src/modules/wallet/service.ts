import { sql } from 'kysely';
import type { Database } from '../../db/client.ts';
import { found } from '../shared.ts';

/** Students and guests have a wallet. It is opened the first time it is needed. */
export async function ensureWallet(trx: Database, userId: string): Promise<{ id: string; account: string }> {
  await sql`INSERT INTO wallets (user_id) VALUES (${userId}) ON CONFLICT DO NOTHING`.execute(trx);
  const wallet = await found(trx, sql`SELECT id FROM wallets WHERE user_id = ${userId}`, 'Wallet');
  await sql`INSERT INTO ledger_accounts (kind, wallet_id) VALUES ('wallet', ${wallet.id}) ON CONFLICT DO NOTHING`.execute(trx);
  const account = await found(trx, sql`SELECT id FROM ledger_accounts WHERE wallet_id = ${wallet.id}`, 'Wallet');
  return { id: wallet.id, account: account.id };
}

/** Posts the exact opposite of an earlier transaction. The ledger is never edited, and the database allows this once. */
export async function reverse(trx: Database, actor: string, transactionId: string, kind: 'refund' | 'correction' | 'ticket_refund', note: string): Promise<string> {
  const entry = await found(trx, sql`INSERT INTO ledger_transactions (kind, actor_id, reverses_id, note) VALUES (${kind}, ${actor}, ${transactionId}, ${note}) RETURNING id`, 'Entry');
  await sql`INSERT INTO ledger_entries (transaction_id, account_id, amount_paise)
    SELECT ${entry.id}, account_id, -amount_paise FROM ledger_entries WHERE transaction_id = ${transactionId} ORDER BY account_id`.execute(trx);
  return entry.id;
}

/** Cash a shift should hold beyond its float: everything taken, less what was handed back or entered by mistake. */
export const cashTaken = sql`coalesce((SELECT sum(f.amount_paise) FROM refills f WHERE f.shift_id = s.id AND f.status <> 'pending' AND f.returned_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses_id = f.ledger_transaction_id)), 0)`;
