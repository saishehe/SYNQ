import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './types.ts';

export type Database = Kysely<DB>;

export function createPool(connectionString: string, onError: (err: Error) => void = () => {}): Pool {
  const pool = new Pool({
    connectionString, max: 15, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000,
    statement_timeout: 15_000, idle_in_transaction_session_timeout: 15_000, application_name: 'atmos-api',
  });
  // A dropped connection must not stop the process, whether it was idle or in the middle of a transaction.
  // The pool reports only idle ones, and an error nobody listens for ends Node. The query itself still fails as usual.
  pool.on('error', onError);
  pool.on('connect', (client) => client.on('error', onError));
  return pool;
}

export const createDatabase = (pool: Pool): Database => new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
