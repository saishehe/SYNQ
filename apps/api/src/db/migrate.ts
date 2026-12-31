import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClientBase, Pool } from 'pg';

export const migrationsDir = join(import.meta.dirname, '../../../../db/migrations');
const LOCK_ID = 727_001;

interface Migration { name: string; sql: string; checksum: string }

export async function readMigrations(dir = migrationsDir): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((n) => /^\d{4}_\w+\.sql$/.test(n)).sort();
  return Promise.all(names.map(async (name) => {
    const sql = await readFile(join(dir, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

/** Runs new files in order, each in its own transaction. Refuses to run if an applied file was edited. */
export async function migrate(client: ClientBase, dir = migrationsDir): Promise<string[]> {
  const files = await readMigrations(dir);
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));
    for (const [name, checksum] of applied) {
      const file = files.find((f) => f.name === name);
      if (!file) throw new Error(`Applied migration ${name} is missing from ${dir}`);
      if (file.checksum !== checksum) throw new Error(`Migration ${name} was edited after it ran. Add a new migration instead`);
    }
    const done: string[] = [];
    for (const file of files) {
      if (applied.has(file.name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(file.sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file.name, file.checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file.name} failed: ${(err as Error).message}`, { cause: err });
      }
      done.push(file.name);
    }
    return done;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
  }
}

export async function migrationCounts(db: Pool | ClientBase, known: readonly string[]) {
  const { rows } = await db.query<{ name: string }>('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));
  return { applied: applied.size, pending: known.filter((n) => !applied.has(n)).length };
}
