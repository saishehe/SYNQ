import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
import { pino } from 'pino';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { readMigrations } from '../src/db/migrate.ts';
import { allRoutes } from '../src/modules/index.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { appPool, createWallet, insert, lookup, token as randomToken, transfer } from './helpers.ts';

const log = pino({ level: 'silent' });
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars', RATE_LIMIT_PER_MINUTE: '100000' });
const pool = appPool();
const db = createDatabase(pool);
const migrations = (await readMigrations()).map((m) => m.name);

// A real server, so HTTP and live connections share the same access control.
const http = createServer();
const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db, log });
const app = createApp({ config, log, pool, migrations, access: gateway.access });
http.on('request', (req, res) => { if (!req.url?.startsWith('/socket.io/')) app(req, res); });

const api = () => request(http);
const url = (path: string) => `/api/v1${path}`;
const as = (tok: string | null) => {
  const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (path: string) => {
    const r = api()[method](url(path));
    return tok ? r.set('Authorization', `Bearer ${tok}`) : r;
  };
  return { get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
};
async function login(email: string, password = DEMO_PASSWORD) {
  const res = await api().post(url('/auth/login')).send({ email, password }).expect(200);
  const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
  return { token: res.body.accessToken as string, me: res.body.me, cookie };
}
const student = (local: string) => `${local}@students.atmos.example`;
const staff = (local: string) => `${local}@atmos.example`;

async function newStudent(name = 'New Person') {
  const email = student(randomUUID().slice(0, 12));
  const res = await api().post(url('/auth/register/student'))
    .send({ email, password: 'a-long-password', fullName: name, studentId: `T${randomUUID().replaceAll('-', '').slice(0, 10)}` }).expect(201);
  return { email, id: res.body.me.id as string, token: res.body.accessToken as string };
}

const ACTORS = {
  admin: staff('admin'), student: student('student'), guest: staff('guest'), guard: staff('guard'),
  vendor: staff('vendor'), vendor2: staff('vendor2'),
  controlz: student('controlz'), dosh: student('dosh'), dosm: student('dosm'), dora: student('dora'), dope: student('dope'),
  club: student('club'), club2: student('club2'),
};
type Actor = keyof typeof ACTORS;
const tokens = {} as Record<Actor, string>;
const ids = {} as { music: string; drama: string; controlz: string; lostFoundArea: string; vendorsArea: string; auditoriumArea: string };

beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, done));
  for (const [actor, email] of Object.entries(ACTORS)) tokens[actor as Actor] = (await login(email)).token;
  ids.music = await lookup(pool, `SELECT id FROM clubs WHERE name = 'Demo Music Club'`);
  ids.drama = await lookup(pool, `SELECT id FROM clubs WHERE name = 'Demo Drama Club'`);
  ids.controlz = await lookup(pool, `SELECT id FROM departments WHERE key = 'controlz'`);
  ids.lostFoundArea = await lookup(pool, `SELECT id FROM operational_areas WHERE key = 'lost_found'`);
  ids.vendorsArea = await lookup(pool, `SELECT id FROM operational_areas WHERE key = 'vendors'`);
  ids.auditoriumArea = await lookup(pool, `SELECT id FROM operational_areas WHERE key = 'auditorium'`);
});
afterAll(async () => { await gateway.close(); await pool.end(); });

const everyone = Object.keys(ACTORS) as Actor[];
const students: Actor[] = ['student', 'controlz', 'dosh', 'dosm', 'dora', 'dope', 'club', 'club2'];
const adminOnly: Actor[] = ['admin'];
const vendors: Actor[] = ['vendor', 'vendor2'];
const signedIn = everyone;
const attendees: Actor[] = ['admin', 'guest', ...students];
const departmentActors: Actor[] = ['controlz', 'dosh', 'dosm', 'dora', 'dope'];
const teams: Actor[] = [...departmentActors, 'club', 'club2'];
const handlers: Actor[] = ['admin', ...teams];
const PUBLIC = ['POST /auth/register/student', 'POST /auth/register/guest', 'POST /auth/login', 'POST /auth/refresh', 'POST /auth/logout', 'GET /public/fest', 'GET /public/map'];
const nil = '00000000-0000-4000-8000-000000000000';

/** Who may pass the access check on each route. Written by hand, so a policy change must be made twice. */
const ACCESS: Record<string, Actor[]> = {
  'GET /me': everyone, 'PATCH /me': everyone, 'POST /me/password': everyone,
  'GET /map': everyone, 'POST /map/routes': ['admin', 'dosh'], 'DELETE /map/routes/:id': ['admin', 'dosh'],
  'GET /command-centre/snapshot': adminOnly, 'GET /command-centre/search': adminOnly,
  'GET /admin/users': adminOnly, 'PATCH /admin/users/:id/status': adminOnly,
  'POST /admin/users/:id/reset-password': adminOnly, 'POST /admin/guards': adminOnly,
  'GET /admin/vendors': adminOnly, 'POST /admin/vendors': adminOnly, 'PATCH /admin/vendors/:id': adminOnly,
  'GET /admin/departments': adminOnly, 'GET /admin/clubs': adminOnly, 'POST /admin/clubs': adminOnly,
  'GET /admin/memberships': adminOnly, 'POST /admin/memberships': adminOnly,
  'PUT /admin/memberships/:kind/:id/permissions': adminOnly, 'DELETE /admin/memberships/:kind/:id': adminOnly,
  'GET /admin/areas': adminOnly, 'PATCH /admin/areas/:id': adminOnly, 'GET /admin/audit': adminOnly,
  'GET /workflow/tasks': handlers, 'GET /workflow/tasks/:id/people': signedIn, 'POST /workflow/tasks/:id/assign': signedIn,
  'POST /workflow/tasks/:id/start': signedIn, 'POST /workflow/tasks/:id/decision': signedIn, 'PATCH /workflow/tasks/:id': adminOnly,
  'GET /workflow/instances': signedIn, 'GET /workflow/instances/:id': signedIn, 'POST /workflow/instances': adminOnly,
  'POST /workflow/instances/:id/cancel': adminOnly, 'GET /workflow/templates': adminOnly, 'POST /workflow/templates': adminOnly,
  'PUT /workflow/areas/:id/escalation': adminOnly, 'GET /command-centre/work': adminOnly,
  'GET /departments/:key/tasks': ['admin', 'controlz'], 'GET /departments/:key/tickets': ['admin', 'controlz'],
  'GET /areas/:key/tickets': adminOnly,
  'GET /clubs/:id/events': ['admin', 'club'], 'GET /clubs/:id/tickets': ['admin', 'club'],
  'GET /vendor/menu': vendors, 'POST /vendor/menu': vendors, 'PATCH /vendor/menu/:itemId': vendors, 'GET /vendor/orders': vendors,
  'GET /fest-days': signedIn,
  'GET /bulletins': signedIn,
  'GET /notifications': signedIn,
  'POST /notifications/read': signedIn,
  'POST /attachments': signedIn,
  'GET /attachments/:id': signedIn,
  'GET /helpdesk/tickets/:id': signedIn,
  'POST /helpdesk/tickets/:id/comments': signedIn,
  'PATCH /helpdesk/tickets/:id': signedIn,
  'GET /helpdesk/queue': handlers,
  'GET /helpdesk/tickets': [...attendees, ...vendors],
  'POST /helpdesk/tickets': [...attendees, ...vendors],
  'GET /events': attendees,
  'GET /events/:id': attendees,
  'GET /me/schedule': attendees,
  'PUT /me/schedule/:id': attendees,
  'DELETE /me/schedule/:id': attendees,
  'PUT /me/favourites/:kind/:id': attendees,
  'DELETE /me/favourites/:kind/:id': attendees,
  'GET /queues': attendees,
  'POST /events/:id/claim': students,
  'DELETE /events/:id/claim': students,
  'GET /spaces': ['admin', ...students],
  'GET /spaces/calendar': ['admin', ...students],
  'GET /reservations/mine': ['admin', ...students],
  'POST /reservations': ['admin', ...students],
  'POST /reservations/:id/release': ['admin', ...students],
  'GET /reservations/:id/messages': ['admin', ...students],
  'POST /reservations/:id/messages': ['admin', ...students],
  'POST /spaces': ['admin', 'controlz'],
  'PATCH /spaces/:id': ['admin', 'controlz'],
  'GET /reservations': ['admin', 'controlz'],
  'POST /reservations/assign': ['admin', 'controlz'],
  'POST /reservations/:id/decision': ['admin', 'controlz'],
  'POST /resources': ['admin', 'controlz'],
  'PATCH /resources/:id': ['admin', 'controlz'],
  'GET /resource-requests': ['admin', 'controlz'],
  'POST /resource-requests/:id/decision': ['admin', 'controlz'],
  'GET /allocations': ['admin', 'controlz'],
  'POST /allocations/:id/issue': ['admin', 'controlz'],
  'POST /allocations/:id/return': ['admin', 'controlz'],
  'POST /allocations/:id/cancel': ['admin', 'controlz'],
  'POST /resources/:id/incidents': ['admin', 'controlz'],
  'GET /resource-incidents': ['admin', 'controlz'],
  'GET /departments/:key/schedule': ['admin', 'controlz'],
  'POST /departments/:key/schedule': ['admin', 'controlz'],
  'PUT /departments/:key/schedule/:itemId': ['admin', 'controlz'],
  'DELETE /departments/:key/schedule/:itemId': ['admin', 'controlz'],
  'GET /resources': ['admin', ...teams],
  'GET /resource-requests/mine': ['admin', ...teams],
  'POST /resource-requests': ['admin', ...teams],
  'GET /resource-requests/events': ['admin', ...teams],
  'GET /clubs/:id/schedule': ['admin', 'club'],
  'POST /clubs/:id/schedule': ['admin', 'club'],
  'PUT /clubs/:id/schedule/:itemId': ['admin', 'club'],
  'DELETE /clubs/:id/schedule/:itemId': ['admin', 'club'],
  'POST /clubs/:id/events': ['admin', 'club'],
  'PUT /clubs/:id/events/:eventId': ['admin', 'club'],
  'POST /clubs/:id/events/:eventId/submit': ['admin', 'club'],
  'POST /clubs/:id/events/:eventId/cancel': ['admin', 'club'],
  'GET /gates': ['admin', 'dosh', 'dope'],
  'GET /entry-windows': ['admin', 'dosh', 'dope'],
  'GET /entry-policies': ['admin', 'dosh', 'dope'],
  'GET /guard-assignments': ['admin', 'dosh', 'dope'],
  'GET /gate-activity': ['admin', 'dosh', 'dope'],
  'POST /gates': ['admin', 'dosh'],
  'PATCH /gates/:id': ['admin', 'dosh'],
  'POST /gates/:id/scanner-groups': ['admin', 'dosh'],
  'POST /fest-days': ['admin', 'dosh'],
  'GET /entry-windows/events': ['admin', 'dosh'],
  'POST /entry-windows': ['admin', 'dosh'],
  'DELETE /entry-windows/:id': ['admin', 'dosh'],
  'GET /guards': ['admin', 'dosh'],
  'POST /guard-assignments': ['admin', 'dosh'],
  'DELETE /guard-assignments/:id': ['admin', 'dosh'],
  'POST /crowd-reports': ['admin', 'dosh'],
  'GET /emergency/targets': ['admin', 'dosh'],
  'POST /emergency': ['admin', 'dosh'],
  'POST /entry-policies': ['dosh'],
  'GET /me/wallet': [...students, 'guest'],
  'GET /pay/stalls/:code': [...students, 'guest'], 'POST /pay/quotes': [...students, 'guest'], 'GET /pay/quotes/:token': [...students, 'guest'],
  'POST /pay/quotes/:token/confirm': [...students, 'guest'], 'GET /me/payments/:id': [...students, 'guest'],
  'GET /me/orders': [...students, 'guest'], 'GET /me/receipts/:id': [...students, 'guest'],
  'GET /vendor/transactions': vendors, 'POST /vendor/quotes': vendors, 'GET /vendor/quotes/:id': vendors, 'POST /vendor/quotes/:id/cancel': vendors,
  'POST /vendor/orders/:id/status': vendors, 'POST /vendor/orders/:id/refund': vendors,
  'GET /finance/reconciliation': ['admin', 'dosm'], 'GET /finance/transactions': ['admin', 'dosm'],
  'GET /refunds': ['admin', 'dosm'], 'POST /refunds/:id/decision': ['admin', 'dosm'],
  'POST /refills/:id/reverse': ['admin', 'dosm'], 'POST /refills/:id/return': ['admin', 'dosm'],
  'GET /wallet/lookup': ['dosm'],
  'GET /shifts/current': ['dosm'],
  'POST /shifts': ['dosm'],
  'POST /shifts/:id/close': ['dosm'],
  'POST /refills': ['dosm'],
  'GET /refills': ['dosm'],
  'POST /refills/:id/resolve': ['dosm'],
  'GET /review/events': ['admin', 'dora'],
  'GET /review/schedule': ['admin', 'dora'],
  'POST /review/events/:id': ['admin', 'dora'],
  'POST /review/events/:id/publish': ['admin', 'dora'],
  'POST /review/events': ['admin', 'dora'],
  'PUT /review/events/:id': ['admin', 'dora'],
  'POST /review/events/:id/cancel': ['admin', 'dora'],
  'GET /proshows': ['admin', 'dope'],
  'POST /proshows': ['admin', 'dope'],
  'PUT /proshows/:id': ['admin', 'dope'],
  'POST /proshows/:id/publish': ['admin', 'dope'],
  'POST /proshows/:id/submit': ['admin', 'dope'],
  'POST /proshows/:id/decision': adminOnly,
  'POST /proshows/:id/cancel': ['admin', 'dope'],
  'PUT /proshows/:id/quota': ['admin', 'dope'],
  'POST /proshows/:id/performers': ['admin', 'dope'],
  'DELETE /proshows/:id/performers/:performerId': ['admin', 'dope'],
  'POST /proshows/:id/requirements': ['admin', 'dope'],
  'DELETE /proshows/:id/requirements/:requirementId': ['admin', 'dope'],
  'GET /accommodation/units': ['admin', 'dosh'],
  'POST /accommodation/units': ['admin', 'dosh'],
  'GET /accommodation/guests': ['admin', 'dosh'],
  'GET /accommodation/allocations': ['admin', 'dosh'],
  'POST /accommodation/allocations': ['admin', 'dosh'],
  'DELETE /accommodation/allocations/:id': ['admin', 'dosh'],
  'GET /admin/vendors/:id/schedule': adminOnly,
  'GET /me/stay': ['guest'],
  'GET /bulletins/history': ['admin', ...departmentActors],
  'POST /bulletins': ['admin', ...departmentActors],
  'POST /bulletins/:id/withdraw': ['admin', ...departmentActors],
  'DELETE /vendor/menu/:itemId': vendors,
  'GET /vendor/sales': vendors,
  'GET /vendor/schedule': vendors,
  'POST /vendor/schedule': vendors,
  'DELETE /vendor/schedule/:id': vendors,
  'POST /vendor/queue-reports': vendors,
  'GET /guard/assignments': ['guard'],
  'GET /ticket-types': ['guest'],
  'GET /me/tickets': ['guest'],
  'POST /ticket-orders': ['guest'],
  'POST /ticket-orders/:id/pay': ['guest'],
  'POST /me/tickets/:id/cancel': ['guest'],
  'GET /me/groups': ['guest'],
  'POST /groups': ['guest'],
  'GET /groups/:id': ['guest'],
  'POST /groups/:id/members': ['guest'],
  'POST /groups/:id/members/:memberId/approve': ['guest'],
  'DELETE /groups/:id/members/:memberId': ['guest'],
  'GET /join/:code': ['guest'],
  'POST /join/:code': ['guest'],
  'GET /invite/:token': ['guest'],
  'POST /invite/:token': ['guest'],
  'GET /me/invitations': ['guest'],
  'GET /ticket-sales': ['admin', 'dope'],
  'PATCH /ticket-types/:key': ['admin', 'dope'],
  'POST /tickets/:id/refund': ['admin', 'dope'],
  'GET /invitations': adminOnly,
  'GET /invitations/options': adminOnly,
  'POST /invitations': adminOnly,
  'POST /invitations/:id/revoke': adminOnly,
  'GET /passes': adminOnly,
  'POST /passes/:id/revoke': adminOnly,
  'POST /passes/:id/reinstate': adminOnly,
  'PUT /passes/:id/scanner-groups': adminOnly,
  'GET /signing-keys': adminOnly,
  'POST /signing-keys/:version/revoke': adminOnly,
  'GET /me/passes': [...students, 'guest'],
  'POST /me/passes/:id/activate': [...students, 'guest'],
  'GET /guard/station': ['guard'],
  'POST /guard/scanner': ['guard'],
  'POST /guard/scans': ['guard'],
  'POST /guard/list': ['guard'], 'POST /guard/scans/sync': ['guard'],
  'GET /scan-conflicts': ['admin', 'dosh'], 'POST /scan-conflicts/:id/resolve': ['admin', 'dosh'],
  'GET /entry-rules': ['admin', 'dosh', 'dope'],
  'PUT /entry-rules': ['dosh'],
  'GET /scanner-devices': ['admin', 'dosh'],
  'POST /scanner-devices/:id/revoke': ['admin', 'dosh'],
};
const concrete = (path: string) => path
  .replace('/departments/:key', '/departments/controlz').replace('/areas/:key', '/areas/lost_found')
  .replace('/clubs/:id', `/clubs/${ids.music}`).replace(':kind', 'department').replace(/:\w+/g, nil);

describe('route policies', () => {
  const routes = allRoutes({ db, config, access: gateway.access });
  const name = (r: (typeof routes)[number]) => `${r.method.toUpperCase()} ${r.path}`;

  it('are declared for every route, and every route is in the table', () => {
    expect(routes.filter((r) => r.policy.kind === 'public').map(name).sort()).toEqual([...PUBLIC].sort());
    expect(routes.filter((r) => r.policy.kind !== 'public').map(name).sort()).toEqual(Object.keys(ACCESS).sort());
  });

  it('admit exactly the listed actors on every route', async () => {
    const wrong: string[] = [];
    for (const [key, allowed] of Object.entries(ACCESS)) {
      const [method, path] = key.split(' ') as [string, string];
      const verb = method.toLowerCase() as 'get';
      const anonymous = await as(null)[verb](concrete(path));
      if (anonymous.status !== 401) wrong.push(`anonymous ${key} -> ${anonymous.status}`);
      for (const actor of everyone) {
        const res = await as(tokens[actor])[verb](concrete(path)).send(verb === 'get' ? undefined : {});
        const admitted = res.status !== 401 && res.status !== 403;
        if (admitted !== allowed.includes(actor) || res.status >= 500) wrong.push(`${actor} ${key} -> ${res.status}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 90_000);
});

describe('accounts and sessions', () => {
  it('stores only an Argon2id hash and never logs the password', async () => {
    const { id } = await newStudent();
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [id]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    const logs = await pool.query(`SELECT 1 FROM audit_logs WHERE details::text LIKE '%a-long-password%'`);
    expect(logs.rowCount).toBe(0);
  });

  it('refuses a chosen role, a foreign student domain and a duplicate', async () => {
    const base = { password: 'a-long-password', fullName: 'Eve Example', studentId: 'EVE123456' };
    await api().post(url('/auth/register/student')).send({ ...base, email: student('eve'), role: 'super_admin' }).expect(400);
    await api().post(url('/auth/register/student')).send({ ...base, email: 'eve@elsewhere.example' }).expect(400);
    await api().post(url('/auth/register/student')).send({ ...base, email: student('student') }).expect(409);
  });

  it('registers a guest with no department access', async () => {
    const res = await api().post(url('/auth/register/guest'))
      .send({ email: `${randomUUID()}@visitor.example`, password: 'a-long-password', fullName: 'Visiting Person' }).expect(201);
    expect(res.body.me).toMatchObject({ role: 'guest', initials: 'VP', departments: [], clubs: [] });
  });

  it('gives the same answer for a wrong password and an unknown email, then limits attempts', async () => {
    const { email } = await newStudent();
    const wrong = await api().post(url('/auth/login')).send({ email, password: 'nope' }).expect(401);
    const unknown = await api().post(url('/auth/login')).send({ email: student('nobody'), password: 'nope' }).expect(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    for (let i = 0; i < 9; i++) await api().post(url('/auth/login')).send({ email, password: 'nope' }).expect(401);
    await api().post(url('/auth/login')).send({ email, password: 'a-long-password' }).expect(429);
  });

  it('rejects forged tokens', async () => {
    const forged = await new SignJWT({ sid: randomUUID() }).setProtectedHeader({ alg: 'HS256' }).setSubject(randomUUID())
      .setAudience('atmos').setExpirationTime('5m').sign(new TextEncoder().encode('another-secret-of-32-characters!!'));
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${tokens.admin.split('.')[1]}.`;
    for (const bad of [forged, unsigned, `${tokens.student.slice(0, -3)}abc`]) await as(bad).get('/me').expect(401);
  });

  it('keeps the refresh token in a protected cookie, rotates it, and ends the family on reuse', async () => {
    const { email } = await newStudent();
    const first = await login(email, 'a-long-password');
    expect(first.cookie).toMatch(/HttpOnly/);
    expect(first.cookie).toMatch(/SameSite=Strict/);
    const refresh = (cookie: string) => api().post(url('/auth/refresh')).set('Cookie', cookie);
    await refresh(first.cookie).set('Origin', 'https://evil.example').expect(403);
    const second = await refresh(first.cookie).expect(200);
    const rotated = (second.headers['set-cookie'] as unknown as string[])[0]!;
    await refresh(first.cookie).expect(401); // a copied, already used token
    await refresh(rotated).expect(401);
    await as(second.body.accessToken).get('/me').expect(401);
  });

  it('ends access at logout, even for an unexpired access token', async () => {
    const { email } = await newStudent();
    const session = await login(email, 'a-long-password');
    await api().post(url('/auth/logout')).set('Cookie', session.cookie).expect(204);
    await as(session.token).get('/me').expect(401);
  });

  it('updates a profile, and a password change ends other sessions', async () => {
    const { email } = await newStudent();
    const [here, there] = [await login(email, 'a-long-password'), await login(email, 'a-long-password')];
    const res = await as(here.token).patch('/me').send({ fullName: 'Renamed Person Smith', phone: '' }).expect(200);
    expect(res.body).toMatchObject({ fullName: 'Renamed Person Smith', initials: 'RS' });
    await as(here.token).patch('/me').send({ fullName: 'X Y', role: 'super_admin' }).expect(400);
    await as(here.token).post('/me/password').send({ currentPassword: 'wrong', newPassword: 'another-long-one' }).expect(400);
    await as(here.token).post('/me/password').send({ currentPassword: 'a-long-password', newPassword: 'another-long-one' }).expect(204);
    await as(here.token).get('/me').expect(200);
    await as(there.token).get('/me').expect(401);
  });

  it('forces a staff account to replace its temporary password', async () => {
    const email = staff(`guard-${randomUUID().slice(0, 8)}`);
    const made = await as(tokens.admin).post('/admin/guards').send({ email, fullName: 'Second Guard' }).expect(201);
    const session = await login(email, made.body.temporaryPassword);
    expect(session.me.mustChangePassword).toBe(true);
    const blocked = await as(session.token).get('/guard/assignments').expect(403);
    expect(blocked.body.error.code).toBe('password_change_required');
    await as(session.token).post('/me/password').send({ currentPassword: made.body.temporaryPassword, newPassword: 'guards-own-password' }).expect(204);
    await as(session.token).get('/guard/assignments').expect(200);
  });

  it('cuts off a suspended account at once', async () => {
    const user = await newStudent();
    await as(tokens.admin).patch(`/admin/users/${user.id}/status`).send({ status: 'suspended' }).expect(204);
    await as(user.token).get('/me').expect(401);
    await api().post(url('/auth/login')).send({ email: user.email, password: 'a-long-password' }).expect(401);
  });
});

describe('granting and revoking access', () => {
  const grant = (userId: string, permissions: string[], targetId = ids.controlz, kind = 'department') =>
    as(tokens.admin).post('/admin/memberships').send({ kind, targetId, userId, permissions });

  it('cannot be used to escalate', async () => {
    const user = await newStudent();
    for (const permission of ['users.manage', 'refills.cash', 'auditorium.allocate', 'nonsense.permission']) {
      const res = await grant(user.id, [permission]).expect(422);
      expect(res.body.error.code).toBe('outside_limit');
    }
    await grant(user.id, ['users.manage'], ids.music, 'club').expect(422);
    await grant((await login(staff('guest'))).me.id, ['rooms.manage']).expect(422);
    await as(tokens.controlz).post('/admin/memberships')
      .send({ kind: 'department', targetId: ids.controlz, userId: user.id, permissions: ['rooms.manage'] }).expect(403);
  });

  it('applies changes and revocation to the token already in use', async () => {
    const user = await newStudent();
    const view = () => as(user.token).get('/departments/controlz/tasks');
    await view().expect(403);
    const { body } = await grant(user.id, []).expect(201);
    await view().expect(403); // membership alone gives nothing
    const permissions = `/admin/memberships/department/${body.id}/permissions`;
    await as(tokens.admin).put(permissions).send({ permissions: ['workflow.act'] }).expect(204);
    await view().expect(200);
    await as(user.token).get('/departments/controlz/tickets').expect(403);
    await as(tokens.admin).put(permissions).send({ permissions: [] }).expect(204);
    await view().expect(403);
    await as(tokens.admin).put(permissions).send({ permissions: ['workflow.act'] }).expect(204);
    await as(tokens.admin).delete(`/admin/memberships/department/${body.id}`).expect(204);
    await view().expect(403);
    await as(tokens.admin).put(permissions).send({ permissions: ['workflow.act'] }).expect(404);
    const logged = await pool.query('SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY id', [body.id]);
    expect(logged.rows.map((r) => r.action)).toEqual(['membership.grant', ...Array(3).fill('membership.permissions'), 'membership.revoke']);
  });

  it('delegates an area to a person and takes it back (D7)', async () => {
    const user = await newStudent();
    const owner = (userId: string | null) => as(tokens.admin).patch(`/admin/areas/${ids.lostFoundArea}`).send({ departmentId: null, userId });
    await as(user.token).get('/areas/lost_found/tickets').expect(403);
    await owner(user.id).expect(204);
    await as(user.token).get('/areas/lost_found/tickets').expect(200);
    await as(user.token).get('/areas/wallet/tickets').expect(403);
    await owner(null).expect(204);
    await as(user.token).get('/areas/lost_found/tickets').expect(403);
  });

  it('lets a delegated department grant the area permission, and removes it afterwards', async () => {
    const user = await newStudent();
    const owner = (departmentId: string | null) => as(tokens.admin).patch(`/admin/areas/${ids.vendorsArea}`).send({ departmentId, userId: null });
    const { body } = await grant(user.id, []).expect(201);
    const set = () => as(tokens.admin).put(`/admin/memberships/department/${body.id}/permissions`).send({ permissions: ['vendors.manage'] });
    await set().expect(422);
    await owner(ids.controlz).expect(204);
    await as(user.token).get('/admin/vendors').expect(403); // grantable, not automatic
    await set().expect(204);
    await as(user.token).get('/admin/vendors').expect(200);
    await as(user.token).get('/admin/users').expect(403);
    await owner(null).expect(204);
    await as(user.token).get('/admin/vendors').expect(403);
    const left = await pool.query('SELECT 1 FROM membership_permissions WHERE membership_id = $1', [body.id]);
    expect(left.rowCount).toBe(0);
  });

  it('never delegates the auditorium', async () => {
    await as(tokens.admin).patch(`/admin/areas/${ids.auditoriumArea}`).send({ departmentId: ids.controlz, userId: null }).expect(422);
  });
});

describe('data isolation', () => {
  it('shows a department only its own tasks and help tickets', async () => {
    const creator = (await login(ACTORS.student)).me.id;
    const template_id = await insert(pool, 'workflow_templates', { key: randomUUID(), version: 1, name: 'T' });
    const instance_id = await insert(pool, 'workflow_instances', { template_id, title: 'T', started_by: creator });
    for (const area of ['rooms', 'wallet']) {
      const area_id = await lookup(pool, 'SELECT id FROM operational_areas WHERE key = $1', [area]);
      await insert(pool, 'workflow_tasks', { instance_id, step_key: area, name: `${area} task`, kind: 'action', area_id, status: 'ready' });
      await insert(pool, 'helpdesk_tickets', { created_by: creator, category: 'general', area_id, subject: `${area} ticket`, description: 'x' });
    }
    const names = async (path: string, who: Actor) => (await as(tokens[who]).get(path).expect(200)).body.map((r: { name?: string; subject?: string }) => r.name ?? r.subject);
    const controlzTasks = await names('/departments/controlz/tasks', 'controlz');
    expect(controlzTasks).toContain('rooms task');
    expect(controlzTasks).not.toContain('wallet task');
    const dosmTasks = await names('/departments/dosm/tasks', 'dosm');
    expect(dosmTasks).toContain('wallet task');
    expect(dosmTasks).not.toContain('rooms task');
    const controlzTickets = await names('/departments/controlz/tickets', 'controlz');
    expect(controlzTickets).toContain('rooms ticket');
    expect(controlzTickets).not.toContain('wallet ticket');
    const dosmTickets = await names('/departments/dosm/tickets', 'dosm');
    expect(dosmTickets).toContain('wallet ticket');
    expect(dosmTickets).not.toContain('rooms ticket');
    for (const [who, other] of [['controlz', 'dosm'], ['dosm', 'controlz'], ['dora', 'dope']] as const) {
      await as(tokens[who]).get(`/departments/${other}/tasks`).expect(403);
      await as(tokens[who]).get(`/departments/${other}/tickets`).expect(403);
    }
  });

  it('keeps clubs apart', async () => {
    const own = await as(tokens.club).get(`/clubs/${ids.music}/events`).expect(200);
    expect(own.body.map((e: { title: string }) => e.title)).toContain('Demo Music Club showcase (demo draft)');
    expect(own.body.every((e: { clubId: string }) => e.clubId === ids.music)).toBe(true);
    await as(tokens.club).get(`/clubs/${ids.drama}/events`).expect(403);
    await as(tokens.club2).get(`/clubs/${ids.music}/tickets`).expect(403);
    await as(tokens.controlz).get(`/clubs/${ids.music}/events`).expect(403);
  });

  it('keeps vendors apart and never shows them an attendee', async () => {
    const attendee = await newStudent('Zebulon Quixote');
    const wallet = await createWallet(pool, attendee.id);
    const cash = await lookup(pool, `SELECT id FROM ledger_accounts WHERE kind = 'cash_on_hand'`);
    const admin = (await login(ACTORS.admin)).me.id;
    await transfer(pool, admin, 'refill_cash', cash, wallet.account, 100_000);

    async function paidOrder(code: string) {
      const { rows: [v] } = await pool.query(`SELECT v.id, a.id AS account, m.id AS item, m.name, m.price_paise FROM vendors v
        JOIN ledger_accounts a ON a.vendor_id = v.id JOIN menu_items m ON m.vendor_id = v.id WHERE v.stall_code = $1 LIMIT 1`, [code]);
      const intent_id = await insert(pool, 'payment_intents', { vendor_id: v.id, attendee_id: attendee.id, origin: 'order_qr',
        token_hash: randomToken(), total_paise: v.price_paise, expires_at: new Date(Date.now() + 60_000) });
      const ledger_transaction_id = await transfer(pool, attendee.id, 'purchase', wallet.account, v.account, Number(v.price_paise));
      const order = await insert(pool, 'orders', { code: `${code}-1`, vendor_id: v.id, attendee_id: attendee.id, intent_id,
        ledger_transaction_id, total_paise: v.price_paise });
      await pool.query('INSERT INTO order_items VALUES ($1,$2,$3,$4,$5,1)', [order, v.id, v.item, v.name, v.price_paise]);
      return v.item as string;
    }
    await paidOrder('DEMO-CHAI');
    const dosaItem = await paidOrder('DEMO-DOSA');

    const chai = as(tokens.vendor);
    const orders = (await chai.get('/vendor/orders').expect(200)).body;
    const codes = orders.map((o: { code: string }) => o.code);
    expect(codes).toContain('DEMO-CHAI-1');
    expect(codes).not.toContain('DEMO-DOSA-1');
    const menu = (await chai.get('/vendor/menu').expect(200)).body;
    expect(menu.map((m: { id: string }) => m.id)).not.toContain(dosaItem);

    const seen = JSON.stringify([orders, menu, (await chai.get('/me').expect(200)).body]);
    for (const secret of [attendee.id, attendee.email, 'Zebulon', 'Quixote', 'Dosa']) expect(seen).not.toContain(secret);

    await chai.patch(`/vendor/menu/${dosaItem}`).send({ pricePaise: 1 }).expect(404);
    await chai.patch(`/vendor/menu/${dosaItem}`).send({ vendorId: nil, pricePaise: 1 }).expect(400);
    const price = await pool.query('SELECT price_paise FROM menu_items WHERE id = $1', [dosaItem]);
    expect(price.rows[0].price_paise).not.toBe('1');
    await chai.get('/admin/users').expect(403);
  });

  it('enforces the Admin price limit', async () => {
    const [item] = (await as(tokens.vendor).get('/vendor/menu').expect(200)).body;
    await pool.query('UPDATE menu_items SET max_price_paise = 5000 WHERE id = $1', [item.id]);
    await as(tokens.vendor).patch(`/vendor/menu/${item.id}`).send({ pricePaise: 5001 }).expect(422);
    await as(tokens.vendor).patch(`/vendor/menu/${item.id}`).send({ pricePaise: 4000, available: false }).expect(200);
  });
});

describe('live connections', () => {
  const open: Socket[] = [];
  afterAll(() => open.forEach((s) => s.close()));
  function connect(tok?: string) {
    const socket = io(`http://localhost:${(http.address() as AddressInfo).port}`, {
      transports: ['websocket'], reconnection: false, forceNew: true, ...(tok && { auth: { token: tok } }) });
    open.push(socket);
    return new Promise<Socket>((done, fail) => { socket.once('connect', () => done(socket)); socket.once('connect_error', fail); });
  }
  const rooms = (socket: Socket) => [...(gateway.sockets.sockets.get(socket.id!)?.rooms ?? [])].filter((r) => r !== socket.id).sort();
  const private_ = (list: string[]) => list.filter((r) => /^(admin|dept|club|vendor):?/.test(r));

  it('get only the rooms the database allows', async () => {
    expect(rooms(await connect())).toEqual([]);
    expect(private_(rooms(await connect(tokens.controlz)))).toEqual(['dept:controlz']);
    expect(private_(rooms(await connect(tokens.student)))).toEqual([]);
    expect(private_(rooms(await connect(tokens.vendor)))).toHaveLength(1);
    await expect(connect('not-a-token')).rejects.toThrow('unauthenticated');
  });

  it('lose a room when the permission is removed, and close at logout', async () => {
    const user = await newStudent();
    const { body } = await as(tokens.admin).post('/admin/memberships')
      .send({ kind: 'department', targetId: ids.controlz, userId: user.id, permissions: ['workflow.act'] }).expect(201);
    const session = await login(user.email, 'a-long-password');
    const socket = await connect(session.token);
    expect(rooms(socket)).toContain('dept:controlz');
    let received = 0;
    socket.on('system:hello', ({ time }) => { if (time === 'for-controlz-only') received += 1; });
    const broadcast = async () => {
      gateway.to('dept:controlz').emit('system:hello', { time: 'for-controlz-only' });
      await socket.timeout(2000).emitWithAck('system:ping'); // anything sent before this reply has arrived
    };
    await broadcast();
    expect(received).toBe(1);
    const told = new Promise((done) => socket.once('access:changed', done));
    await as(tokens.admin).delete(`/admin/memberships/department/${body.id}`).expect(204);
    await told;
    expect(rooms(socket)).not.toContain('dept:controlz');
    await broadcast();
    expect(received).toBe(1);
    const closed = new Promise((done) => socket.once('disconnect', done));
    await api().post(url('/auth/logout')).set('Cookie', session.cookie).expect(204);
    await closed;
  });
});
