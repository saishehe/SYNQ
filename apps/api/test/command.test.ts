import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Period, SearchHit, Snapshot } from '@atmos/contracts';
import { pino } from 'pino';
import request from 'supertest';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import type { Principal } from '../src/core/principal.ts';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { watchConditions } from '../src/modules/command/alerts.ts';
import { searchRecords } from '../src/modules/command/search.ts';
import { readSnapshot } from '../src/modules/command/snapshot.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { startOutbox } from '../src/realtime/outbox.ts';
import { appPool } from './helpers.ts';

const log = pino({ level: 'silent' });
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars', RATE_LIMIT_PER_MINUTE: '100000' });
const pool = appPool();
const db = createDatabase(pool);
const http = createServer();
const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db, log });
const app = createApp({ config, log, pool, migrations: [], access: gateway.access });
http.on('request', (req, res) => { if (!req.url?.startsWith('/socket.io/')) app(req, res); });

const client = (token: string) => {
  const send = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string) => request(http)[m](`/api/v1${p}`).set('Authorization', `Bearer ${token}`);
  return { token, get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
};
type Api = ReturnType<typeof client> & { id: string; email: string };
const NAMES = ['admin', 'student', 'guest', 'guard', 'vendor', 'controlz', 'dosh', 'dosm', 'dora', 'dope', 'club'] as const;
const u = {} as Record<typeof NAMES[number], Api>;
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
const num = async (sql: string, params: unknown[] = []) => Number(Object.values(await one(sql, params))[0]);
const NAME = 'Zebulon Quixote';
const tag = randomUUID().slice(0, 6);
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

async function person(kind: 'student' | 'guest', paise = 0): Promise<Api> {
  const email = `${randomUUID()}@${kind === 'student' ? 'students.atmos.example' : 'visitor.example'}`;
  const { body } = await request(http).post(`/api/v1/auth/register/${kind}`).send({ email, password: 'a-long-password', fullName: NAME, phone: '9000012345',
    ...(kind === 'student' && { studentId: `C${randomUUID().replaceAll('-', '').slice(0, 10)}` }) }).expect(201);
  const who = { ...client(body.accessToken), id: body.me.id, email };
  if (paise) await refill(email, paise).expect(200);
  return who;
}
const refill = (account: string, amountPaise: number, extra = {}) => u.dosm.post('/refills').send({ id: randomUUID(), account, amountPaise, method: 'cash', capturedAt: new Date().toISOString(),
  capturedOffline: false, receiptCode: `R-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`, ...extra });
const snap = async (demo: 'include' | 'exclude' = 'include', period: Period = 'today') => {
  const s = (await u.admin.get(`/command-centre/snapshot?period=${period}&demo=${demo}`).expect(200)).body as Snapshot;
  return s as Required<Snapshot>;
};
/** How much each figure moved while something was done. */
async function moved<T extends Record<string, number>>(read: (s: Required<Snapshot>) => T, act: () => Promise<unknown>, demo: 'include' | 'exclude' = 'include') {
  const before = read(await snap(demo));
  await act();
  const after = read(await snap(demo));
  return Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k]!]));
}
const total = (points: { value: number }[]) => points.reduce((n, p) => n + p.value, 0);

let chai: string;
let stopOutbox: () => Promise<void>;
beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, done));
  stopOutbox = await startOutbox({ connectionString: process.env.TEST_DATABASE_URL!, pool, io: gateway, log });
  for (const name of NAMES) {
    const email = `${name}@${['admin', 'guest', 'guard', 'vendor'].includes(name) ? 'atmos.example' : 'students.atmos.example'}`;
    const { body } = await request(http).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD }).expect(200);
    u[name] = { ...client(body.accessToken), id: body.me.id, email };
  }
  await u.dosm.post('/shifts').send({ openingFloatPaise: 0 });
  chai = (await u.vendor.post('/vendor/menu').send({ name: `Chai ${tag}`, pricePaise: 2_000, stock: 5, lowStockThreshold: 1 }).expect(201)).body.id;
});
afterAll(async () => {
  // Other files expect an empty till, no waiting refills and no items for sale that they did not add.
  await u.vendor.patch(`/vendor/menu/${chai}`).send({ available: false });
  const { shift } = (await u.dosm.get('/shifts/current')).body;
  if (shift) await u.dosm.post(`/shifts/${shift.id}/close`).send({ countedPaise: shift.openingFloatPaise + shift.takenPaise }).expect(200);
  await stopOutbox();
  await gateway.close();
  await pool.end();
});

const pay = async (who: Api, quantity = 1) => {
  const q = (await u.vendor.post('/vendor/quotes').send({ items: [{ itemId: chai, quantity }] }).expect(201)).body;
  return { ...q, ...(await who.post(`/pay/quotes/${q.token}/confirm`).send({ key: randomUUID(), amountPaise: q.totalPaise }).expect(201)).body } as { orderId: string; code: string; totalPaise: number };
};

describe('figures follow real activity exactly', () => {
  it('registrations', async () => {
    const change = await moved((s) => ({ students: s.people.students, guests: s.people.guests, newStudents: s.people.newStudents, newGuests: s.people.newGuests, chart: total(s.people.registrations), demo: s.people.demo }),
      async () => { await person('student'); await person('guest'); await person('guest'); });
    expect(change).toEqual({ students: 1, guests: 2, newStudents: 1, newGuests: 2, chart: 3, demo: 0 });
  });

  it('wallet refills, spending, refunds and stall sales', async () => {
    const read = (s: Required<Snapshot>) => ({ held: s.wallet.circulationPaise, cash: s.wallet.cashPaise, spent: s.wallet.spentPaise, refunded: s.wallet.refundedPaise, moves: s.wallet.transactions,
      refillChart: total(s.wallet.refills), spendChart: total(s.wallet.spending), waiting: s.wallet.refundsWaiting,
      orders: s.sales.orders, revenue: s.sales.revenuePaise, back: s.sales.refundedPaise, salesChart: total(s.sales.byTime), prepare: s.stalls.stalls.find((v) => v.code === 'DEMO-CHAI')!.toPrepare });
    let asha: Api; let order: Awaited<ReturnType<typeof pay>>;
    expect(await moved(read, async () => { asha = await person('student', 10_000); await pay(asha); order = await pay(asha); }))
      .toEqual({ held: 6_000, cash: 10_000, spent: 4_000, refunded: 0, moves: 3, refillChart: 10_000, spendChart: 4_000, waiting: 0, orders: 2, revenue: 4_000, back: 0, salesChart: 4_000, prepare: 2 });
    expect(await moved(read, () => u.vendor.post(`/vendor/orders/${order.orderId}/refund`).send({ reason: 'Spilled' }).expect(204))).toMatchObject({ waiting: 1, held: 0, revenue: 0, prepare: -1 });
    const { id } = await one('SELECT id FROM refund_requests WHERE order_id = $1', [order!.orderId]);
    expect(await moved(read, () => u.admin.post(`/refunds/${id}/decision`).send({ decision: 'approve' }).expect(204)))
      .toEqual({ held: 2_000, cash: 0, spent: 0, refunded: 2_000, moves: 1, refillChart: 0, spendChart: 0, waiting: -1, orders: -1, revenue: -2_000, back: 2_000, salesChart: -2_000, prepare: 0 });
  });

  it('gate entries, refusals and conflicts', async () => {
    const gate = (await u.dosh.post('/gates').send({ name: `Gate ${tag}`, categories: ['student'] }).expect(201)).body.id as string;
    const group = (await u.dosh.post(`/gates/${gate}/scanner-groups`).send({ name: 'A' }).expect(201)).body.id as string;
    const [asha, bela] = [await person('student'), await person('student')];
    // Far ahead: it overlaps no other test's day, and ticket sales close before the first fest day.
    const day = (await one(`INSERT INTO fest_days (label, starts_at, ends_at) VALUES ($1, '2090-01-01', '2090-01-02') RETURNING id`, [`Later ${tag}`])).id;
    const pass = async (owner: string) => (await one(`INSERT INTO passes (fest_day_id, owner_id, category, entry_policy_id, valid_from, valid_until)
      VALUES ($1, $2, 'student', (SELECT id FROM entry_policies LIMIT 1), now(), now() + interval '1 day') RETURNING id`, [day, owner])).id as string;
    const device = (await one(`INSERT INTO scanner_devices (name, credential_hash, registered_by, lease_expires_at) VALUES ('T', $1, $2, now() + interval '1 hour') RETURNING id`, [Buffer.from(randomUUID()), u.guard.id])).id;
    const scan = async (passId: string | null, accepted: boolean) => (await one(`INSERT INTO scan_records (scan_id, pass_id, device_id, guard_id, scanner_group_id, accepted, reason, captured_offline, scanned_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, false, now()) RETURNING scan_id`, [randomUUID(), passId, device, u.guard.id, group, accepted, accepted ? null : 'wrong_day'])).scan_id;
    const [a, b] = [await pass(asha.id), await pass(bela.id)];
    const read = (s: Required<Snapshot>) => ({ entries: s.gates.entries, people: s.gates.people, refused: s.gates.refused, review: s.gates.toReview, chart: total(s.gates.footfall),
      here: s.gates.gates.find((g) => g.id === gate)!.entries, hour: s.gates.gates.find((g) => g.id === gate)!.lastHour, students: s.gates.byCategory.find((c) => c.category === 'student')?.count ?? 0 });
    expect(await moved(read, async () => {
      const first = await scan(a, true); const second = await scan(a, true); await scan(b, true); await scan(null, false);
      await pool.query('INSERT INTO scan_conflicts (pass_id, first_scan_id, second_scan_id) VALUES ($1, $2, $3)', [a, first, second]);
    })).toEqual({ entries: 3, people: 2, refused: 1, review: 1, chart: 3, here: 3, hour: 3, students: 3 });
    expect((await snap()).gates.gates.find((g) => g.id === gate)).toMatchObject({ perMinute: 0.8, limit: null, crowd: null });
    // Congestion: four scans in five minutes is below one a minute, five is not.
    await u.dosh.patch(`/gates/${gate}`).send({ congestionPerMinute: 1 }).expect(204);
    const alerts = async () => (await snap()).alerts.filter((x) => x.entityId === gate);
    await watchConditions(db);
    expect(await alerts()).toEqual([]);
    await scan(b, true);
    await watchConditions(db); await watchConditions(db);
    expect(await alerts()).toMatchObject([{ kind: 'gate_congestion', severity: 'critical', message: `Gate ${tag}: scans have reached the limit of 1 a minute` }]);
    await u.dosh.post('/crowd-reports').send({ gateId: gate, level: 'high' }).expect(201);
    await watchConditions(db);
    expect(await alerts()).toHaveLength(2);
    await u.dosh.patch(`/gates/${gate}`).send({ congestionPerMinute: null }).expect(204);
    await u.dosh.post('/crowd-reports').send({ gateId: gate, level: 'low' }).expect(201);
    await watchConditions(db);
    expect(await alerts()).toEqual([]);
    await pool.query(`UPDATE scan_conflicts SET status = 'resolved', resolved_by = $1, resolution = 'Test', resolved_at = now() WHERE pass_id = $2`, [u.admin.id, a]);
  });

  it('rooms in use, requests and clashes', async () => {
    const room = (await u.admin.post('/spaces').send({ name: `Room ${tag}`, kind: 'room', capacity: 20 }).expect(201)).body.id as string;
    const read = (s: Required<Snapshot>) => ({ total: s.rooms.total, inUse: s.rooms.inUse, requested: s.rooms.requested, clashes: s.rooms.clashes, chart: total(s.rooms.bookings) });
    const ask = (from: number, to: number) => u.controlz.post('/reservations').send({ spaceId: room, purpose: 'Rehearsal', headcount: 5, teamKind: 'self', from: at(from), to: at(to) }).expect(201);
    expect(await moved(read, () => u.controlz.post('/reservations/assign').send({ spaceId: room, purpose: 'Now', headcount: 5, teamKind: 'self', from: at(-0.5), to: at(1) }).expect(201)))
      .toEqual({ total: 0, inUse: 1, requested: 0, clashes: 0, chart: 1 });
    expect((await snap()).rooms.rooms.find((r) => r.id === room)).toMatchObject({ usedBy: 'Personal booking' });
    expect(await moved(read, async () => { await ask(3, 5); await ask(4, 6); })).toEqual({ total: 0, inUse: 0, requested: 2, clashes: 1, chart: 2 });
    await watchConditions(db);
    const mine = async () => (await snap()).alerts.filter((a) => a.entityId === room);
    expect(await mine()).toMatchObject([{ kind: 'room_conflict' }]);
    const { rows } = await pool.query(`SELECT id FROM reservations WHERE space_id = $1 AND status = 'requested'`, [room]);
    for (const r of rows) await u.admin.post(`/reservations/${r.id}/decision`).send({ decision: 'reject', note: 'Test' }).expect(204);
    await watchConditions(db);
    expect(await mine()).toEqual([]);
  });

  it('equipment, help tickets, accommodation and emergencies', async () => {
    const item = (await u.controlz.post('/resources').send({ name: `Mic ${tag}`, category: 'Sound', totalQuantity: 4, lowStockThreshold: 3 }).expect(201)).body.id as string;
    const kit = (s: Required<Snapshot>) => ({ available: s.equipment.available, out: s.equipment.out, low: s.equipment.low.length });
    const department = (await one(`SELECT id FROM departments WHERE key = 'controlz'`)).id;
    expect(await moved(kit, () => pool.query(`INSERT INTO resource_allocations (resource_id, department_id, quantity, during, allocated_by) VALUES ($1, $2, 2, tstzrange(now() - interval '1 hour', now() + interval '1 hour'), $3)`,
      [item, department, u.controlz.id]))).toEqual({ available: -2, out: 2, low: 1 });
    await watchConditions(db);
    expect((await snap()).alerts).toContainEqual(expect.objectContaining({ kind: 'resource_shortage', message: `Mic ${tag}: 2 of 4 available` }));

    const helpDesk = (s: Required<Snapshot>) => ({ open: s.help.unresolved, opened: s.help.opened, resolved: s.help.resolved, unassigned: s.help.unassigned });
    let ticket = '';
    const asha = await person('student');
    expect(await moved(helpDesk, async () => { ticket = (await asha.post('/helpdesk/tickets').send({ category: 'general', subject: `${NAME} lost`, description: 'Please help', priority: 'normal' }).expect(201)).body.id; }))
      .toEqual({ open: 1, opened: 1, resolved: 0, unassigned: 1 });
    expect(await moved(helpDesk, () => u.admin.patch(`/helpdesk/tickets/${ticket}`).send({ status: 'resolved', resolution: 'Found' }).expect(204))).toEqual({ open: -1, opened: 0, resolved: 1, unassigned: -1 });

    const beds = (s: Required<Snapshot>) => ({ places: s.stay.places, occupied: s.stay.occupied, arriving: s.stay.arriving });
    const [g1, g2] = [await person('guest'), await person('guest')];
    expect(await moved(beds, async () => {
      const unitId = (await u.admin.post('/accommodation/units').send({ buildingName: `Block ${tag}`, roomLabel: '1', capacity: 3 }).expect(201)).body.id;
      await u.admin.post('/accommodation/allocations').send({ unitId, guestId: g1.id, from: at(-1), to: at(5) }).expect(201);
      await u.admin.post('/accommodation/allocations').send({ unitId, guestId: g2.id, from: at(24), to: at(48) }).expect(201);
    })).toEqual({ places: 3, occupied: 1, arriving: 1 });

    await u.admin.post('/emergency').send({ kind: 'general', title: `Drill ${tag}`, body: 'Only a test' }).expect(201);
    const [notice] = (await snap()).emergency.notices;
    expect(notice).toMatchObject({ title: `Drill ${tag}`, kind: 'general' });
    await u.admin.post(`/bulletins/${notice!.id}/withdraw`).expect(204);
    expect((await snap()).emergency.notices.some((n) => n.id === notice!.id)).toBe(false);
  });

  it('tickets, pro-show places, events and approvals match the records themselves', async () => {
    const s = await snap('include', 'all');
    for (const t of s.tickets.types) {
      const live = await one(`SELECT quantity, sold FROM ticket_types WHERE key = $1`, [t.key]);
      expect(t.sold + t.reserved).toBe(live.sold);
      expect(t.remaining).toBe(live.quantity === null ? null : live.quantity - live.sold);
    }
    // Ticket income here and in the ledger are two independent records.
    expect(s.tickets.types.reduce((n, t) => n + t.revenuePaise, 0)).toBe(await num(`SELECT coalesce(sum(amount_paise), 0) FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.kind = 'ticket_revenue'`));
    for (const show of s.proshows.shows) expect(show.claimed).toBe(await num(`SELECT count(*) FROM proshow_claims WHERE event_id = $1 AND status = 'active'`, [show.id]));
    expect(s.events.byStatus.reduce((n, e) => n + e.count, 0)).toBe(await num('SELECT count(*) FROM events'));
    const tasks = `workflow_tasks t JOIN workflow_instances i ON i.id = t.instance_id WHERE i.status = 'running' AND t.status IN ('ready','in_progress') AND t.owner <> 'requester'`;
    expect(s.work.approvals).toBe(await num(`SELECT count(*) FROM ${tasks} AND t.kind = 'approval'`));
    expect(s.work.overdue).toBe(await num(`SELECT count(*) FROM ${tasks} AND t.due_at < now()`));
    // Published now and still to come, and nothing that is not published.
    const event = (title: string, from: number, to: number, status: string) => one(`INSERT INTO events (kind, club_id, created_by, title, starts_at, ends_at, status, approved_by, published_at)
      VALUES ('general', (SELECT id FROM clubs LIMIT 1), $1, $2, $3, $4, $5, $6, now()) RETURNING id`, [u.club.id, title, at(from), at(to), status, u.admin.id]);
    await event(`Now ${tag}`, -1, 1, 'published'); await event(`Soon ${tag}`, 1, 2, 'published'); await event(`Hidden ${tag}`, 1, 2, 'approved');
    const { active, upcoming, attendance } = (await snap()).events;
    const mine = (list: { title: string }[]) => list.map((e) => e.title).filter((t) => t.endsWith(tag));
    expect([mine(active), mine(upcoming)]).toEqual([[`Now ${tag}`], [`Soon ${tag}`]]);
    expect(attendance.find((e) => e.title === `Now ${tag}`)).toMatchObject({ saved: 0, admitted: null }); // nobody is scanned there, so no number is given
  });

  it('charts add up to their totals in every period, and nothing comes from outside it', async () => {
    const old = await person('student');
    await pool.query(`UPDATE users SET created_at = now() - interval '3 days' WHERE id = $1`, [old.id]);
    const by = Object.fromEntries(await Promise.all((['today', '24h', '7d', 'all'] as const).map(async (p) => [p, await snap('include', p)] as const)));
    for (const s of Object.values(by)) {
      expect(total(s!.people.registrations)).toBe(s!.people.newStudents + s!.people.newGuests);
      expect(total(s!.sales.byTime)).toBe(s!.sales.revenuePaise);
      expect(total(s!.wallet.refills)).toBe(s!.wallet.cashPaise + s!.wallet.swdPaise);
      expect(total(s!.wallet.spending)).toBe(s!.wallet.spentPaise);
      expect(total(s!.gates.footfall)).toBe(s!.gates.entries);
      expect(new Set(s!.sales.byTime.map((p) => p.at)).size).toBe(s!.sales.byTime.length);
    }
    expect(by['24h']!.sales.byTime).toHaveLength(24);
    expect(by['7d']!.sales.byTime).toHaveLength(7);
    expect(by['7d']!.people.newStudents).toBeGreaterThan(by['24h']!.people.newStudents);
    const { wallet, people } = by.all!;
    expect(people.newStudents).toBe(people.students);
    // Everything that went in, less everything that went out, is what wallets hold.
    expect(wallet.circulationPaise).toBe(wallet.cashPaise + wallet.swdPaise - wallet.correctedPaise - wallet.spentPaise + wallet.refundedPaise);
    // The first bar starts at midnight in India, whatever the server's own time zone.
    expect(new Date(by.today!.from).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' })).toBe('00:00:00');
    expect(by.today!.sales.byTime[0]!.at).toMatch(/T00:00$/);
  });
});

describe('demo data', () => {
  it('is counted, and can be left out', async () => {
    const [all, real] = [await snap('include'), await snap('exclude')];
    expect(all.people.demo).toBe(await num(`SELECT count(*) FROM users WHERE is_demo AND role_key IN ('student','guest')`));
    expect(all.people.demo).toBeGreaterThan(0);
    expect(all.people.students + all.people.guests - real.people.students - real.people.guests).toBe(all.people.demo);
    expect(all.stalls.stalls.find((s) => s.code === 'DEMO-CHAI')).toMatchObject({ isDemo: true });
    expect(real.stalls.stalls.some((s) => s.isDemo)).toBe(false);
    for (const [name, part] of Object.entries(real)) if (typeof part === 'object' && part && 'demo' in part) expect([name, part.demo]).toEqual([name, 0]);
  });

  it('includes a real person’s payment to a demo stall', async () => {
    const act = async () => { const who = await person('student', 5_000); await pay(who); };
    const read = (s: Required<Snapshot>) => ({ revenue: s.sales.revenuePaise, held: s.wallet.circulationPaise, spent: s.wallet.spentPaise, demo: s.sales.demo });
    expect(await moved(read, act)).toEqual({ revenue: 2_000, held: 3_000, spent: 2_000, demo: 1 });
    expect(await moved(read, act, 'exclude')).toEqual({ revenue: 0, held: 3_000, spent: 2_000, demo: 0 });
  });
});

describe('alerts', () => {
  const kinds = async () => (await snap()).alerts;
  it('opens for low stock and uncredited cash, and closes once each is dealt with', async () => {
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 1 }).expect((r) => { if (r.status >= 300) throw new Error(r.text); });
    const lost = await refill('nobody@visitor.example', 7_000, { capturedOffline: true }).expect(200);
    await watchConditions(db);
    expect(await kinds()).toContainEqual(expect.objectContaining({ kind: 'low_stock', message: `Demo Chai Stall: Chai ${tag}, only 1 left` }));
    const failed = (await kinds()).find((a) => a.kind === 'failed_transactions')!;
    expect(failed.message).toMatch(/not reached a wallet$/);
    expect((await snap()).wallet.uncreditedPaise).toBe(await num(`SELECT sum(amount_paise) FROM refills WHERE status = 'failed' AND returned_at IS NULL`));
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 0 });
    await watchConditions(db);
    // The same alert, with its wording brought up to date.
    expect((await kinds()).filter((a) => a.kind === 'low_stock' && a.message.includes(tag)).map((a) => a.message)).toEqual([`Demo Chai Stall: Chai ${tag} has sold out`]);
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 50 });
    const who = await person('student');
    await u.dosm.post(`/refills/${lost.body.id}/resolve`).send({ account: who.email }).expect(200);
    await watchConditions(db);
    expect((await kinds()).some((a) => a.message.includes(tag) && a.kind === 'low_stock')).toBe(false);
    expect((await kinds()).some((a) => a.id === failed.id)).toBe((await snap()).wallet.uncredited > 0);
  });

  it('opens for repeated refused payments, but not for low balances', async () => {
    const refused = (reason: string) => pool.query(`INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details) VALUES ($1, 'payment.refused', 'payment_intent', 'test', $2)`, [u.admin.id, { reason }]);
    const open = async () => { await watchConditions(db); return (await kinds()).some((a) => a.message.includes('stall payments were refused')); };
    const already = await open();
    for (let i = 0; i < 5; i++) await refused('insufficient_balance');
    expect(await open()).toBe(already);
    for (let i = 0; i < 5; i++) await refused('price_changed');
    expect(await open()).toBe(true);
  });

  it('opens each alert once when several servers check together', async () => {
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 0 });
    await Promise.all(Array.from({ length: 6 }, () => watchConditions(db)));
    expect(await num(`SELECT count(*) FROM alerts WHERE dedupe_key = $1 AND resolved_at IS NULL`, [`watch:stock:${chai}`])).toBe(1);
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 50 });
    await watchConditions(db);
  });
});

describe('who may see it', () => {
  it('refuses everyone but Super Admin', async () => {
    for (const name of NAMES.filter((n) => n !== 'admin')) {
      for (const path of ['/command-centre/snapshot', '/command-centre/search?q=demo', '/command-centre/work']) {
        const { body } = await u[name].get(path).expect(403);
        expect(Object.keys(body)).toEqual(['error']);
      }
    }
    await request(http).get('/api/v1/command-centre/snapshot').expect(401);
  });

  it('leaves out every section and record whose own permission is missing', async () => {
    const as = (...permissions: string[]) => ({ userId: u.student.id, sessionId: '', role: 'student', mustChangePassword: false, permissions: new Set(permissions), departments: new Map(), clubs: new Map(), areas: new Map(), vendor: null }) as unknown as Principal;
    const ask = { period: 'all', demo: 'include' } as const;
    const keys = async (p: Principal) => Object.keys(await readSnapshot(db, p, ask)).filter((k) => !['at', 'from', 'unit', 'period', 'demo', 'festDay', 'alerts'].includes(k));
    expect(await keys(as('command_centre.read'))).toEqual(['work']);
    expect(await keys(as('command_centre.read', 'gates.read'))).toEqual(['gates', 'work']);
    expect(await keys(as('command_centre.read', 'finance.read'))).toEqual(['wallet', 'sales', 'work']);
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 0 });
    await watchConditions(db);
    const seen = async (p: Principal) => new Set((await readSnapshot(db, p, ask)).alerts.map((a) => a.kind));
    expect((await seen(as('command_centre.read'))).has('low_stock')).toBe(false);
    expect(await seen(as('vendors.manage'))).toContain('low_stock');
    await u.vendor.patch(`/vendor/menu/${chai}`).send({ stock: 50 });

    expect(await searchRecords(db, as('command_centre.read'), 'demo')).toEqual([]);
    expect(new Set((await searchRecords(db, as('vendors.manage'), 'demo')).map((h) => h.kind))).toEqual(new Set(['Stall']));
  });

  it('never carries names, contact details, IDs of students or one person’s balance', async () => {
    const who = await person('student', 12_345);
    const { student_id } = await one('SELECT student_id FROM users WHERE id = $1', [who.id]);
    for (const demo of ['include', 'exclude'] as const) {
      const text = JSON.stringify(await snap(demo, 'all'));
      for (const secret of [NAME, who.email, student_id, '9000012345', who.id, '12345,', 'Asha Demo', '@visitor.example', '@students.atmos.example']) expect(text).not.toContain(secret);
    }
    const hits = (await u.admin.get(`/command-centre/search?q=${encodeURIComponent(who.email)}`).expect(200)).body as SearchHit[];
    expect(hits).toEqual([{ kind: 'Person', title: NAME, detail: 'Student', link: `/admin/people?q=${encodeURIComponent(NAME)}`, isDemo: false }]);
  });
});

describe('search', () => {
  const search = async (q: string) => (await u.admin.get(`/command-centre/search?q=${encodeURIComponent(q)}`).expect(200)).body as SearchHit[];
  it('finds records of each kind and links to the screen that shows them', async () => {
    const who = await person('student', 5_000);
    const order = await pay(who);
    const { number, id } = (await who.post('/helpdesk/tickets').send({ category: 'general', subject: `Bag ${tag}`, description: 'Lost it', priority: 'normal' }).expect(201)).body;
    expect((await search(order.code)).find((h) => h.kind === 'Stall order')).toMatchObject({ title: order.code, link: `/admin/tools/finance?q=${order.code}` });
    expect((await u.admin.get(`/finance/transactions?q=${order.code}`).expect(200)).body.length).toBeGreaterThan(0); // and that screen finds it
    expect((await search(`Bag ${tag}`))[0]).toMatchObject({ kind: 'Help ticket', link: `/help/${id}` });
    const ticketNumber = number ?? (await one('SELECT number FROM helpdesk_tickets WHERE id = $1', [id])).number;
    expect((await search(`#${ticketNumber}`))).toContainEqual(expect.objectContaining({ link: `/help/${id}` }));
    expect((await search('DEMO-CHAI'))[0]).toMatchObject({ kind: 'Stall', isDemo: true });
    expect((await search(`Gate ${tag}`))[0]).toMatchObject({ kind: 'Gate', link: '/admin/tools/gates' });
  });
  it('treats what is typed as text, not as a pattern or code', async () => {
    expect(await search('%%')).toEqual([]);
    expect(await search('__')).toEqual([]);
    expect(await search(`' OR 1=1 --`)).toEqual([]);
    await u.admin.get('/command-centre/search?q=a').expect(400);
    await u.admin.get('/command-centre/snapshot?period=forever').expect(400);
  });
});

describe('live updates', () => {
  it('tells Super Admin, and nobody else, when someone registers, a wallet is refilled or a stall is paid', async () => {
    const connect = (token: string) => new Promise<{ topics: string[]; close: () => void }>((resolve, reject) => {
      const s = io(`http://localhost:${(http.address() as AddressInfo).port}`, { auth: { token }, transports: ['websocket'] });
      const topics: string[] = [];
      s.on('changed', (m: { topic: string }) => topics.push(m.topic));
      s.once('system:hello', () => resolve({ topics, close: () => s.close() })); s.once('connect_error', reject);
    });
    const [admin, student] = [await connect(u.admin.token), await connect(u.student.token)];
    const heard = (topic: string) => expect.poll(() => admin.topics, { timeout: 3_000 }).toContain(topic);
    const who = await person('student');
    await heard('people');
    await refill(who.email, 5_000).expect(200);
    await heard('wallet');
    await pay(who);
    await heard('stall');
    const before = admin.topics.length;
    await who.post('/helpdesk/tickets').send({ category: 'general', subject: 'Hello', description: 'Hi there', priority: 'normal' }).expect(201);
    await expect.poll(() => admin.topics.length, { timeout: 3_000 }).toBeGreaterThan(before);
    expect(student.topics.filter((t) => ['people', 'wallet', 'helpdesk'].includes(t))).toEqual([]);
    admin.close(); student.close();
  });
});
