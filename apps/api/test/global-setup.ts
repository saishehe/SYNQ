import { Client } from 'pg';
import { seedDemo } from '../src/db/demo.ts';
import { migrate } from '../src/db/migrate.ts';
import { seedReference } from '../src/db/seed.ts';

/** Rebuilds the test database from the real migrations before every run. */
export default async function setup() {
  const url = process.env.TEST_MIGRATION_DATABASE_URL;
  if (!url || !process.env.TEST_DATABASE_URL) throw new Error('Set the TEST_ database URLs in .env');
  for (const value of [url, process.env.TEST_DATABASE_URL]) {
    if (!new URL(value).pathname.endsWith('_test')) throw new Error('Refusing to erase a database whose name does not end in _test');
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await migrate(client);
    await seedReference(client);
    await seedDemo(client);
  } finally { await client.end(); }
}
