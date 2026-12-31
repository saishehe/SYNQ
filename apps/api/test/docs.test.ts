import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { apiDocument, databaseDocument, permissionDocument } from '../src/docs.ts';

const saved = (name: string) => readFile(join(import.meta.dirname, '../../../docs', name), 'utf8');
describe('reference documents match the code (run `npm run docs`)', () => {
  it('API', async () => expect(await saved('API.md') === apiDocument()).toBe(true));
  it('permissions', async () => expect(await saved('PERMISSIONS.md') === permissionDocument()).toBe(true));
  it('database', async () => {
    const client = new Client({ connectionString: process.env.TEST_MIGRATION_DATABASE_URL });
    await client.connect();
    try { expect(await saved('DATABASE.md') === await databaseDocument(client)).toBe(true); } finally { await client.end(); }
  });
});
