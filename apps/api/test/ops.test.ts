import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { campus, FOOD_AREA, type MapLayers } from '@atmos/contracts/campus';
import { pino } from 'pino';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { clearOutbox, flagOverdueEquipment, sendReminders } from '../src/jobs/scheduler.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { startOutbox } from '../src/realtime/outbox.ts';
import { appPool } from './helpers.ts';

const log = pino({ level: 'silent' });
const uploads = await mkdtemp(join(tmpdir(), 'atmos-up-'));
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars', RATE_LIMIT_PER_MINUTE: '100000', UPLOAD_DIR: uploads });
const pool = appPool();
const db = createDatabase(pool);
const http = createServer();
const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db, log });
const app = createApp({ config, log, pool, migrations: [], access: gateway.access });
http.on('request', (req, res) => { if (!req.url?.startsWith('/socket.io/')) app(req, res); });

const url = (p: string) => `/api/v1${p}`;
const as = (token: string) => {
  const send = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string) => request(http)[m](url(p)).set('Authorization', `Bearer ${token}`);
  return { get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
};
type Api = ReturnType<typeof as>;
const u = {} as Record<'admin' | 'student' | 'guest' | 'guard' | 'vendor' | 'vendor2' | 'controlz' | 'dosh' | 'dosm' | 'dora' | 'dope' | 'club' | 'club2', Api & { token: string; id: string }>;
const id = {} as { controlz: string; dosh: string; music: string };
const future = (days: number, hour = 10) => {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + days); d.setUTCHours(hour, 0, 0, 0); return d.toISOString();
};
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
let stopOutbox: () => Promise<void>;
/** Finishes a workflow step that a person completes by hand, such as DOSH's security plan. */
async function complete(who: Api, eventId: string, step: string) {
  const task = (await one(`SELECT t.id FROM workflow_tasks t JOIN workflow_instances i ON i.id = t.instance_id
    WHERE i.subject_id = $1 AND i.status = 'running' AND t.step_key = $2`, [eventId, step])).id;
  await who.post(`/workflow/tasks/${task}/decision`).send({ decision: 'complete' }).expect(204);
}
const approveVenue = async (eventId: string) => u.admin.post(`/reservations/${(await one(`SELECT id FROM reservations WHERE event_id = $1 AND status = 'requested'`, [eventId])).id}/decision`)
  .send({ decision: 'approve' }).expect(204);

beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, done));
  stopOutbox = await startOutbox({ connectionString: process.env.TEST_DATABASE_URL!, pool, io: gateway, log });
  const staff = ['admin', 'guest', 'guard', 'vendor', 'vendor2'];
  for (const name of ['student', ...staff, 'controlz', 'dosh', 'dosm', 'dora', 'dope', 'club', 'club2'] as (keyof typeof u)[]) {
    const email = `${name}@${staff.includes(name) ? 'atmos.example' : 'students.atmos.example'}`;
    const res = await request(http).post(url('/auth/login')).send({ email, password: DEMO_PASSWORD }).expect(200);
    u[name] = { ...as(res.body.accessToken), token: res.body.accessToken, id: res.body.me.id };
  }
  id.controlz = (await one(`SELECT id FROM departments WHERE key = 'controlz'`)).id;
  id.dosh = (await one(`SELECT id FROM departments WHERE key = 'dosh'`)).id;
  id.music = (await one(`SELECT id FROM clubs WHERE name = 'Demo Music Club'`)).id;
});
afterAll(async () => { await stopOutbox(); await gateway.close(); await pool.end(); await rm(uploads, { recursive: true, force: true }); });

describe('rooms', () => {
  let room: string; let auditorium: string;
  const book = (who: Api, spaceId: string, from = future(3, 10), to = future(3, 12), extra = {}) =>
    who.post('/reservations').send({ spaceId, purpose: 'Practice', headcount: 10, teamKind: 'self', from, to, ...extra });

  it('lets Controlz add rooms but not an auditorium', async () => {
    room = (await u.controlz.post('/spaces').send({ name: 'Test Room 1', kind: 'room', capacity: 40 }).expect(201)).body.id;
    await u.controlz.post('/spaces').send({ name: 'Test Hall', kind: 'auditorium', capacity: 500 }).expect(403);
    auditorium = (await u.admin.post('/spaces').send({ name: 'Test Hall', kind: 'auditorium', capacity: 500 }).expect(201)).body.id;
  });

  it('approves one of two overlapping requests and refuses the other', async () => {
    const a = (await book(u.student, room).expect(201)).body.id;
    const b = (await book(u.club, room, future(3, 11), future(3, 13), { teamKind: 'club', teamId: id.music }).expect(201)).body.id;
    await u.controlz.post(`/reservations/${a}/decision`).send({ decision: 'approve' }).expect(204);
    await u.controlz.post(`/reservations/${b}/decision`).send({ decision: 'approve' }).expect(409);
    await u.controlz.post(`/reservations/${b}/decision`).send({ decision: 'reject', note: 'Taken' }).expect(204);
    expect((await u.club.get('/notifications').expect(200)).body[0]).toMatchObject({ kind: 'room', body: 'Taken' });
  });

  it('leaves the auditorium to Super Admin', async () => {
    const r = (await book(u.student, auditorium).expect(201)).body.id;
    await u.controlz.post(`/reservations/${r}/decision`).send({ decision: 'approve' }).expect(403);
    await u.admin.post(`/reservations/${r}/decision`).send({ decision: 'approve' }).expect(204);
  });

  it('keeps messages and names between the requester and the manager', async () => {
    const r = (await book(u.student, room, future(4), future(4, 11)).expect(201)).body.id;
    await u.student.post(`/reservations/${r}/messages`).send({ body: 'Need a projector' }).expect(204);
    await u.controlz.post(`/reservations/${r}/messages`).send({ body: 'Noted' }).expect(204);
    expect((await u.student.get(`/reservations/${r}/messages`).expect(200)).body).toHaveLength(2);
    await u.club2.get(`/reservations/${r}/messages`).expect(403);
    const seen = (await u.club2.get(`/spaces/calendar?from=${future(0)}&to=${future(10)}`).expect(200)).body;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x: object) => !('purpose' in x) && !('requestedBy' in x))).toBe(true);
    await u.club.post('/reservations').send({ spaceId: room, purpose: 'x', headcount: 1, teamKind: 'department', teamId: id.controlz, from: future(5), to: future(5, 11) }).expect(403);
    await book(u.student, room, future(6), future(6, 11), { headcount: 41 }).expect(422);
  });
});

describe('equipment', () => {
  it('never allocates more than exists, and tracks issue, return and damage', async () => {
    const item = (await u.controlz.post('/resources').send({ name: 'Test projector', category: 'AV', totalQuantity: 3, lowStockThreshold: 1 }).expect(201)).body.id;
    const ask = async (quantity: number) => (await u.dosh.post('/resource-requests')
      .send({ resourceId: item, quantity, teamKind: 'department', teamId: id.dosh, from: future(0, 0), to: future(2) }).expect(201)).body.id;
    const [a, b] = [await ask(2), await ask(2)];
    await u.controlz.post(`/resource-requests/${a}/decision`).send({ decision: 'approve' }).expect(204);
    const refused = await u.controlz.post(`/resource-requests/${b}/decision`).send({ decision: 'approve' }).expect(422);
    expect(refused.body.error.message).toMatch(/Only 1 available/);

    const allocation = (await one('SELECT id FROM resource_allocations WHERE resource_id = $1', [item])).id;
    await u.controlz.post(`/allocations/${allocation}/return`).expect(422);
    await u.controlz.post(`/allocations/${allocation}/issue`).expect(204);
    await pool.query(`UPDATE resource_allocations SET during = tstzrange(now() - interval '2 days', now() - interval '1 hour') WHERE id = $1`, [allocation]);
    await flagOverdueEquipment(db);
    await flagOverdueEquipment(db);
    expect((await one(`SELECT count(*)::int AS n FROM alerts WHERE dedupe_key = $1`, [`overdue:${allocation}`])).n).toBe(1);
    expect((await u.controlz.get('/allocations').expect(200)).body.find((x: { id: string }) => x.id === allocation).overdue).toBe(true);
    await u.controlz.post(`/allocations/${allocation}/return`).expect(204);
    await u.controlz.post(`/resources/${item}/incidents`).send({ kind: 'damaged', quantity: 1 }).expect(201);
    await u.controlz.post(`/resources/${item}/incidents`).send({ kind: 'missing', quantity: 5 }).expect(422);
    const listed = (await u.controlz.get('/resources').expect(200)).body.find((x: { id: string }) => x.id === item);
    expect(listed).toMatchObject({ total: 3, unusable: 1, available: 2 });
  });
});

describe('gates', () => {
  let gate: string; let day: string;
  it('lets DOSH configure gates, windows and guards', async () => {
    gate = (await u.dosh.post('/gates').send({ name: 'Test Gate', categories: ['student', 'gold'] }).expect(201)).body.id;
    const group = (await u.dosh.post(`/gates/${gate}/scanner-groups`).send({ name: 'Lane A' }).expect(201)).body.id;
    day = (await u.dosh.post('/fest-days').send({ label: 'Test day', from: future(3, 0), to: future(3, 23) }).expect(201)).body.id;
    await u.dosh.post('/entry-windows').send({ gateId: gate, festDayId: day, from: future(4, 1), to: future(4, 2) }).expect(422);
    await u.dosh.post('/entry-windows').send({ gateId: gate, festDayId: day, from: future(3, 1), to: future(3, 22) }).expect(201);
    const guard = { guardId: u.guard.id, scannerGroupId: group, from: future(3, 8), to: future(3, 16) };
    await u.dosh.post('/guard-assignments').send(guard).expect(201);
    await u.dosh.post('/guard-assignments').send(guard).expect(409);
    await u.dosh.post('/guard-assignments').send({ ...guard, guardId: u.student.id }).expect(404);
  });

  it('keeps re-entry rules with DOSH alone', async () => {
    const rule = { name: 'Test re-entry', maxEntries: 3, reentryAllowed: true, minGapMinutes: 5 };
    await u.admin.post('/entry-policies').send(rule).expect(403);
    await u.dosh.post('/entry-policies').send(rule).expect(201);
  });

  it('reports only entries that were really scanned', async () => {
    const { body } = await u.dosh.get('/gate-activity').expect(200);
    const { rows: [real] } = await pool.query('SELECT count(*)::int AS n FROM scan_records WHERE accepted');
    expect(body.footfall.reduce((n: number, f: { entries: number }) => n + f.entries, 0)).toBe(real.n);
  });
});

describe('live updates', () => {
  const rooms = async (run: () => Promise<unknown>) => {
    const { last } = await one('SELECT coalesce(max(id), 0) AS last FROM outbox');
    await run();
    return (await pool.query('SELECT DISTINCT room FROM outbox WHERE id > $1 ORDER BY 1', [last])).rows.map((r) => r.room as string);
  };
  it('reach everyone who can use what changed, and not everyone for each sale', async () => {
    const tag = randomUUID().slice(0, 6);
    expect(await rooms(() => u.controlz.post('/spaces').send({ name: `Live room ${tag}`, kind: 'room', capacity: 5 }).expect(201))).toEqual(['members']);
    expect(await rooms(() => u.controlz.post('/resources').send({ name: `Live item ${tag}`, category: 'x', totalQuantity: 1, lowStockThreshold: 0 }).expect(201))).toEqual(['members']);
    expect(await rooms(() => u.vendor.post('/vendor/menu').send({ name: `Live plate ${tag}`, pricePaise: 100 }).expect(201))).toEqual(['admin', expect.stringMatching(/^vendor:/)]);
    expect(await rooms(() => u.dosh.post('/fest-days').send({ label: `Live day ${tag}`, from: future(900), to: future(900, 12) }).expect(201))).toContain('members');
    expect(await rooms(() => u.admin.post('/admin/guards').send({ email: `${tag}@guard.example`, fullName: 'Live Guard' }).expect(201))).toEqual(['admin', 'dept:dosh']);
    expect(await rooms(() => u.admin.post('/accommodation/units').send({ buildingName: `Live house ${tag}`, roomLabel: '1', capacity: 1 }).expect(201))).toEqual(['admin', 'area:accommodation']);
    const sell = (onSale: boolean) => u.dope.patch('/ticket-types/silver').send({ pricePaise: 10_000, quantity: 1_000, onSale, refundCutoffHours: 48 }).expect(204);
    expect(await rooms(() => sell(true))).toContain('members');
    expect(await rooms(() => u.guest.post('/ticket-orders').send({ type: 'silver' }).expect(201))).toEqual(['admin', 'dept:dope']);
    await sell(false);
  });
});

describe('wallet counter', () => {
  const code = () => `R-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
  const refill = (extra: object) => ({ id: randomUUID(), account: 'student@students.atmos.example', amountPaise: 10_000, method: 'cash',
    capturedAt: new Date().toISOString(), capturedOffline: false, receiptCode: code(), ...extra });
  const balance = async () => (await u.student.get('/me/wallet').expect(200)).body.balancePaise as number;

  it('needs an open shift for cash, and credits a repeated ID once', async () => {
    await u.dosm.post('/refills').send(refill({})).expect(422);
    const shift = (await u.dosm.post('/shifts').send({ openingFloatPaise: 50_000 }).expect(201)).body.id;
    const before = await balance();
    const body = refill({ capturedOffline: true });
    const replies = await Promise.all(Array.from({ length: 6 }, () => u.dosm.post('/refills').send(body)));
    expect(replies.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(await balance()).toBe(before + 10_000);
    for (let round = 0; round < 25; round++) {
      const again = refill({ capturedOffline: true, amountPaise: 1_000 });
      const copies = await Promise.all(Array.from({ length: 6 }, () => u.dosm.post('/refills').send(again)));
      expect(copies.map((r) => r.status)).toEqual(Array(6).fill(200));
    }
    expect(await balance()).toBe(before + 35_000);
    await u.dosm.post('/refills').send({ ...body, amountPaise: 20_000 }).expect(409);
    expect((await u.dosm.post(`/shifts/${shift}/close`).send({ countedPaise: 85_000 }).expect(200)).body.expectedPaise).toBe(85_000);
  });

  it('puts late-arriving offline cash in the shift it was taken in, not the one open now', async () => {
    const [body, early] = [refill({ capturedOffline: true, amountPaise: 700 }), (await one('SELECT opened_at FROM cash_shifts WHERE operator_id = $1 ORDER BY opened_at DESC LIMIT 1', [u.dosm.id])).opened_at as Date];
    const now = (await u.dosm.post('/shifts').send({ openingFloatPaise: 0 }).expect(201)).body.id;
    await u.dosm.post('/refills').send({ ...body, capturedAt: new Date(early.getTime() + 1).toISOString() }).expect(200);
    expect((await one('SELECT shift_id FROM refills WHERE id = $1', [body.id])).shift_id).not.toBe(now);
    expect((await u.dosm.get('/shifts/current').expect(200)).body.shift.takenPaise).toBe(0);
    await u.dosm.post(`/shifts/${now}/close`).send({ countedPaise: 0 }).expect(200);
  });

  it('keeps SWD online and for students only, and guests cash only', async () => {
    await u.dosm.post('/refills').send(refill({ method: 'swd', capturedOffline: true, receiptCode: undefined })).expect(422);
    await u.dosm.post('/refills').send(refill({ method: 'swd', account: 'guest@atmos.example', receiptCode: undefined })).expect(422);
    const before = await balance();
    await u.dosm.post('/refills').send(refill({ method: 'swd', receiptCode: undefined })).expect(200);
    expect(await balance()).toBe(before + 10_000);
    await u.dosm.post('/shifts').send({ openingFloatPaise: 0 }).expect(201);
    await u.dosm.post('/refills').send(refill({ account: 'guest@atmos.example' })).expect(200);
  });

  it('holds offline cash for an unknown account until someone corrects it', async () => {
    const body = refill({ account: 'nobody@students.atmos.example', capturedOffline: true });
    expect((await u.dosm.post('/refills').send(body).expect(200)).body).toMatchObject({ status: 'failed' });
    const before = await balance();
    await u.dosm.post(`/refills/${body.id}/resolve`).send({ account: 'student@students.atmos.example' }).expect(200);
    await u.dosm.post(`/refills/${body.id}/resolve`).send({ account: 'student@students.atmos.example' }).expect(422);
    expect(await balance()).toBe(before + 10_000);
  });
});

describe('events, pro-shows and the attendee', () => {
  let hall: string; let cultural: string; let show: string;
  const details = () => ({ title: 'Test Night', from: future(7, 12), to: future(7, 14), spaceId: hall });

  it('publishes a club event only after DoRA approval and a confirmed venue', async () => {
    hall = (await u.admin.post('/spaces').send({ name: 'Test Stage', kind: 'auditorium', capacity: 800 }).expect(201)).body.id;
    cultural = (await u.club.post(`/clubs/${id.music}/events`).send(details()).expect(201)).body.id;
    await u.student.get(`/events/${cultural}`).expect(404);
    await u.club.post(`/clubs/${id.music}/events/${cultural}/submit`).expect(204);
    await u.dora.post(`/review/events/${cultural}`).send({ decision: 'reject' }).expect(422);
    await u.dora.post(`/review/events/${cultural}`).send({ decision: 'approve' }).expect(204);
    await u.dora.post(`/review/events/${cultural}/publish`).expect(422);
    await approveVenue(cultural);
    await u.dora.post(`/review/events/${cultural}/publish`).expect(422); // DOSH has not planned security yet
    await complete(u.dosh, cultural, 'security');
    await u.dora.post(`/review/events/${cultural}/publish`).expect(204);
    await u.student.get(`/events/${cultural}`).expect(200);
  });

  it('sends a changed event back for approval and tells those who saved it', async () => {
    await u.student.put(`/me/schedule/${cultural}`).send({}).expect(204);
    await u.club.put(`/clubs/${id.music}/events/${cultural}`).send({ ...details(), title: 'Test Night II' }).expect(204);
    await u.student.get(`/events/${cultural}`).expect(404);
    expect((await u.student.get('/notifications').expect(200)).body[0].title).toMatch(/awaiting approval/);
    await u.dora.post(`/review/events/${cultural}`).send({ decision: 'approve' }).expect(204);
    await approveVenue(cultural);
    await complete(u.dosh, cultural, 'security');
    await u.dora.post(`/review/events/${cultural}/publish`).expect(204);
  });

  it('lets DoRA run its own event, but never edit a club event as its own', async () => {
    const own = { title: 'DoRA evening', from: future(9, 12), to: future(9, 13) };
    const made = (await u.dora.post('/review/events').send(own).expect(201)).body.id;
    await u.dora.put(`/review/events/${made}`).send({ ...own, title: 'DoRA night' }).expect(204);
    await complete(u.dosh, made, 'security');
    await u.dora.post(`/review/events/${made}/publish`).expect(204);
    await u.dora.put(`/review/events/${cultural}`).send(own).expect(404);
    await u.dora.post(`/review/events/${made}/cancel`).expect(204);
  });

  it('runs a pro-show with quotas, claims, gates and an overlap warning', async () => {
    const stage = (await u.admin.post('/spaces').send({ name: 'Test Main Stage', kind: 'auditorium', capacity: 900 }).expect(201)).body.id;
    const body = { title: 'Test Headliner', from: future(7, 13), to: future(7, 16), goldEligible: true, needsWallet: false, spaceId: stage };
    show = (await u.dope.post('/proshows').send(body).expect(201)).body.id;
    await u.dope.put(`/proshows/${show}/quota`).send({ venueLimit: 2, goldQuota: 2, studentQuota: 1 }).expect(400);
    await u.dope.put(`/proshows/${show}/quota`).send({ venueLimit: 3, goldQuota: 2, studentQuota: 1 }).expect(204);
    await u.dope.post(`/proshows/${show}/performers`).send({ name: 'Test Band' }).expect(201);
    await u.dope.post(`/proshows/${show}/requirements`).send({ kind: 'security', details: 'Barricades' }).expect(201);
    await u.dope.post(`/proshows/${show}/publish`).expect(422);
    await u.dope.post(`/proshows/${show}/submit`).expect(204);
    await u.admin.post(`/proshows/${show}/decision`).send({ decision: 'approve' }).expect(204);
    await approveVenue(show);
    const gate = (await one(`SELECT id FROM gates WHERE name = 'Test Gate'`)).id;
    const day = (await u.dosh.post('/fest-days').send({ label: 'Show day', from: future(7, 0), to: future(7, 23) }).expect(201)).body.id;
    await u.dosh.post('/entry-windows').send({ gateId: gate, festDayId: day, eventId: show, from: future(7, 11), to: future(7, 16) }).expect(201);
    await u.dope.post(`/proshows/${show}/publish`).expect(422);
    await complete(u.dosh, show, 'security');
    const home = async () => (await request(http).get(url('/public/fest')).expect(200)).body;
    expect(JSON.stringify(await home())).not.toMatch(/Test Headliner|Test Band/); // nothing before publication
    await u.dope.post(`/proshows/${show}/publish`).expect(204);
    const seen = await home();
    expect(seen.shows).toContainEqual({ id: show, title: 'Test Headliner', from: body.from, to: body.to, venue: 'Test Main Stage', club: null, demo: false, performers: ['Test Band'] });
    expect(seen.tickets).toContainEqual({ name: 'Gold', onSale: false, pricePaise: null, proshows: true });

    const claims = await Promise.all([u.student.post(`/events/${show}/claim`), u.club.post(`/events/${show}/claim`), u.dora.post(`/events/${show}/claim`)]);
    expect(claims.map((c) => c.status).sort()).toEqual([201, 422, 422]);
    await u.guest.put(`/me/schedule/${show}`).send({}).expect(422);

    await u.student.put(`/me/schedule/${show}`).send({ remindMinutes: 15 }).expect(204);
    const mine = (await u.student.get('/me/schedule').expect(200)).body;
    expect(mine.find((e: { id: string }) => e.id === show).overlaps).toEqual(['Test Night II']);
    const detail = (await u.student.get(`/events/${show}`).expect(200)).body;
    expect(detail).toMatchObject({ saved: true, performers: [{ name: 'Test Band' }] });
    expect(detail.gates.map((g: { name: string }) => g.name)).toEqual(['Test Gate']);
    expect((await u.guest.get(`/events/${show}`).expect(200)).body).toMatchObject({ eligible: false, gates: [] });
  });

  it('drops delivered announcements after a day, and never an undelivered one', async () => {
    const add = async (published: string | null) => (await one(`INSERT INTO outbox (event, room, payload, published_at) VALUES ('changed', 'none', '{"topic":"t"}', ${published ?? 'NULL'}) RETURNING id`)).id;
    const [old, fresh] = [await add(`now() - interval '2 days'`), await add('now()')];
    await clearOutbox(db);
    expect((await pool.query('SELECT id FROM outbox WHERE id = ANY($1)', [[old, fresh]])).rows).toEqual([{ id: fresh }]);
  });

  it('sends a due reminder exactly once', async () => {
    await pool.query(`UPDATE events SET starts_at = now() + interval '10 minutes', ends_at = now() + interval '1 hour' WHERE id = $1`, [show]);
    await sendReminders(db);
    await sendReminders(db);
    const sent = (await u.student.get('/notifications').expect(200)).body.filter((n: { kind: string }) => n.kind === 'reminder');
    expect(sent).toHaveLength(1);
  });
});

describe('vendors', () => {
  it('keeps each stall to its own menu, sales and schedule', async () => {
    const item = (await u.vendor.post('/vendor/menu').send({ name: 'Test lassi', pricePaise: 4000, stock: 5 }).expect(201)).body.id;
    await u.vendor2.patch(`/vendor/menu/${item}`).send({ available: false }).expect(404);
    await u.vendor2.delete(`/vendor/menu/${item}`).expect(404);
    await u.vendor.patch(`/vendor/menu/${item}`).send({ stock: 0, available: false }).expect(200);
    await u.vendor.delete(`/vendor/menu/${item}`).expect(204);
    const entry = (await u.vendor.post('/vendor/schedule').send({ kind: 'open', from: future(1, 4), to: future(1, 14) }).expect(201)).body.id;
    await u.vendor2.delete(`/vendor/schedule/${entry}`).expect(404);
    expect((await u.vendor2.get('/vendor/schedule').expect(200)).body).toEqual([]);
    const real = await one(`SELECT coalesce(sum(o.total_paise), 0)::int AS n FROM orders o JOIN vendors v ON v.id = o.vendor_id WHERE v.stall_code = 'DEMO-DOSA'`);
    expect((await u.vendor2.get('/vendor/sales').expect(200)).body.revenuePaise).toBe(real.n);
  });

  it('shows a queue level, and no waiting time without enough orders', async () => {
    await u.vendor2.post('/vendor/queue-reports').send({ level: 'high', peopleWaiting: 12 }).expect(201);
    const stall = (await u.student.get('/queues').expect(200)).body.find((s: { name: string }) => s.name === 'Demo Dosa Stall');
    expect(stall).toMatchObject({ level: 'high', peopleWaiting: 12, estimatedMinutes: null });
  });
});

describe('accommodation', () => {
  it('is for Super Admin, respects capacity, and shows a guest only their own stay', async () => {
    const unit = (await u.admin.post('/accommodation/units').send({ buildingName: 'Test Block', roomLabel: '101', capacity: 1 }).expect(201)).body.id;
    const stay = { unitId: unit, guestId: u.guest.id, from: future(1), to: future(3) };
    await u.admin.post('/accommodation/allocations').send(stay).expect(201);
    const other = await request(http).post(url('/auth/register/guest'))
      .send({ email: `${randomUUID()}@visitor.example`, password: 'a-long-password', fullName: 'Other Guest' }).expect(201);
    const full = await u.admin.post('/accommodation/allocations').send({ ...stay, guestId: other.body.me.id }).expect(422);
    expect(full.body.error.message).toBe('That room is full for those dates');
    expect((await u.guest.get('/me/stay').expect(200)).body[0]).toMatchObject({ room: '101', locationVerified: false });
    expect((await as(other.body.accessToken).get('/me/stay').expect(200)).body).toEqual([]);
  });
});

describe('bulletins, emergencies and live updates', () => {
  const connect = (token: string) => new Promise<Socket>((resolve, reject) => {
    const s = io(`http://localhost:${(http.address() as AddressInfo).port}`, { auth: { token }, transports: ['websocket'] });
    s.once('system:hello', () => resolve(s)); s.once('connect_error', reject);
  });
  const hears = (s: Socket, topic: string) => new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 1500);
    s.on('changed', (m: { topic: string }) => { if (m.topic === topic) { clearTimeout(timer); resolve(true); } });
  });

  it('publishes under your own department and keeps department notices inside it', async () => {
    const notice = { category: 'department', title: 'Internal briefing', body: 'Six pm', urgent: false, audience: 'department' };
    await u.student.post('/bulletins').send(notice).expect(403);
    await u.controlz.post('/bulletins').send({ ...notice, departmentId: id.dosh }).expect(403);
    await u.controlz.post('/bulletins').send(notice).expect(201);
    const titles = async (who: Api) => (await who.get('/bulletins').expect(200)).body.map((b: { title: string }) => b.title);
    expect(await titles(u.controlz)).toContain('Internal briefing');
    expect(await titles(u.student)).not.toContain('Internal briefing');
    expect(await titles(u.dosh)).not.toContain('Internal briefing');
  });

  it('closes a gate, notifies everyone and pushes it live', async () => {
    const socket = await connect(u.student.token);
    const heard = hears(socket, 'emergency');
    const gate = (await one(`SELECT id FROM gates WHERE name = 'Test Gate'`)).id;
    const alert = { kind: 'gate_closure', title: 'Test Gate closed', body: 'Use another entrance', gateId: gate };
    await u.controlz.post('/emergency').send(alert).expect(403);
    await u.dosh.post('/emergency').send(alert).expect(201);
    expect(await heard).toBe(true);
    expect((await one('SELECT status FROM gates WHERE id = $1', [gate])).status).toBe('closed');
    expect((await u.guest.get('/notifications').expect(200)).body[0].title).toBe('Test Gate closed');
    socket.disconnect();
  });
});

describe('campus map', () => {
  const tag = randomUUID().slice(0, 6);
  const layers = async (who?: Api) => (who ? await who.get('/map').expect(200) : await request(http).get(url('/public/map')).expect(200)).body as MapLayers;
  const paths = campus.edges.slice(0, 2).map(([a, b]) => `${a}~${b}`);
  const reserve = (who: Api, extra = {}) => who.post('/map/routes').send({ name: 'Artist lane', categories: ['gold', 'artist'], paths, from: future(-1), to: future(1), ...extra });

  it('puts every confirmed place in the database, and says which floors are not confirmed by leaving them out', async () => {
    const { places, floors } = await one('SELECT count(map_key)::int AS places, count(floors)::int AS floors FROM buildings WHERE verified_at IS NOT NULL');
    expect(places).toBe(campus.places.length);
    expect(floors).toBe(0);
  });

  it('sends each person only the layers they may see', async () => {
    const extra = async (who?: Api) => Object.keys(await layers(who)).filter((k) => !['now', 'events', 'food', 'gates', 'routes'].includes(k)).sort();
    expect(await extra()).toEqual([]);
    for (const who of [u.student, u.vendor, u.guard, u.club]) expect(await extra(who)).toEqual([]);
    expect(await extra(u.guest)).toEqual(['stay']);
    expect(await extra(u.controlz)).toEqual(['resources', 'rooms']);
    expect(await extra(u.dosh)).toEqual(['accommodation', 'mayReserveRoutes', 'security']);
    expect(await extra(u.admin)).toEqual(['accommodation', 'mayReserveRoutes', 'resources', 'rooms', 'security']);
  });

  it('never sends a name, an email or a draft event to the public', async () => {
    const text = JSON.stringify(await layers());
    expect(text).not.toContain('@');
    const drafts = (await pool.query(`SELECT title FROM events WHERE status <> 'published'`)).rows as { title: string }[];
    expect(drafts.length).toBeGreaterThan(0);
    const published = new Set((await pool.query(`SELECT title FROM events WHERE status = 'published'`)).rows.map((r) => r.title));
    for (const { title } of drafts) if (!published.has(title)) expect(text).not.toContain(title);
  });

  it('shows gates, rooms and stalls at the place chosen for them', async () => {
    const gate = (await u.dosh.post('/gates').send({ name: `North ${tag}`, categories: ['student'], place: 'G01' }).expect(201)).body.id;
    const room = (await u.controlz.post('/spaces').send({ name: `Hall ${tag}`, kind: 'room', capacity: 9, place: 'A01' }).expect(201)).body.id;
    const at = async () => { const d = await layers(u.admin); return [d.gates.find((g) => g.id === gate)?.place, d.rooms!.find((r) => r.id === room)?.place]; };
    expect(await at()).toEqual(['G01', 'A01']);
    await u.dosh.patch(`/gates/${gate}`).send({ place: null }).expect(204);
    await u.controlz.patch(`/spaces/${room}`).send({ capacity: 10 }).expect(204); // leaves its place alone
    expect(await at()).toEqual([null, 'A01']);
    await u.dosh.patch(`/gates/${gate}`).send({ place: 'Z99' }).expect(404);

    const [stall] = (await layers()).food;
    expect(stall).toMatchObject({ place: FOOD_AREA, ownPlace: false });
    await u.admin.patch(`/admin/vendors/${stall!.id}`).send({ place: 'V02' }).expect(204);
    expect((await layers()).food.find((f) => f.id === stall!.id)).toMatchObject({ place: 'V02', ownPlace: true });
    await u.admin.patch(`/admin/vendors/${stall!.id}`).send({ place: null }).expect(204);
    await u.admin.patch(`/admin/vendors/${stall!.id}`).send({}).expect(400);
  });

  it('lets DOSH keep a route for some passes, and open it again', async () => {
    await reserve(u.student).expect(403);
    await reserve(u.dope).expect(403);
    await reserve(u.dosh, { paths: ['N1~NOWHERE'] }).expect(422);
    await reserve(u.dosh, { paths: ["x'; --"] }).expect(400);
    await reserve(u.dosh, { from: future(-3), to: future(-2) }).expect(422);
    await reserve(u.dosh, { categories: [] }).expect(400);
    const { body } = await reserve(u.dosh).expect(201);
    const open = async (who?: Api) => (await layers(who)).routes.find((r) => r.id === body.id)?.open;
    expect([await open(), await open(u.student), await open(u.vendor), await open(u.guard), await open(u.dosh)]).toEqual([false, false, false, true, true]);
    const forStudents = (await reserve(u.dosh, { categories: ['student'] }).expect(201)).body.id;
    expect((await layers(u.student)).routes.find((r) => r.id === forStudents)?.open).toBe(true);
    await u.student.delete(`/map/routes/${body.id}`).expect(403);
    for (const route of [body.id, forStudents]) await u.dosh.delete(`/map/routes/${route}`).expect(204);
    await u.dosh.delete(`/map/routes/${body.id}`).expect(404);
    expect(await open()).toBeUndefined();
  });
});

describe('helpdesk', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const raise = (who: Api, category: string, extra = {}) =>
    who.post('/helpdesk/tickets').send({ category, subject: 'Help', description: 'Details', priority: 'normal', ...extra });

  it('accepts only real images, and serves them only to those concerned', async () => {
    await u.student.post('/attachments').set('Content-Type', 'image/png').send(Buffer.from('<script>alert(1)</script>')).expect(400);
    const file = (await u.student.post('/attachments').set('Content-Type', 'image/png').send(png).expect(201)).body.id;
    await u.club2.get(`/attachments/${file}`).expect(404);
    await u.club2.post('/helpdesk/tickets').send({ category: 'general', subject: 'x', description: 'y', priority: 'low', attachmentId: file }).expect(404);
    await raise(u.student, 'room', { attachmentId: file }).expect(201);
    await u.controlz.get(`/attachments/${file}`).expect(200);
    await u.dosm.get(`/attachments/${file}`).expect(404);
  });

  it('routes by category and isolates tickets', async () => {
    const t = (await raise(u.student, 'wallet').expect(201)).body.id;
    const seenBy = async (who: Api) => (await who.get('/helpdesk/queue').expect(200)).body.some((x: { id: string }) => x.id === t);
    expect(await seenBy(u.dosm)).toBe(true);
    expect(await seenBy(u.controlz)).toBe(false);
    await u.club.get(`/helpdesk/tickets/${t}`).expect(404);
    await u.guest.get(`/helpdesk/tickets/${t}`).expect(404);
    await u.controlz.patch(`/helpdesk/tickets/${t}`).send({ status: 'closed' }).expect(404);

    await u.dosm.post(`/helpdesk/tickets/${t}/comments`).send({ body: 'Staff only', internal: true }).expect(204);
    await u.dosm.post(`/helpdesk/tickets/${t}/comments`).send({ body: 'We are checking' }).expect(204);
    const mine = (await u.student.get(`/helpdesk/tickets/${t}`).expect(200)).body;
    expect(mine.comments.map((c: { body: string }) => c.body)).toEqual(['We are checking']);
    await u.student.patch(`/helpdesk/tickets/${t}`).send({ status: 'resolved', resolution: 'done' }).expect(403);
    await u.dosm.patch(`/helpdesk/tickets/${t}`).send({ status: 'resolved' }).expect(422);
    await u.dosm.patch(`/helpdesk/tickets/${t}`).send({ status: 'resolved', resolution: 'Refunded' }).expect(204);
    await u.student.patch(`/helpdesk/tickets/${t}`).send({ status: 'closed' }).expect(204);
    expect((await u.student.get(`/helpdesk/tickets/${t}`).expect(200)).body.history.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps every change in the audit log', async () => {
    const actions = (await pool.query('SELECT DISTINCT action FROM audit_logs')).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['room.approve', 'resource.approve', 'gate.create', 'wallet.refill_cash',
      'event.publish', 'proshow.quota', 'accommodation.allocate', 'emergency.broadcast', 'helpdesk.update', 'menu.remove', 'map.route_reserve', 'map.route_end']));
  });
});
