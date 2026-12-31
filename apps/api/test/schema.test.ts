import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { departmentPermissions, permissions, rolePermissions } from '@atmos/contracts';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, migrationsDir, readMigrations } from '../src/db/migrate.ts';
import { appPool, createUser, createWallet, insert, lookup, succeeded, token, transfer, tx } from './helpers.ts';

// Everything here runs as the limited app role, against real PostgreSQL.
const db = appPool();
let admin: string, student: string, guest: string;
beforeAll(async () => {
  [admin, student, guest] = await Promise.all([createUser(db, 'super_admin'), createUser(db, 'student'), createUser(db, 'guest')]);
});
afterAll(() => db.end());
const department = (key: string) => lookup(db, 'SELECT id FROM departments WHERE key = $1', [key]);
const account = (kind: string) => lookup(db, 'SELECT id FROM ledger_accounts WHERE kind = $1', [kind]);

describe('migrations', () => {
  it('do nothing the second time and refuse an edited file', async () => {
    const client = new Client({ connectionString: process.env.TEST_MIGRATION_DATABASE_URL! });
    await client.connect();
    const dir = await mkdtemp(join(tmpdir(), 'atmos-'));
    try {
      expect(await migrate(client)).toEqual([]);
      await cp(migrationsDir, dir, { recursive: true });
      await writeFile(join(dir, (await readMigrations())[0]!.name), '-- edited');
      await expect(migrate(client, dir)).rejects.toThrow(/was edited after it ran/);
    } finally { await client.end(); await rm(dir, { recursive: true }); }
  });
});

describe('permissions', () => {
  const member = async (key: string, user = student) => {
    const department_id = await department(key);
    return { department_id, membership_id: await insert(db, 'department_memberships', { department_id, user_id: user, granted_by: admin }) };
  };
  it('match the shared contract', async () => {
    const { rows } = await db.query('SELECT (SELECT count(*)::int FROM permissions) p, (SELECT count(*)::int FROM role_permissions) r');
    expect(rows[0]).toEqual({ p: Object.keys(permissions).length, r: Object.values(rolePermissions).flat().length });
  });
  it('give a new member nothing until granted', async () => {
    const { membership_id } = await member('dora');
    const { rowCount } = await db.query('SELECT 1 FROM membership_permissions WHERE membership_id = $1', [membership_id]);
    expect(rowCount).toBe(0);
  });
  it('can never give Controlz wallet access', async () => {
    const controlz = await member('controlz');
    await insert(db, 'membership_permissions', { ...controlz, permission_key: 'rooms.manage' });
    await expect(insert(db, 'membership_permissions', { ...controlz, permission_key: 'refills.cash' })).rejects.toThrow(/foreign key/);
    expect(departmentPermissions.controlz).not.toContain('wallet.lookup');
  });
  it('allow only Super Admin to grant, and only to students', async () => {
    const department_id = await department('dosm');
    await expect(insert(db, 'department_memberships', { department_id, user_id: student, granted_by: student })).rejects.toThrow(/super_admin/);
    await expect(insert(db, 'department_memberships', { department_id, user_id: guest, granted_by: admin })).rejects.toThrow(/student/);
  });
  it('cannot be widened by the running app', async () => {
    await expect(db.query(`INSERT INTO role_permissions VALUES ('student', 'users.manage')`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`UPDATE users SET role_key = 'super_admin' WHERE id = $1`, [student])).rejects.toThrow(/cannot change/);
  });
});

describe('bookings', () => {
  const space = (kind: string) => insert(db, 'spaces', { kind, name: randomUUID() });
  const book = (space_id: string, from: number, to: number, decided_by = admin) => insert(db, 'reservations', {
    space_id, requested_by: student, purpose: 'Test', headcount: 10, status: 'confirmed', decided_by,
    during: `[2027-01-01 ${from}:00+05:30,2027-01-01 ${to}:00+05:30)`,
  });
  it('allow exactly one of ten simultaneous overlapping requests', async () => {
    const room = await space('room');
    expect(succeeded(await Promise.allSettled(Array.from({ length: 10 }, () => book(room, 10, 12))))).toBe(1);
    await book(room, 12, 13); // back to back is fine
  });
  it('let only Super Admin allocate an auditorium', async () => {
    const hall = await space('auditorium');
    await expect(book(hall, 10, 12, student)).rejects.toThrow(/Super Admin/);
    await book(hall, 10, 12);
  });
});

describe('resources', () => {
  it('never exceed inventory under simultaneous requests, and free up over time', async () => {
    const resource_id = await insert(db, 'resources', { name: randomUUID(), category: 'audio', total_quantity: 5 });
    const department_id = await department('dope');
    const allocate = (quantity: number, from: number, to: number) => insert(db, 'resource_allocations', {
      resource_id, department_id, quantity, allocated_by: admin,
      during: `[2027-01-01 ${from}:00+05:30,2027-01-01 ${to}:00+05:30)` });
    expect(succeeded(await Promise.allSettled(Array.from({ length: 10 }, () => allocate(2, 10, 12))))).toBe(2);
    await allocate(5, 12, 14);
    await expect(allocate(1, 11, 13)).rejects.toThrow(/Only 0 available/);
  });
});

describe('wallet ledger', () => {
  it('spends a balance once under 50 simultaneous payments', async () => {
    const owner = await createUser(db, 'student');
    const wallet = await createWallet(db, owner);
    const [cash, revenue] = [await account('cash_on_hand'), await account('ticket_revenue')];
    await transfer(db, admin, 'refill_cash', cash, wallet.account, 1_000);
    const results = await Promise.allSettled(Array.from({ length: 50 }, () =>
      transfer(db, owner, 'purchase', wallet.account, revenue, 100)));
    expect(succeeded(results)).toBe(10);
    const { rows } = await db.query(`SELECT balance_paise::int AS balance,
      (SELECT sum(amount_paise)::int FROM ledger_entries WHERE account_id = $2) AS ledger FROM wallets WHERE id = $1`, [wallet.id, wallet.account]);
    expect(rows[0]).toEqual({ balance: 0, ledger: 0 });
  });
  it('rejects a transaction that does not balance', async () => {
    const wallet = await createWallet(db, await createUser(db, 'student'));
    await expect(tx(db, async (c) => {
      const transaction_id = await insert(c, 'ledger_transactions', { kind: 'refill_cash', actor_id: admin });
      await insert(c, 'ledger_entries', { transaction_id, account_id: wallet.account, amount_paise: 500 });
    })).rejects.toThrow(/does not balance/);
    await expect(insert(db, 'ledger_transactions', { kind: 'correction', actor_id: admin })).rejects.toThrow(/does not balance/);
  });
  it('cannot be edited by the app, or by the database owner', async () => {
    for (const sql of ['UPDATE ledger_entries SET amount_paise = 1', 'DELETE FROM ledger_entries', 'UPDATE wallets SET balance_paise = 1',
      'DELETE FROM audit_logs']) await expect(db.query(sql)).rejects.toThrow(/permission denied/);
    await insert(db, 'audit_logs', { action: 'test', entity_type: 'test' });
    const owner = new Client({ connectionString: process.env.TEST_MIGRATION_DATABASE_URL! });
    await owner.connect();
    try { await expect(owner.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/); } finally { await owner.end(); }
  });
  it('refuses SWD refills for guests and while offline', async () => {
    const refill = async (user: string, offline: boolean) => insert(db, 'refills', {
      id: randomUUID(), wallet_id: (await createWallet(db, user)).id, submitted_account: 'X', amount_paise: 100, method: 'swd',
      operator_id: admin, captured_offline: offline, captured_at: new Date() });
    await expect(refill(await createUser(db, 'guest'), false)).rejects.toThrow(/student wallets only/);
    await expect(refill(await createUser(db, 'student'), true)).rejects.toThrow(/swd_never_offline/);
    await refill(await createUser(db, 'student'), false);
  });
});

describe('vendors', () => {
  it('cannot quote another vendor\'s item, and no order exists unpaid', async () => {
    const vendor = () => insert(db, 'vendors', { name: 'Stall', stall_code: randomUUID(), onboarded_by: admin });
    const [a, b] = [await vendor(), await vendor()];
    const item = await insert(db, 'menu_items', { vendor_id: b, name: 'Tea', price_paise: 2_000 });
    const intent = await insert(db, 'payment_intents', { vendor_id: a, origin: 'order_qr', token_hash: token(), total_paise: 2_000,
      expires_at: new Date(Date.now() + 60_000) });
    await expect(db.query(`INSERT INTO payment_intent_items VALUES ($1, $2, $3, 'Tea', 2000, 1)`, [intent, a, item])).rejects.toThrow(/foreign key/);
    await expect(insert(db, 'orders', { code: 'A1', vendor_id: a, attendee_id: student, intent_id: intent, total_paise: 2_000 }))
      .rejects.toThrow(/ledger_transaction_id/);
  });
});

describe('tickets and passes', () => {
  it('include pro-shows with Gold but not Silver', async () => {
    const { rows } = await db.query(`SELECT t.key FROM ticket_types t JOIN ticket_entitlements e ON e.ticket_type_id = t.id WHERE scope = 'proshows'`);
    expect(rows).toEqual([{ key: 'gold' }]);
  });
  it('allow re-entry only when it is configured explicitly', async () => {
    await expect(insert(db, 'entry_policies', { name: randomUUID(), max_entries: 3 })).rejects.toThrow(/reentry_is_explicit/);
    await insert(db, 'entry_policies', { name: randomUUID(), max_entries: 3, reentry_allowed: true });
  });
  it('allow one active pass per person per day, and a new one the next day', async () => {
    const entry_policy_id = await lookup(db, `SELECT id FROM entry_policies WHERE name = 'Single entry'`);
    const day = (n: number) => insert(db, 'fest_days', { label: randomUUID(), starts_at: `2027-02-0${n}T06:00+05:30`, ends_at: `2027-02-0${n + 1}T06:00+05:30` });
    const issue = (fest_day_id: string) => insert(db, 'passes', { fest_day_id, owner_id: student, category: 'student', entry_policy_id,
      valid_from: '2027-02-01T06:00+05:30', valid_until: '2027-02-02T06:00+05:30' });
    const [one, two] = [await day(1), await day(2)];
    await issue(one);
    await expect(issue(one)).rejects.toThrow(/one_pass_per_source_day/);
    await issue(two);
  });
  it('never exceed the student claim quota', async () => {
    const event_id = await insert(db, 'events', { kind: 'proshow', department_id: await department('dope'), created_by: admin, title: 'Show' });
    await db.query('INSERT INTO proshow_allocations (event_id, venue_limit, gold_quota, student_quota) VALUES ($1, 10, 7, 3)', [event_id]);
    const claim = () => tx(db, async (c) => {
      await c.query('UPDATE proshow_allocations SET student_claimed = student_claimed + 1 WHERE event_id = $1', [event_id]);
      await insert(c, 'proshow_claims', { event_id, user_id: await createUser(c, 'student') });
    });
    expect(succeeded(await Promise.allSettled(Array.from({ length: 10 }, claim)))).toBe(3);
  });
});

describe('workflow and ownership', () => {
  it('always has an owner: Super Admin unless the area was given to a department', async () => {
    const { rows } = await db.query(`SELECT a.key, accountable_role, d.key AS department FROM operational_areas a LEFT JOIN departments d ON d.id = a.delegated_department_id
      WHERE a.key IN ('accommodation', 'registration') ORDER BY 1`);
    expect(rows).toEqual([{ key: 'accommodation', accountable_role: 'super_admin', department: 'dosh' }, { key: 'registration', accountable_role: 'super_admin', department: null }]);
  });
  it('cannot complete an approval without a person', async () => {
    const template_id = await insert(db, 'workflow_templates', { key: randomUUID(), version: 1, name: 'T' });
    const instance_id = await insert(db, 'workflow_instances', { template_id, title: 'T', started_by: student });
    const area_id = await lookup(db, `SELECT id FROM operational_areas WHERE key = 'cultural'`);
    const task = await insert(db, 'workflow_tasks', { instance_id, step_key: 'review', name: 'Review', kind: 'approval', area_id, status: 'ready' });
    await expect(db.query(`UPDATE workflow_tasks SET status = 'completed' WHERE id = $1`, [task])).rejects.toThrow(/a_person_decides/);
  });
});
