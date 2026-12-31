import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Client } from 'pg';
import { hashPassword, temporaryPassword } from '../core/password.ts';
import { initialsOf } from '../modules/auth/me.ts';
import { DEMO_PASSWORD, seedDemo } from './demo.ts';
import { migrate, migrationCounts, readMigrations } from './migrate.ts';
import { seedReference } from './seed.ts';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run npm run db:setup, or copy .env.example to .env`);
  return value;
}
async function withClient<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try { return await run(client); } finally { await client.end(); }
}

async function check() {
  const known = (await readMigrations()).map((m) => m.name);
  await withClient(required('DATABASE_URL'), async (client) => {
    const { rows: [info] } = await client.query(`SELECT current_user AS role,
      current_setting('server_version') AS version, current_setting('server_version_num')::int / 10000 AS major,
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') AS gist,
      to_regclass('schema_migrations') IS NOT NULL AS migrated`);
    const results: [string, boolean][] = [
      [`Connected as ${info.role}`, true],
      [`PostgreSQL ${info.version} (needs 17)`, info.major === 17],
      ['btree_gist extension', info.gist],
      ['Migrations have run', info.migrated],
    ];
    if (info.migrated) {
      const counts = await migrationCounts(client, known);
      const { rows: [rights] } = await client.query(`SELECT
        has_table_privilege('ledger_entries', 'UPDATE') OR has_table_privilege('ledger_entries', 'DELETE') AS ledger,
        has_column_privilege('wallets', 'balance_paise', 'UPDATE') AS balance,
        has_schema_privilege('public', 'CREATE') AS ddl,
        (SELECT count(*)::int FROM permissions) AS permissions`);
      results.push(
        [`${counts.applied} migrations applied, ${counts.pending} pending`, counts.pending === 0],
        ['App cannot edit the ledger', !rights.ledger],
        ['App cannot edit wallet balances', !rights.balance],
        ['App cannot change the schema', !rights.ddl],
        [`Reference data loaded (${rights.permissions} permissions)`, rights.permissions > 0],
      );
    }
    for (const [label, ok] of results) console.log(`${ok ? 'OK  ' : 'FAIL'}  ${label}`);
    if (results.some(([, ok]) => !ok)) process.exitCode = 1;
  });
}

const commands: Record<string, () => Promise<void>> = {
  migrate: () => withClient(required('MIGRATION_DATABASE_URL'), async (client) => {
    const done = await migrate(client);
    console.log(done.length ? `Applied:\n  ${done.join('\n  ')}` : 'Already up to date');
  }),
  seed: () => withClient(required('MIGRATION_DATABASE_URL'), async (client) => {
    await seedReference(client);
    console.log('Reference data loaded');
  }),
  check,
  demo: async () => {
    if (process.env.DEMO_MODE !== 'true' || process.env.NODE_ENV === 'production') {
      throw new Error('Demo accounts need DEMO_MODE=true and cannot be created in production');
    }
    await withClient(required('MIGRATION_DATABASE_URL'), seedDemo);
    console.log(`Demo accounts ready. Password for all of them: ${DEMO_PASSWORD}`);
  },
  /** Creates a real Super Admin with a one-time password. */
  admin: async () => {
    const [email, ...names] = process.argv.slice(3);
    const name = names.join(' ');
    if (!email?.includes('@') || !name) throw new Error('Usage: npm run admin:create -- <email> <full name>');
    const password = temporaryPassword();
    const hash = await hashPassword(password);
    await withClient(required('MIGRATION_DATABASE_URL'), (client) => client.query(
      `INSERT INTO users (role_key, email, password_hash, full_name, initials, must_change_password)
       VALUES ('super_admin', $1, $2, $3, $4, true)`, [email.toLowerCase(), hash, name, initialsOf(name)]));
    console.log(`Created ${email}. One-time password: ${password}`);
  },
  types: async () => {
    const out = join(import.meta.dirname, 'types.ts');
    const { status } = spawnSync('kysely-codegen', ['--dialect', 'postgres', '--out-file', out], {
      stdio: 'inherit', env: { ...process.env, DATABASE_URL: required('MIGRATION_DATABASE_URL') },
    });
    if (status !== 0) throw new Error('Type generation failed');
  },
};

const command = commands[process.argv[2] ?? ''];
if (!command) {
  console.error(`Usage: cli.ts ${Object.keys(commands).join(' | ')}`);
  process.exitCode = 1;
} else {
  await command().catch((err: Error) => { console.error(err.message || err); process.exitCode = 1; });
}
