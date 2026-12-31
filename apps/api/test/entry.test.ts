import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { checkToken, type GateList, judgeByList, makeToken, openList, type ScanReason, toBase64Url } from '@atmos/contracts';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { ledgerChecks } from '../src/modules/finance/service.ts';
import { createSigner } from '../src/modules/passes/signer.ts';
import { keepPassesCurrent } from '../src/modules/tickets/service.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { appPool, insert } from './helpers.ts';

const newKey = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const log = pino({ level: 'silent' });
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars', RATE_LIMIT_PER_MINUTE: '100000',
  PASS_SIGNING_KEY: newKey(), PASS_KEY_VERSION: '1' });
const pool = appPool();
const db = createDatabase(pool);
const http = createServer();
const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db, log });
http.on('request', createApp({ config, log, pool, migrations: [], access: gateway.access }));

const client = (token: string) => {
  const send = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string) => request(http)[m](`/api/v1${p}`).set('Authorization', `Bearer ${token}`);
  return { token, get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
};
type Api = ReturnType<typeof client> & { id: string; email: string };
const login = async (email: string): Promise<Api> => {
  const { body } = await request(http).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD }).expect(200);
  return { ...client(body.accessToken), id: body.me.id, email };
};
async function person(kind: 'student' | 'guest', email = `${randomUUID()}@${kind === 'student' ? 'students.atmos.example' : 'visitor.example'}`): Promise<Api> {
  const { body } = await request(http).post(`/api/v1/auth/register/${kind}`).send({ email, password: 'a-long-password', fullName: 'Zebulon Quixote',
    ...(kind === 'student' && { studentId: `E${randomUUID().replaceAll('-', '').slice(0, 10)}` }) }).expect(201);
  return { ...client(body.accessToken), id: body.me.id, email };
}
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const nowSeconds = () => Date.now() / 1000;

const u = {} as Record<'admin' | 'dosh' | 'dope', Api>;
beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, done));
  u.admin = await login('admin@atmos.example');
  u.dosh = await login('dosh@students.atmos.example');
  u.dope = await login('dope@students.atmos.example');
  await createSigner(config)!.register(db); // as the server does when it starts
});
afterAll(async () => {
  await u.dope.patch('/ticket-types/silver').send({ pricePaise: 50_000, quantity: 1000, onSale: false, refundCutoffHours: 48 });
  await u.dope.patch('/ticket-types/gold').send({ pricePaise: 150_000, quantity: 1000, onSale: false, refundCutoffHours: 48 });
  await gateway.close();
  await pool.end();
});

// Test prices only. Real ones are set by DoPE or Super Admin.
const sell = (key: 'silver' | 'gold', patch = {}) => u.dope.patch(`/ticket-types/${key}`)
  .send({ pricePaise: key === 'gold' ? 150_000 : 50_000, quantity: 1000, onSale: true, refundCutoffHours: 48, ...patch }).expect(204);
const order = async (who: Api, type: 'silver' | 'gold', extra = {}) => (await who.post('/ticket-orders').send({ type, ...extra }).expect(201)).body as { id: string; totalPaise: number; count: number };
const buy = async (who: Api, type: 'silver' | 'gold', extra = {}) => {
  const o = await order(who, type, extra);
  await who.post(`/ticket-orders/${o.id}/pay`).send({ amountPaise: o.totalPaise }).expect(200);
  return o;
};
const myTickets = async (who: Api) => (await who.get('/me/tickets').expect(200)).body as { orders: any[]; tickets: any[] };
const sold = async (key: string) => (await one('SELECT sold FROM ticket_types WHERE key = $1', [key])).sold as number;
const show = (from: string, to: string, extra = {}) => one(`INSERT INTO events (kind, department_id, created_by, title, starts_at, ends_at, status, gold_eligible, published_at, approved_by)
  VALUES ('proshow', (SELECT id FROM departments WHERE key = 'dope'), $1, $2, $3, $4, 'published', $5, now(), (SELECT id FROM users WHERE role_key = 'super_admin' LIMIT 1)) RETURNING id`,
  [u.dope.id, `Show ${randomUUID().slice(0, 6)}`, from, to, (extra as { gold?: boolean }).gold ?? true]).then((r) => r.id as string);
const quota = (id: string, venueLimit: number, goldQuota: number, studentQuota: number) => u.dope.put(`/proshows/${id}/quota`).send({ venueLimit, goldQuota, studentQuota });

describe('tickets', () => {
  it('are off sale until DoPE or Super Admin puts them on sale, or by anyone but DoPE and Super Admin', async () => {
    const guest = await person('guest');
    const { body } = await guest.get('/ticket-types').expect(200);
    expect(body.types).toMatchObject([{ key: 'silver', pricePaise: 50_000, onSale: false, proshows: false }, { key: 'gold', pricePaise: 100_000, onSale: false, proshows: true }]);
    expect((await guest.post('/ticket-orders').send({ type: 'silver' }).expect(422)).body.error.message).toMatch(/not on sale/);
    await u.dosh.patch('/ticket-types/silver').send({}).expect(403);
  });

  it('hold a place, are paid once at the server price, and post to the ledger', async () => {
    await sell('silver'); await sell('gold');
    const guest = await person('guest');
    const before = await sold('silver');
    const o = await order(guest, 'silver');
    expect(o.totalPaise).toBe(50_000);
    expect(await sold('silver')).toBe(before + 1);
    await guest.post(`/ticket-orders/${o.id}/pay`).send({ amountPaise: 1 }).expect(409);
    const results = await Promise.all([1, 2, 3].map(() => guest.post(`/ticket-orders/${o.id}/pay`).send({ amountPaise: 50_000 })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const { tickets } = await myTickets(guest);
    expect(tickets).toMatchObject([{ type: 'Silver', status: 'active', refundable: true, used: false }]);
    const posted = await one(`SELECT count(*)::int AS n FROM ledger_transactions WHERE kind = 'ticket_sale' AND actor_id = $1`, [guest.id]);
    expect(posted.n).toBe(1);
    expect((await guest.post('/ticket-orders').send({ type: 'gold' }).expect(422)).body.error.message).toMatch(/already have a ticket/);
  });

  it('release the place when payment fails, the hold runs out, or a new order replaces it', async () => {
    const guest = await person('guest');
    const start = await sold('silver');
    const declined = await order(guest, 'silver');
    expect((await guest.post(`/ticket-orders/${declined.id}/pay`).send({ amountPaise: 50_000, simulateFailure: true }).expect(200)).body.status).toBe('failed');
    expect(await sold('silver')).toBe(start);
    await guest.post(`/ticket-orders/${declined.id}/pay`).send({ amountPaise: 50_000 }).expect(409);
    await order(guest, 'silver');
    const late = await order(guest, 'silver');
    expect(await sold('silver')).toBe(start + 1);
    await pool.query(`UPDATE ticket_orders SET expires_at = now() - interval '1 second' WHERE id = $1`, [late.id]);
    await guest.post(`/ticket-orders/${late.id}/pay`).send({ amountPaise: 50_000 }).expect(409);
    await keepPassesCurrent(db);
    expect(await sold('silver')).toBe(start);
    expect((await myTickets(guest)).tickets).toEqual([]);
  });

  it('are never oversold when many people buy the last ones together', async () => {
    const guests = await Promise.all(Array.from({ length: 6 }, () => person('guest')));
    await sell('silver', { quantity: await sold('silver') + 2 });
    const results = await Promise.all(guests.map((g) => g.post('/ticket-orders').send({ type: 'silver' })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 422, 422, 422, 422]);
    await u.dope.patch('/ticket-types/silver').send({ pricePaise: 50_000, quantity: 0, onSale: true, refundCutoffHours: 48 }).expect(422);
    await sell('silver');
  });

  it('refund in full before the deadline and nothing after it, as the buyer was told', async () => {
    const day = await insert(pool, 'fest_days', { label: 'Far day', starts_at: hours(24 * 20), ends_at: hours(24 * 20 + 10) });
    const [early, late] = await Promise.all([person('guest'), person('guest')]);
    await buy(early, 'silver'); await buy(late, 'silver');
    const id = async (who: Api) => (await myTickets(who)).tickets[0].id as string;
    expect((await early.post(`/me/tickets/${await id(early)}/cancel`).send({ refund: true }).expect(200)).body.refundedPaise).toBe(50_000);
    expect((await myTickets(early)).tickets[0].status).toBe('refunded');
    expect((await early.get('/me/passes').expect(200)).body).toEqual([]);

    await sell('silver', { refundCutoffHours: 24 * 30 });
    const ticket = await id(late);
    await late.post(`/me/tickets/${ticket}/cancel`).send({ refund: true }).expect(409);
    // Somebody else's ticket does not exist for them.
    await early.post(`/me/tickets/${ticket}/cancel`).send({ refund: false }).expect(404);
    // After the deadline only an organiser can refund, with a reason.
    await u.dope.post(`/tickets/${ticket}/refund`).send({ reason: 'The fest day was cancelled' }).expect(200);
    expect((await myTickets(late)).tickets[0]).toMatchObject({ status: 'refunded', cancelReason: 'The fest day was cancelled' });
    await u.dope.post(`/tickets/${ticket}/refund`).send({ reason: 'again' }).expect(422);

    const third = await person('guest');
    await buy(third, 'silver');
    expect((await third.post(`/me/tickets/${await id(third)}/cancel`).send({ refund: false }).expect(200)).body.refundedPaise).toBe(0);
    await sell('silver');
    expect((await ledgerChecks(db)).filter((c) => c.problems)).toEqual([]);
    await pool.query('UPDATE passes SET status = $1 WHERE fest_day_id = $2', ['revoked', day]);
  });

  it('for Gold keep a place in every eligible show, which students cannot take', async () => {
    const id = await show(hours(24 * 20 + 2), hours(24 * 20 + 5));
    const gold = await sold('gold');
    await quota(id, 100, gold + 1, 1).expect(204);
    const [a, b, s1, s2] = await Promise.all([person('guest'), person('guest'), person('student'), person('student')]);
    await buy(a, 'gold');
    expect((await b.post('/ticket-orders').send({ type: 'gold' }).expect(422)).body.error.message).toMatch(/Gold places/);
    await s1.post(`/events/${id}/claim`).expect(201);
    await s2.post(`/events/${id}/claim`).expect(422);
    expect((await a.get(`/events/${id}`).expect(200)).body).toMatchObject({ eligible: true, entry: 'Included with your Gold ticket' });
    expect((await b.get(`/events/${id}`).expect(200)).body.eligible).toBe(false);
    await quota(id, 100, gold, 1).expect(422);
    // Gold gets campus and the show; Silver gets campus only.
    await buy(b, 'silver');
    const scopes = async (who: Api) => (await who.get('/me/passes').expect(200)).body.map((p: any) => [p.category, !!p.event]);
    expect(await scopes(a)).toEqual([['gold', false], ['gold', true]]);
    expect(await scopes(b)).toEqual([['silver', false]]);
    // A cancelled show takes its passes with it.
    await u.dope.post(`/proshows/${id}/cancel`).expect(204);
    expect(await scopes(a)).toEqual([['gold', false]]);
    expect((await one('SELECT gold_reserved FROM proshow_allocations WHERE event_id = $1', [id])).gold_reserved).toBe(0);
  });
});

describe('groups and schools', () => {
  it('share one reference, give each member an individual pass, and cancel one member alone', async () => {
    const leader = await person('guest');
    const { body: g } = await leader.post('/groups').send({ kind: 'school', name: 'Test School' }).expect(201);
    await leader.post(`/groups/${g.id}/members`).send({ names: ['Asha Rao', 'Bela Sen', 'Chetan Das'] }).expect(201);
    const read = async () => (await leader.get(`/groups/${g.id}`).expect(200)).body;
    const ids = (await read()).members.map((m: any) => m.id) as string[];
    expect((await buy(leader, 'silver', { groupId: g.id, memberIds: ids })).count).toBe(3);
    const { tickets } = await myTickets(leader);
    expect(tickets.map((t) => [t.member, t.reference])).toEqual([['Asha Rao', g.reference], ['Bela Sen', g.reference], ['Chetan Das', g.reference]]);
    const passes = (await leader.get('/me/passes').expect(200)).body;
    expect(new Set(passes.map((p: any) => p.id)).size).toBe(passes.length);
    expect(new Set(passes.map((p: any) => p.member))).toEqual(new Set(['Asha Rao', 'Bela Sen', 'Chetan Das']));
    expect(new Set(passes.map((p: any) => p.reference))).toEqual(new Set([g.reference]));

    await leader.delete(`/groups/${g.id}/members/${ids[0]}`).expect(422);
    await leader.post(`/me/tickets/${tickets[0].id}/cancel`).send({ refund: true }).expect(200);
    expect(new Set((await leader.get('/me/passes')).body.map((p: any) => p.member))).toEqual(new Set(['Bela Sen', 'Chetan Das']));
    await leader.delete(`/groups/${g.id}/members/${tickets[0].member === 'Asha Rao' ? ids[0] : ''}`).expect(204);
    await leader.post('/ticket-orders').send({ type: 'silver', groupId: g.id, memberIds: [ids[1]] }).expect(422);
  });

  it('let someone join by link only after approval, and then only they can open their pass', async () => {
    const [leader, member, outsider] = await Promise.all([person('guest'), person('guest'), person('guest')]);
    const { body: g } = await leader.post('/groups').send({ kind: 'group', name: 'Friends' }).expect(201);
    const { joinCode } = (await leader.get(`/groups/${g.id}`)).body;
    await member.post(`/join/${joinCode}`).expect(201);
    await member.post(`/join/${joinCode}`).expect(422);
    const [m] = (await leader.get(`/groups/${g.id}`)).body.members;
    expect(m.status).toBe('pending');
    await leader.post('/ticket-orders').send({ type: 'silver', groupId: g.id, memberIds: [m.id] }).expect(422);
    await member.post(`/groups/${g.id}/members/${m.id}/approve`).expect(404);
    await outsider.get(`/groups/${g.id}`).expect(404);
    await member.get(`/groups/${g.id}`).expect(404);
    await leader.post(`/groups/${g.id}/members/${m.id}/approve`).expect(204);
    await buy(leader, 'silver', { groupId: g.id, memberIds: [m.id] });
    const [pass] = (await member.get('/me/passes')).body;
    expect(pass).toMatchObject({ category: 'silver', reference: g.reference });
    expect((await leader.get('/me/passes')).body).toEqual([]);
    const { publicKey } = await phone();
    await leader.post(`/me/passes/${pass.id}/activate`).send({ publicKey }).expect(404);
    await outsider.post(`/me/passes/${pass.id}/activate`).send({ publicKey }).expect(404);
    await member.post('/ticket-orders').send({ type: 'gold' }).expect(422);
  });
});

/** An attendee's phone: its private key cannot be exported. */
async function phone() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  return { key: pair.privateKey, publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))) };
}
type Phone = Awaited<ReturnType<typeof phone>>;

describe('passes at the gate', () => {
  const day = {} as Record<'yesterday' | 'today' | 'tomorrow', string>;
  let main: Guard; let arena: Guard; let closed: Guard; let other: Guard;
  let current: string; let later: string;
  interface Guard { api: Api; group: string; gate: string; device: { id: string; credential: string } }

  /** A gate with its own guard on shift, and a registered scanner. */
  async function gate(categories: string[]): Promise<Guard> {
    const id = (await u.dosh.post('/gates').send({ name: `Test gate ${randomUUID().slice(0, 6)}`, categories }).expect(201)).body.id;
    await u.dosh.patch(`/gates/${id}`).send({ status: 'open' }).expect(204);
    const group = (await u.dosh.post(`/gates/${id}/scanner-groups`).send({ name: 'A' }).expect(201)).body.id;
    const email = `${randomUUID()}@atmos.example`;
    const guardId = (await one(`INSERT INTO users (role_key, email, password_hash, full_name, initials) SELECT 'guard', $1, password_hash, 'Test Guard', 'TG' FROM users WHERE email = 'guard@atmos.example' RETURNING id`, [email])).id;
    await u.dosh.post('/guard-assignments').send({ guardId, scannerGroupId: group, from: hours(-1), to: hours(5) }).expect(201);
    const api = await login(email);
    return { api, group, gate: id, device: (await api.post('/guard/scanner').send({ name: 'Phone' }).expect(201)).body };
  }
  const window = (gateId: string, festDayId: string, from: number, to: number, eventId?: string) =>
    u.dosh.post('/entry-windows').send({ gateId, festDayId, from: hours(from), to: hours(to), ...(eventId && { eventId }) }).expect(201);
  const scan = async (g: Guard, code: string, scanId = randomUUID()) => (await g.api.post('/guard/scans')
    .send({ scanId, deviceId: g.device.id, credential: g.device.credential, scannerGroupId: g.group, code }).expect(200)).body;
  const passes = async (who: Api) => (await who.get('/me/passes').expect(200)).body as any[];
  const activate = async (who: Api, passId: string, on: Phone, move = false) => (await who.post(`/me/passes/${passId}/activate`).send({ publicKey: on.publicKey, move }).expect(200)).body.credential as string;
  /** An attendee with today's campus pass open on their phone. */
  async function holder(who: Api, pick = (p: any) => p.day === 'Today' && !p.event) {
    const on = await phone();
    const pass = (await passes(who)).find(pick);
    const credential = await activate(who, pass.id, on);
    return { who, on, pass, credential, code: (at = nowSeconds()) => makeToken(credential, on.key, at) };
  }
  const student = async () => holder(await person('student'));
  const refused = (reason: string) => ({ accepted: false, reason });

  beforeAll(async () => {
    day.yesterday = await insert(pool, 'fest_days', { label: 'Yesterday', starts_at: hours(-30), ends_at: hours(-7) });
    day.today = await insert(pool, 'fest_days', { label: 'Today', starts_at: hours(-6), ends_at: hours(6) });
    day.tomorrow = await insert(pool, 'fest_days', { label: 'Tomorrow', starts_at: hours(7), ends_at: hours(30) });
    current = await show(hours(-0.5), hours(2));
    later = await show(hours(3), hours(5));
    for (const id of [current, later]) await quota(id, 5000, 1000, 500).expect(204);
    const everyone = ['student', 'silver', 'gold', 'performer', 'artist', 'vip', 'visitor'];
    [main, arena, closed, other] = [await gate(everyone), await gate(everyone), await gate(everyone), await gate(['vip'])] as [Guard, Guard, Guard, Guard];
    await window(main.gate, day.today, -5, 5);
    await window(main.gate, day.tomorrow, 8, 12);
    await window(other.gate, day.today, -5, 5);
    await window(arena.gate, day.today, -1, 2, current);
    await window(arena.gate, day.today, 2.5, 5, later);
    await u.dosh.patch(`/gates/${closed.gate}`).send({ status: 'closed' }).expect(204);
    await window(closed.gate, day.today, -5, 5);
  });

  it('exist separately for each fest day, and admit once', async () => {
    const s = await student();
    const mine = await passes(s.who);
    const days = mine.filter((p) => ['Today', 'Tomorrow'].includes(p.day));
    expect(days.map((p) => p.day)).toEqual(['Today', 'Tomorrow']);
    expect(days[0].id).not.toBe(days[1].id);
    const ok = await scan(main, await s.code());
    expect(ok).toMatchObject({ accepted: true, reason: null, category: 'student', initials: 'ZQ', entries: 1, maxEntries: 1 });
    expect(await scan(main, await s.code())).toMatchObject(refused('entry_limit'));
    // Using today's pass does not touch tomorrow's.
    const next = await holder(s.who, (p) => p.day === 'Tomorrow');
    expect(await scan(main, await next.code())).toMatchObject(refused('wrong_day'));
  });

  it('show a guard the category and initials, and nothing else about the person', async () => {
    const s = await student();
    const text = JSON.stringify(await scan(main, await s.code()));
    for (const secret of [s.who.id, s.who.email, 'Zebulon', 'Quixote', s.pass.id]) expect(text).not.toContain(secret);
    const station = (await main.api.get('/guard/station').expect(200)).body;
    expect(Object.keys(station).sort()).toEqual(['keys', 'serverTime', 'shifts']);
    expect(JSON.stringify(station)).not.toContain(config.PASS_SIGNING_KEY);
    expect(station.keys.every((k: any) => k.publicKey.length === 43 && Object.keys(k).length === 2)).toBe(true);
    // The code itself carries no personal details either.
    const raw = Buffer.from((await s.code()).split('.')[1]!, 'base64url').toString('latin1');
    for (const secret of ['Zebulon', 'Quixote', s.who.email]) expect(raw).not.toContain(secret);
  });

  it('refuse forged, altered and unknown codes', async () => {
    const s = await student();
    const forger = createSigner({ PASS_SIGNING_KEY: newKey(), PASS_KEY_VERSION: 1 })!;
    const real = await checkToken(await s.code(), new Map((await main.api.get('/guard/station')).body.keys.map((k: any) => [k.version, k.publicKey])), nowSeconds());
    if (real.problem) throw new Error(real.problem);
    // The right contents, signed with someone else's key.
    expect(await scan(main, await makeToken(forger.issue(real.certificate), s.on.key, nowSeconds()))).toMatchObject({ ...refused('bad_signature'), initials: null, category: null });
    const future = createSigner({ PASS_SIGNING_KEY: newKey(), PASS_KEY_VERSION: 77 })!;
    expect(await scan(main, await makeToken(future.issue(real.certificate), s.on.key, nowSeconds()))).toMatchObject(refused('unknown_key'));
    // Another phone cannot use a copied certificate, and nobody can change the time on a code.
    expect(await scan(main, await makeToken(s.credential, (await phone()).key, nowSeconds()))).toMatchObject(refused('bad_signature'));
    const parts = (await s.code(nowSeconds() - 600)).split('.');
    parts[3] = Math.floor(nowSeconds()).toString(36);
    expect(await scan(main, parts.join('.'))).toMatchObject(refused('bad_signature'));
    // One changed bit in the certificate, for example to become Gold.
    const cert = Buffer.from(parts[1]!, 'base64url'); cert[7] = 2;
    expect(await scan(main, [parts[0], cert.toString('base64url'), ...parts.slice(2)].join('.'))).toMatchObject(refused('bad_signature'));
    for (const junk of ['hello', 'ATM1.a.b.c.d', 'ATM1....', '😀', '', 'x'.repeat(3999)]) expect(await scan(main, junk)).toMatchObject(refused('malformed'));
    // Genuinely signed, but the pass does not exist.
    const signer = createSigner(config)!;
    expect(await scan(main, await makeToken(signer.issue({ ...real.certificate, passId: randomUUID() }), s.on.key, nowSeconds()))).toMatchObject(refused('not_on_list'));
    expect(await scan(main, await s.code())).toMatchObject({ accepted: true }); // the real one still works
  });

  it('go stale: a screenshot works only within its short window, and only once', async () => {
    const s = await student();
    expect(await scan(main, await s.code(nowSeconds() - 61))).toMatchObject(refused('token_expired'));
    expect(await scan(main, await s.code(nowSeconds() + 60))).toMatchObject(refused('token_expired'));
    const screenshot = await s.code(nowSeconds() - 30);
    expect(await scan(main, screenshot)).toMatchObject({ accepted: true }); // the documented limit
    expect(await scan(main, screenshot)).toMatchObject(refused('entry_limit'));
  });

  it('stop at once when revoked, and only the newest codes work after reinstating', async () => {
    const s = await student();
    await u.admin.post(`/passes/${s.pass.id}/revoke`).send({ reason: 'Reported stolen' }).expect(204);
    expect(await scan(main, await s.code())).toMatchObject(refused('revoked'));
    await s.who.post(`/me/passes/${s.pass.id}/activate`).send({ publicKey: s.on.publicKey }).expect(422);
    // It is not quietly replaced.
    expect((await passes(s.who)).filter((p) => p.day === 'Today' && !p.event)).toMatchObject([{ id: s.pass.id, status: 'revoked', revokedReason: 'Reported stolen' }]);
    await u.admin.post(`/passes/${s.pass.id}/reinstate`).expect(204);
    expect(await scan(main, await s.code())).toMatchObject(refused('superseded'));
    const again = await activate(s.who, s.pass.id, s.on);
    expect(await scan(main, await makeToken(again, s.on.key, nowSeconds()))).toMatchObject({ accepted: true });
  });

  it('stop for a suspended account and for a refunded ticket, before any pass is reissued', async () => {
    const s = await student();
    await pool.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [s.who.id]);
    expect(await scan(main, await s.code())).toMatchObject(refused('revoked'));
    const guest = await person('guest');
    await buy(guest, 'silver');
    const g = await holder(guest);
    await u.dope.post(`/tickets/${(await myTickets(guest)).tickets[0].id}/refund`).send({ reason: 'Asked at the desk' }).expect(200);
    expect(await scan(main, await g.code())).toMatchObject(refused('revoked'));
  });

  it('move to a new phone and leave the old one useless', async () => {
    const s = await student();
    const replacement = await phone();
    // Never by accident: a background refresh on the other phone must not take it.
    await s.who.post(`/me/passes/${s.pass.id}/activate`).send({ publicKey: replacement.publicKey }).expect(409);
    const credential = await activate(s.who, s.pass.id, replacement, true);
    expect(await scan(main, await s.code())).toMatchObject(refused('superseded'));
    expect(await activate(s.who, s.pass.id, replacement)).toBe(credential); // same phone, same revision
    expect(await scan(main, await makeToken(credential, replacement.key, nowSeconds()))).toMatchObject({ accepted: true });
  });

  it('refuse another day and an expired pass', async () => {
    const who = await person('student');
    const on = await phone();
    const signer = createSigner(config)!;
    const issue = async (festDayId: string, eventId: string | null, from: number, to: number, claim: string | null) => {
      const id = await insert(pool, 'passes', { fest_day_id: festDayId, event_id: eventId, owner_id: who.id, claim_id: claim, category: 'student', valid_from: hours(from), valid_until: hours(to),
        entry_policy_id: (await one(`SELECT id FROM entry_policies WHERE name = 'Single entry'`)).id });
      return makeToken(signer.issue({ passId: id, revision: 1, category: 'student', festDayId, eventId, validFrom: Math.floor(nowSeconds() + from * 3600), validUntil: Math.floor(nowSeconds() + to * 3600),
        deviceKey: Buffer.from(on.publicKey, 'base64url') }), on.key, nowSeconds());
    };
    expect(await scan(main, await issue(day.yesterday, null, -30, -7, null))).toMatchObject(refused('wrong_day'));
    const over = await show(hours(-4), hours(-1));
    await quota(over, 5000, 1000, 5).expect(204);
    const claim = await insert(pool, 'proshow_claims', { event_id: over, user_id: who.id });
    expect(await scan(main, await issue(day.today, over, -6, -1, claim))).toMatchObject(refused('pass_expired'));
  });

  it('admit to one pro-show only: Gold yes, Silver no, students only with a claim', async () => {
    const [gold, silver] = [await person('guest'), await person('guest')];
    await buy(gold, 'gold'); await buy(silver, 'silver');
    const title = (await one('SELECT title FROM events WHERE id = $1', [current])).title;
    const laterTitle = (await one('SELECT title FROM events WHERE id = $1', [later])).title;
    const now = await holder(gold, (p) => p.event === title);
    const next = await holder(gold, (p) => p.event === laterTitle);
    const campus = await holder(gold);
    expect(await scan(arena, await next.code())).toMatchObject(refused('wrong_event')); // the arena is admitting to the other show
    expect(await scan(arena, await campus.code())).toMatchObject(refused('wrong_event'));
    expect(await scan(main, await now.code())).toMatchObject(refused('wrong_event')); // a show pass is not campus entry
    expect(await scan(arena, await now.code())).toMatchObject({ accepted: true, category: 'gold', event: title });
    expect(await scan(arena, await now.code())).toMatchObject(refused('entry_limit'));
    expect(await scan(main, await campus.code())).toMatchObject({ accepted: true, category: 'gold' });
    expect((await passes(silver)).some((p) => p.event)).toBe(false);
    expect(await scan(arena, await (await holder(silver)).code())).toMatchObject(refused('wrong_event'));

    const s = await person('student');
    expect((await passes(s)).some((p) => p.event)).toBe(false);
    await s.post(`/events/${current}/claim`).expect(201);
    const claimed = await holder(s, (p) => p.event === title);
    expect(await scan(arena, await claimed.code())).toMatchObject({ accepted: true, category: 'student' });
    await s.delete(`/events/${current}/claim`).expect(422); // already used
  });

  it('are refused at a closed gate, a gate for others, and a gate the pass is not limited to', async () => {
    const s = await student();
    expect(await scan(closed, await s.code())).toMatchObject(refused('gate_closed'));
    expect(await scan(other, await s.code())).toMatchObject(refused('wrong_gate')); // VIP only
    await u.admin.put(`/passes/${s.pass.id}/scanner-groups`).send({ scannerGroupIds: [other.group] }).expect(204);
    expect(await scan(main, await s.code())).toMatchObject(refused('wrong_gate'));
    await u.admin.put(`/passes/${s.pass.id}/scanner-groups`).send({ scannerGroupIds: [main.group] }).expect(204);
    expect(await scan(main, await s.code())).toMatchObject({ accepted: true });
    const idle = await gate(['student']);
    expect(await scan(idle, await (await student()).code())).toMatchObject(refused('wrong_gate')); // open, but no window here
    await window(idle.gate, day.today, 3, 5);
    expect(await scan(idle, await (await student()).code())).toMatchObject(refused('outside_hours'));
  });

  it('allow re-entry only when DOSH sets it, up to its limit and gap', async () => {
    const s = await student();
    expect(await scan(main, await s.code())).toMatchObject({ accepted: true });
    const { body: policy } = await u.dosh.post('/entry-policies').send({ name: `Re-entry ${randomUUID().slice(0, 6)}`, maxEntries: 3, reentryAllowed: true, minGapMinutes: 30 }).expect(201);
    const rule = { eventId: null, category: 'student', policyId: policy.id };
    await u.admin.put('/entry-rules').send(rule).expect(403);
    await u.dope.put('/entry-rules').send(rule).expect(403);
    await u.dosh.put('/entry-rules').send(rule).expect(204);
    try {
      expect(await scan(main, await s.code())).toMatchObject(refused('too_soon'));
      // Move the recorded entries back, as if time had passed. History cannot be edited by the app, so a second pass is given an old entry.
      const t = await student();
      const past = (minutes: number) => pool.query(`INSERT INTO scan_records (scan_id, presented_pass_id, pass_id, device_id, guard_id, scanner_group_id, accepted, captured_offline, scanned_at)
        VALUES ($1, $2, $2, $3, $4, $5, true, false, now() - make_interval(mins => $6))`, [randomUUID(), t.pass.id, main.device.id, main.api.id, main.group, minutes]);
      await past(90);
      await past(45);
      expect(await scan(main, await t.code())).toMatchObject({ accepted: true, entries: 3, maxEntries: 3 });
      expect(await scan(main, await t.code())).toMatchObject(refused('entry_limit'));
      // A campus rule does not loosen a pro-show pass.
      const show = await person('student');
      await show.post(`/events/${current}/claim`).expect(201);
      expect((await passes(show)).find((p) => p.event).maxEntries).toBe(1);
    } finally { await u.dosh.put('/entry-rules').send({ ...rule, policyId: null }).expect(204); }
    expect(await scan(main, await s.code())).toMatchObject(refused('entry_limit'));
  });

  it('never let one code in twice, even when re-entry has no gap', async () => {
    const { body: policy } = await u.dosh.post('/entry-policies').send({ name: `Free ${randomUUID().slice(0, 6)}`, maxEntries: 5, reentryAllowed: true, minGapMinutes: 0 }).expect(201);
    await u.dosh.put('/entry-rules').send({ eventId: null, category: 'student', policyId: policy.id }).expect(204);
    try {
      const s = await student();
      const code = await s.code();
      expect(await scan(main, code)).toMatchObject({ accepted: true });
      expect(await scan(main, code)).toMatchObject(refused('too_soon'));
    } finally { await u.dosh.put('/entry-rules').send({ eventId: null, category: 'student', policyId: null }).expect(204); }
  });

  it('let exactly one of several simultaneous scans in, and count a resent scan once', async () => {
    const s = await student();
    const code = await s.code();
    const results = await Promise.all(Array.from({ length: 6 }, () => scan(main, code)));
    expect(results.filter((r) => r.accepted)).toHaveLength(1);
    const t = await student();
    const id = randomUUID(); const once = await t.code();
    const same = await Promise.all([scan(main, once, id), scan(main, once, id), scan(main, once, id)]);
    expect(same.every((r) => r.accepted && r.entries === 1)).toBe(true);
    await arena.api.post('/guard/scans').send({ scanId: id, deviceId: arena.device.id, credential: arena.device.credential, scannerGroupId: arena.group, code: once }).expect(409);
  });

  it('are scanned only from a registered phone, by the guard on shift there', async () => {
    const s = await student();
    const body = { scanId: randomUUID(), deviceId: main.device.id, credential: main.device.credential, scannerGroupId: main.group, code: await s.code() };
    await main.api.post('/guard/scans').send({ ...body, credential: 'wrong' }).expect(403);
    await main.api.post('/guard/scans').send({ ...body, scannerGroupId: arena.group }).expect(403);
    await arena.api.post('/guard/scans').send(body).expect(403); // somebody else's phone
    const spare = await gate(['student']);
    await window(spare.gate, day.today, -5, 5);
    await u.dosh.post(`/scanner-devices/${spare.device.id}/revoke`).expect(204);
    await spare.api.post('/guard/scans').send({ ...body, deviceId: spare.device.id, credential: spare.device.credential, scannerGroupId: spare.group }).expect(403);
    expect((await one('SELECT count(*)::int AS n FROM scan_records WHERE pass_id = $1', [s.pass.id])).n).toBe(0);
  });

  describe('for invited guests', () => {
    const invite = async (email: string, extra = {}) => (await u.admin.post('/invitations').send({ name: 'Zebulon Quixote', email, category: 'artist', dayIds: [day.today], needsAccommodation: false, ...extra }).expect(201)).body as { id: string; link: string };
    it('follow the invitation: its days, its one show, its owner', async () => {
      const guest = await person('guest'); const stranger = await person('guest');
      const { id, link } = await invite(guest.email.toUpperCase(), { eventId: current, needsAccommodation: true, note: 'Arrives late' });
      await stranger.get(link).expect(403);
      await stranger.post(link).expect(403);
      expect((await guest.get(link).expect(200)).body).toMatchObject({ category: 'artist', days: ['Today'], accepted: false, needsAccommodation: true });
      await guest.post(link).expect(204);
      await guest.post(link).expect(204); // pressing twice is harmless
      const title = (await one('SELECT title FROM events WHERE id = $1', [current])).title;
      expect((await passes(guest)).map((p) => [p.day, p.event, p.category])).toEqual([['Today', null, 'artist'], ['Today', title, 'artist']]);
      expect((await guest.get(`/events/${current}`)).body.eligible).toBe(true);
      expect((await guest.get(`/events/${later}`)).body.eligible).toBe(false);
      expect(await scan(arena, await (await holder(guest, (p) => p.event)).code())).toMatchObject({ accepted: true, category: 'artist' });
      expect((await u.admin.get('/accommodation/guests')).body.find((g: any) => g.id === guest.id)).toMatchObject({ needsRoom: true, hasRoom: false, note: 'Arrives late' });
      const campus = await holder(guest);
      await u.admin.post(`/invitations/${id}/revoke`).expect(204);
      expect(await scan(main, await campus.code())).toMatchObject(refused('revoked'));
      expect(await passes(guest)).toEqual([]);
      await guest.post(link).expect(422);
    });
    it('are refused when expired, past the venue limit, or without the day of the show', async () => {
      const guest = await person('guest');
      const { id, link } = await invite(guest.email);
      await pool.query(`UPDATE guest_invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [id]);
      await guest.post(link).expect(422);
      await guest.get('/invite/not-a-real-token-at-all-000').expect(404);
      const tiny = await show(hours(8), hours(9));
      const gold = await sold('gold');
      await quota(tiny, gold + 1, gold, 0).expect(204);
      const body = { name: 'A B', email: guest.email, category: 'vip', dayIds: [day.tomorrow], eventId: tiny, needsAccommodation: false };
      await u.admin.post('/invitations').send({ ...body, dayIds: [day.today] }).expect(422);
      await u.admin.post('/invitations').send(body).expect(201);
      await u.admin.post('/invitations').send(body).expect(422);
      await quota(tiny, gold + 1, gold, 1).expect(422);
    });
  });

  describe('without a connection', () => {
    interface Copy { signed: any; list: GateList; keys: Map<number, string>; entries: Map<string, number[]> }
    const askList = (g: Guard, device = g.device, group = g.group) => g.api.post('/guard/list').send({ deviceId: device.id, credential: device.credential, scannerGroupId: group });
    /** What a guard's phone does: keep a list, then judge with no server. */
    async function download(g: Guard): Promise<Copy> {
      const { body } = await askList(g).expect(200);
      const keys = new Map<number, string>(body.keys.map((k: any) => [k.version, k.publicKey]));
      const list = await openList(body, keys);
      if (!list) throw new Error('The list did not verify');
      return { signed: body, list, keys, entries: new Map() };
    }
    async function offline(copy: Copy, code: string, at = nowSeconds()) {
      const check = await checkToken(code, copy.keys, at);
      if (check.problem) return { accepted: false, reason: check.problem, windowId: null };
      const id = check.certificate.passId;
      const here = copy.entries.get(id) ?? [];
      const v = judgeByList(check.certificate, copy.list, copy.list.passes.find((p) => p[0] === id), here, at);
      if (v.accepted) copy.entries.set(id, [...here, at]);
      return v;
    }
    const record = (g: Guard, copy: Copy, code: string, v: { accepted: boolean; reason: ScanReason | null; windowId: string | null }, at = nowSeconds(), extra = {}) =>
      ({ scanId: randomUUID() as string, scannerGroupId: g.group, listId: copy.list.id as string | null, windowId: v.windowId, code, accepted: v.accepted, reason: v.reason, scannedAt: new Date(at * 1000).toISOString(), ...extra });
    const sync = (g: Guard, scans: unknown[], device = g.device) => g.api.post('/guard/scans/sync').send({ deviceId: device.id, credential: device.credential, scans });
    const outcomes = async (g: Guard, scans: unknown[], device = g.device) => (await sync(g, scans, device).expect(200)).body.results.map((r: any) => r.outcome) as string[];
    const entered = async (passId: string) => (await one('SELECT count(*)::int AS n FROM scan_records WHERE pass_id = $1 AND accepted', [passId])).n as number;
    const conflicts = async (passId: string) => (await pool.query('SELECT * FROM scan_conflicts WHERE pass_id = $1', [passId])).rows;
    const campus = async () => { const g = await gate(['student', 'silver', 'gold']); await window(g.gate, day.today, -5, 5); return g; };
    const freshDevice = async (g: Guard) => (await g.api.post('/guard/scanner').send({ name: 'Phone' }).expect(201)).body as Guard['device'];

    it('reaches the same decision as the server, for every kind of code', async () => {
      const [ok, repeat, revoked, moved, pinned, forShow] = await Promise.all(Array.from({ length: 6 }, student)) as [any, any, any, any, any, any];
      const next = await holder(ok.who, (p) => p.day === 'Tomorrow');
      expect(await scan(main, await repeat.code())).toMatchObject({ accepted: true });
      await u.admin.post(`/passes/${revoked.pass.id}/revoke`).send({ reason: 'Reported stolen' }).expect(204);
      await activate(moved.who, moved.pass.id, await phone(), true);
      await u.admin.put(`/passes/${pinned.pass.id}/scanner-groups`).send({ scannerGroupIds: [other.group] }).expect(204);
      await forShow.who.post(`/events/${current}/claim`).expect(201);
      const title = (await one('SELECT title FROM events WHERE id = $1', [current])).title;
      const showPass = await holder(forShow.who, (p) => p.event === title);
      const forged = await makeToken(createSigner({ PASS_SIGNING_KEY: newKey(), PASS_KEY_VERSION: 1 })!.issue((await checkToken(await ok.code(), (await download(main)).keys, nowSeconds())).certificate!), ok.on.key, nowSeconds());
      const seen = new Set<string>();
      // Another phone than the one that scanned `repeat`, so the entry count comes from the list.
      for (const g of [main, arena, closed, other]) {
        const registered = await freshDevice(g);
        const copy = await download({ ...g, device: registered });
        const cases: Record<string, string> = { ok: await ok.code(), repeat: await repeat.code(), revoked: await revoked.code(), moved: await moved.code(), pinned: await pinned.code(),
          next: await next.code(), show: await showPass.code(), old: await ok.code(nowSeconds() - 90), early: await ok.code(nowSeconds() + 90), forged, junk: 'hello' };
        for (const [name, code] of Object.entries(cases)) {
          const phoneSays = await offline(copy, code);
          const server = await scan({ ...g, device: registered }, code);
          expect([name, phoneSays.accepted]).toEqual([name, server.accepted]);
          // A phone does not hold passes meant for other gates, so it cannot say that one of those was also replaced. It still refuses.
          const listed = copy.list.passes.some((p) => p[0] === moved.pass.id);
          if (name !== 'moved' || listed) expect([name, phoneSays.reason]).toEqual([name, server.reason]);
          seen.add(server.reason ?? 'accepted');
        }
      }
      expect([...seen].sort()).toEqual(['accepted', 'bad_signature', 'entry_limit', 'gate_closed', 'malformed', 'revoked', 'superseded', 'token_expired', 'wrong_day', 'wrong_event', 'wrong_gate']);
    });

    it('uses a list that is signed, says nothing personal, and cannot be altered', async () => {
      const s = await student();
      const copy = await download(main);
      const row = copy.list.passes.find((p) => p[0] === s.pass.id)!;
      expect(row).toEqual([s.pass.id, 1, 'ZQ', 0, 1, 0, 0, 0]);
      for (const secret of [s.who.id, s.who.email, 'Zebulon', 'Quixote', config.PASS_SIGNING_KEY]) expect(JSON.stringify(copy.signed)).not.toContain(secret);
      expect(await openList({ ...copy.signed, list: copy.signed.list.replace(s.pass.id, randomUUID()) }, copy.keys)).toBeNull();
      expect(await openList({ ...copy.signed, keyVersion: 99 }, copy.keys)).toBeNull();
      expect(copy.list.expiresAt).toBeLessThanOrEqual(copy.list.shift.to);
      expect((await download(main)).list.version).toBe(copy.list.version + 1);
      expect((await Promise.all([askList(main), askList(main), askList(main)])).map((r) => r.status)).toEqual([200, 200, 200]);
      // Only for the guard's own gate, on the guard's own phone.
      await askList(main, main.device, arena.group).expect(403);
      await askList(arena, main.device).expect(403);
    });

    it('sends a genuine pass that is missing from the list to the help counter, and admits nobody once the list has ended', async () => {
      const copy = await download(main);
      const s = await student(); // registered after the download
      const code = await s.code();
      expect(await offline(copy, code)).toMatchObject(refused('not_on_list'));
      const fresh = await download(main);
      const end = fresh.list.expiresAt;
      expect(await offline(fresh, await s.code(end + 1), end + 1)).toMatchObject(refused('no_list'));
      expect(await offline(fresh, await s.code(fresh.list.madeAt - 60), fresh.list.madeAt - 60)).toMatchObject(refused('no_list')); // the clock was turned back
      expect(await offline(fresh, code)).toMatchObject({ accepted: true });
    });

    it('refuses a repeat on the same phone, and later lets one in only as the re-entry rule allows', async () => {
      const s = await student();
      const copy = await download(main);
      const code = await s.code();
      expect(await offline(copy, code)).toMatchObject({ accepted: true });
      expect(await offline(copy, code)).toMatchObject(refused('entry_limit'));
      const row = copy.list.passes.find((p) => p[0] === s.pass.id)!;
      row[4] = 2; row[5] = 10; // as if DOSH allowed a second entry after ten minutes
      const at = nowSeconds();
      expect(await offline(copy, await s.code(at + 300), at + 300)).toMatchObject(refused('too_soon'));
      expect(await offline(copy, await s.code(at + 700), at + 700)).toMatchObject({ accepted: true, entries: 2 });
      expect(await offline(copy, await s.code(at + 1500), at + 1500)).toMatchObject(refused('entry_limit'));
    });

    it('syncs each scan once, however often and however many times at once it is sent', async () => {
      const g = await campus();
      const [s, t] = [await student(), await student()];
      const copy = await download(g);
      const [a, b] = [await s.code(), await t.code(nowSeconds() - 200)];
      const batch = [record(g, copy, a, await offline(copy, a)), record(g, copy, a, await offline(copy, a)), record(g, copy, b, await offline(copy, b))];
      expect(batch.map((r) => r.reason)).toEqual([null, 'entry_limit', 'token_expired']);
      const all = (await Promise.all([outcomes(g, batch), outcomes(g, batch), outcomes(g, batch)])).flat();
      expect(all.filter((o) => o === 'created')).toHaveLength(3);
      expect(all.filter((o) => o === 'duplicate')).toHaveLength(6);
      expect(await outcomes(g, batch)).toEqual(['duplicate', 'duplicate', 'duplicate']);
      expect(await entered(s.pass.id)).toBe(1);
      expect(await conflicts(s.pass.id)).toEqual([]);
      expect(await scan(main, await s.code())).toMatchObject(refused('entry_limit')); // the server now knows
      expect(await one('SELECT captured_offline, manifest_id FROM scan_records WHERE scan_id = $1', [batch[0]!.scanId])).toEqual({ captured_offline: true, manifest_id: copy.list.id });
    });

    it('flags one pass admitted by two offline phones, once, for DOSH and Super Admin to review', async () => {
      const [g, h] = [await campus(), await campus()];
      const s = await student();
      const [one1, two] = [await download(g), await download(h)];
      const code = await s.code();
      const first = record(g, one1, code, await offline(one1, code));
      const second = record(h, two, code, await offline(two, code), nowSeconds() + 2);
      expect([first.accepted, second.accepted]).toEqual([true, true]); // neither could have known
      const before = (await u.dosh.get('/notifications').expect(200)).body;
      // The later entry arrives first; the flag still puts them in the order they happened.
      const both = await Promise.all([outcomes(h, [second]), outcomes(g, [first])]);
      expect(both.flat()).toEqual(['created', 'created']);
      await outcomes(g, [first]); await outcomes(h, [second]);
      expect(await entered(s.pass.id)).toBe(2); // both people did go in: history keeps both
      expect(await conflicts(s.pass.id)).toMatchObject([{ kind: 'duplicate', first_scan_id: first.scanId, second_scan_id: second.scanId, status: 'open' }]);
      expect(JSON.stringify((await u.dosh.get('/notifications')).body).split('needs review').length).toBeGreaterThan(JSON.stringify(before).split('needs review').length);

      const [id] = (await conflicts(s.pass.id)).map((c) => c.id);
      const seen = (await u.dosh.get('/scan-conflicts').expect(200)).body.find((c: any) => c.id === id);
      expect(seen).toMatchObject({ kind: 'duplicate', category: 'student', initials: 'ZQ', maxEntries: 1, first: { offline: true }, second: { offline: true } });
      expect(seen.first.gate).not.toBe(seen.second.gate);
      for (const secret of [s.who.email, 'Zebulon', s.pass.id]) expect(JSON.stringify(seen)).not.toContain(secret);
      const openAlert = () => one(`SELECT count(*)::int AS n FROM alerts WHERE dedupe_key = $1 AND resolved_at IS NULL`, [`conflict:${id}`]);
      expect((await openAlert()).n).toBe(1);
      await g.api.get('/scan-conflicts').expect(403);
      await u.dope.post(`/scan-conflicts/${id}/resolve`).send({ reason: 'x' }).expect(403);
      await u.dosh.post(`/scan-conflicts/${id}/resolve`).send({ reason: '' }).expect(400);
      await u.admin.post(`/scan-conflicts/${id}/resolve`).send({ reason: 'Shared screenshot. Spoke to the student' }).expect(204);
      await u.dosh.post(`/scan-conflicts/${id}/resolve`).send({ reason: 'again' }).expect(404);
      expect((await openAlert()).n).toBe(0);
    });

    it('flags an offline entry that clashes with an online one, and one made after the pass was withdrawn', async () => {
      const g = await campus();
      const [s, t, v] = [await student(), await student(), await student()];
      const copy = await download(g);
      expect(await scan(main, await s.code())).toMatchObject({ accepted: true });
      await u.admin.post(`/passes/${t.pass.id}/revoke`).send({ reason: 'Reported stolen' }).expect(204);
      const batch = [];
      for (const x of [s, t]) { const code = await x.code(); batch.push(record(g, copy, code, await offline(copy, code))); }
      expect(await outcomes(g, batch)).toEqual(['created', 'created']);
      expect(await conflicts(s.pass.id)).toMatchObject([{ kind: 'duplicate', second_scan_id: batch[0]!.scanId }]);
      expect(await conflicts(t.pass.id)).toMatchObject([{ kind: 'withdrawn', first_scan_id: null, second_scan_id: batch[1]!.scanId }]);

      // The server refused this scan, its answer was lost, and the phone admitted the person.
      const code = await v.code();
      const lost = record(g, copy, code, await offline(copy, code));
      await u.admin.post(`/passes/${v.pass.id}/revoke`).send({ reason: 'Reported stolen' }).expect(204);
      expect(await scan(g, code, lost.scanId as any)).toMatchObject(refused('revoked'));
      expect([await outcomes(g, [lost]), await outcomes(g, [lost])]).toEqual([['duplicate'], ['duplicate']]);
      expect(await conflicts(v.pass.id)).toMatchObject([{ kind: 'overruled', second_scan_id: lost.scanId }]);
    });

    it('rejects invented entries one by one, without holding up the good ones', async () => {
      const g = await campus();
      const s = await student();
      const copy = await download(g);
      const code = await s.code();
      const good = record(g, copy, code, await offline(copy, code));
      const claim = (extra: object) => ({ ...good, scanId: randomUUID(), ...extra });
      const { body } = await sync(g, [
        claim({ code: 'hello' }), claim({ code: await s.code(nowSeconds() - 600) }), claim({ listId: null }), claim({ listId: randomUUID() }), claim({ scannerGroupId: main.group }),
        claim({ scannedAt: hours(1) }), claim({ scannedAt: hours(-2) }), good]).expect(200);
      expect(body.results.map((r: any) => r.outcome)).toEqual([...Array(7).fill('rejected'), 'created']);
      expect(body.results.slice(0, 7).every((r: any) => r.message.length > 10)).toBe(true);
      expect(await entered(s.pass.id)).toBe(1);
      await sync(g, [{ ...good, reason: 'revoked' }]).expect(400); // admitted and refused at once
      // Another phone cannot claim or repeat it, and a phone that was switched off cannot send at all.
      const spare = await freshDevice(g);
      expect(await outcomes(g, [good], spare)).toEqual(['rejected']);
      await sync(main, [good], g.device).expect(403);
      await u.dosh.post(`/scanner-devices/${spare.id}/revoke`).expect(204);
      await sync(g, [claim({})], spare).expect(403);
      await askList(g, spare).expect(403);
    });
  });

  it('survive a key change, and stop when the old key is revoked', async () => {
    const s = await student();
    await expect(createSigner({ PASS_SIGNING_KEY: newKey(), PASS_KEY_VERSION: 1 })!.register(db)).rejects.toThrow(/Raise it by one/);
    const next = createSigner({ PASS_SIGNING_KEY: newKey(), PASS_KEY_VERSION: 2 })!;
    await u.admin.post('/signing-keys/1/revoke').expect(422); // still in use
    await next.register(db);
    expect(await scan(main, await s.code())).toMatchObject({ accepted: true });
    const t = await student(); // signed by the old key, which is still trusted
    await u.admin.post('/signing-keys/1/revoke').expect(204);
    expect(await scan(main, await t.code())).toMatchObject(refused('unknown_key'));
  });
});
