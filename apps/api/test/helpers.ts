import { randomBytes, randomUUID } from 'node:crypto';
import type { Role } from '@atmos/contracts';
import { Pool, type PoolClient } from 'pg';

export const appPool = () => new Pool({ connectionString: process.env.TEST_DATABASE_URL!, max: 20 });
export type Queryable = Pool | PoolClient;

export async function insert(db: Queryable, table: string, row: Record<string, unknown>): Promise<string> {
  const keys = Object.keys(row);
  const { rows } = await db.query(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
    Object.values(row));
  return rows[0].id;
}
export const createUser = (db: Queryable, role: Role) => insert(db, 'users', {
  role_key: role, email: `${randomUUID()}@example.test`, password_hash: 'not-a-real-hash', full_name: 'Test Person', initials: 'TP',
});
export async function createWallet(db: Queryable, userId: string) {
  const { rows: [wallet] } = await db.query('INSERT INTO wallets (user_id) VALUES ($1) RETURNING id', [userId]);
  const account = await insert(db, 'ledger_accounts', { kind: 'wallet', wallet_id: wallet.id });
  return { id: wallet.id as string, account };
}
export async function tx<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (err) { await client.query('ROLLBACK'); throw err; } finally { client.release(); }
}
/** Moves money between two accounts, as the wallet module will. */
export const transfer = (pool: Pool, actor: string, kind: string, from: string, to: string, amount: number) =>
  tx(pool, async (c) => {
    const id = await insert(c, 'ledger_transactions', { kind, actor_id: actor });
    await c.query('INSERT INTO ledger_entries (transaction_id, account_id, amount_paise) VALUES ($1,$2,$3),($1,$4,$5)',
      [id, from, -amount, to, amount]);
    return id;
  });
export const lookup = async (db: Queryable, sql: string, params: unknown[] = []): Promise<string> =>
  (await db.query(sql, params)).rows[0].id;
export const token = () => randomBytes(32);
export const succeeded = (results: PromiseSettledResult<unknown>[]) => results.filter((r) => r.status === 'fulfilled').length;
