/** The real server process, with a database that disappears and a server that is killed. */
import { type ChildProcess, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Server, type Socket as Tcp } from 'node:net';
import { join } from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { ledgerChecks } from '../src/modules/finance/service.ts';
import { appPool } from './helpers.ts';

vi.setConfig({ testTimeout: 40_000, hookTimeout: 20_000 }); // it waits for real reconnections
const direct = new URL(process.env.TEST_DATABASE_URL!);
const pool = appPool(); // looks at the database itself, past the broken connection
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(read: () => Promise<T | false | undefined | null>, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const value = await read().catch(() => null);
    if (value) return value;
    if (Date.now() > end) throw new Error('Did not happen in time');
    await wait(100);
  }
}
const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address() as AddressInfo;
  await new Promise((done) => s.close(done));
  return port;
};

/** Stands between the server and PostgreSQL, so the database can vanish without touching anyone else's. */
const links = new Set<Tcp>();
let proxy: Server | null = null;
let proxyPort: number;
async function databaseUp() {
  proxy = createServer((from) => {
    const to = connect(Number(direct.port || 5432), direct.hostname);
    for (const [a, b] of [[from, to], [to, from]] as const) {
      links.add(a);
      a.pipe(b);
      a.on('error', () => b.destroy()).on('close', () => { links.delete(a); b.destroy(); });
    }
  }).listen(proxyPort, '127.0.0.1');
  await once(proxy, 'listening');
}
async function databaseDown() {
  const closed = new Promise((done) => proxy!.close(done));
  for (const link of links) link.destroy();
  await closed;
}

const signingKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'); // its own, so no other test's key is replaced
let port: number;
let server: ChildProcess | null = null;
async function start() {
  const url = new URL(direct);
  url.hostname = '127.0.0.1';
  url.port = String(proxyPort);
  server = spawn(process.execPath, [join(import.meta.dirname, '../src/server.ts')], { stdio: 'ignore', env: {
    ...process.env, NODE_ENV: 'test', PORT: String(port), DATABASE_URL: url.href, JWT_SECRET: 'test-secret-that-is-at-least-32-chars',
    RATE_LIMIT_PER_MINUTE: '100000', LOG_LEVEL: 'fatal', PASS_KEY_VERSION: '900',
    PASS_SIGNING_KEY: signingKey,
  } });
  await until(async () => (await fetch(`http://127.0.0.1:${port}/health/live`)).ok);
}
async function kill() {
  const gone = once(server!, 'exit');
  server!.kill('SIGKILL');
  await gone;
}
const call = async (method: string, path: string, token?: string, body?: object) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, { method, signal: AbortSignal.timeout(20_000),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) });
  return { status: res.status, body: res.status === 204 ? null : await res.json() as any };
};
const login = async (email: string) => (await call('POST', '/auth/login', undefined, { email, password: DEMO_PASSWORD })).body.accessToken as string;

let vendor: string; let student: string; let item: string; let live: Socket;
const PRICE = 1_000;
const orders = (count: number) => Promise.all(Array.from({ length: count }, async () => {
  const { status, body } = await call('POST', '/vendor/quotes', vendor, { items: [{ itemId: item, quantity: 1 }] });
  expect(status).toBe(201);
  return { path: `/pay/quotes/${body.token}/confirm`, approval: { key: randomUUID(), amountPaise: PRICE } };
}));
const balance = async () => (await call('GET', '/me/wallet', student)).body.balancePaise as number;
const listening = async () => (await pool.query(`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND query = 'LISTEN atmos_outbox'`)).rows[0]?.pid as number | undefined;
const booksBalance = async () => expect((await ledgerChecks(createDatabase(pool))).filter((c) => c.problems)).toEqual([]);

beforeAll(async () => {
  [proxyPort, port] = [await freePort(), await freePort()];
  await start(); // on purpose, before the database is there
});
afterAll(async () => {
  live?.disconnect();
  if (server?.exitCode === null && server.signalCode === null) await kill();
  if (proxy?.listening) await databaseDown();
  await pool.end();
});

describe('losing the database', () => {
  it('starts without it, says so, and works by itself once it is there', async () => {
    expect((await call('GET', '/system/status')).body.database).toEqual({ state: 'down' });
    expect(await call('GET', '/public/fest')).toMatchObject({ status: 503, body: { error: { code: 'database_unavailable' } } });
    await databaseUp();
    await until(async () => (await call('GET', '/system/status')).body.database.state === 'up');
    await until(listening); // live updates too

    vendor = await login('vendor@atmos.example');
    item = (await call('POST', '/vendor/menu', vendor, { name: `Failure plate ${randomUUID().slice(0, 6)}`, pricePaise: PRICE })).body.id;
    const email = `${randomUUID()}@students.atmos.example`;
    const made = await call('POST', '/auth/register/student', undefined, { email, password: DEMO_PASSWORD, fullName: 'Zebulon Quixote', studentId: `F${randomUUID().slice(0, 8)}` });
    student = made.body.accessToken;
    const dosm = await login('dosm@students.atmos.example');
    expect((await call('POST', '/refills', dosm, { id: randomUUID(), account: email, amountPaise: 100_000, method: 'swd', capturedAt: new Date().toISOString(), capturedOffline: false })).status).toBe(200);
  });

  it('refuses payments while it is gone, charges nothing, and takes each approval once when it returns', async () => {
    live = io(`http://127.0.0.1:${port}`, { auth: { token: student }, transports: ['websocket'] });
    await once(live as never, 'connect');
    const before = await balance();
    const batch = await orders(12);
    const first = Promise.allSettled(batch.map((o) => call('POST', o.path, student, o.approval)));
    await wait(15); // some are inside their transaction
    const old = await listening();
    await databaseDown();
    for (const r of await first) if (r.status === 'fulfilled') expect([201, 503]).toContain(r.value.status);
    expect(await call('POST', batch[0]!.path, student, batch[0]!.approval)).toMatchObject({ status: 503, body: { error: { code: 'database_unavailable' } } });
    expect((await call('GET', '/system/status')).body.database).toEqual({ state: 'down' });
    expect((await fetch(`http://127.0.0.1:${port}/health/ready`)).status).toBe(503);

    await databaseUp();
    await until(async () => (await call('GET', '/system/status')).body.database.state === 'up');
    const again = await Promise.all(batch.map((o) => call('POST', o.path, student, o.approval)));
    expect(again.map((r) => r.status)).toEqual(Array(12).fill(201));
    expect(await balance()).toBe(before - 12 * PRICE);
    await booksBalance();

    // The same open screen hears about the next change through a new listener.
    await until(async () => { const pid = await listening(); return pid && pid !== old; });
    const heard = once(live as never, 'changed', { signal: AbortSignal.timeout(3_000) });
    const [next] = await orders(1);
    await call('POST', next!.path, student, next!.approval);
    await heard;
  });
});

describe('losing the server', () => {
  it('killed in the middle of payments, then restarted, charges each approval exactly once', async () => {
    const before = await balance();
    const batch = await orders(20);
    let answered = 0;
    let killed: Promise<void> | undefined;
    const first = await Promise.allSettled(batch.map(async (o) => {
      const r = await call('POST', o.path, student, o.approval);
      if (++answered === 4) killed = kill();
      return r;
    }));
    await killed;
    const lost = first.filter((r) => r.status === 'rejected').length;
    expect(lost).toBeGreaterThan(0); // the phones do not know what happened to these
    await booksBalance();

    await start();
    const again = await Promise.all(batch.map((o) => call('POST', o.path, student, o.approval)));
    expect(again.map((r) => r.status)).toEqual(Array(20).fill(201));
    expect(await balance()).toBe(before - 20 * PRICE);
    await booksBalance();
  });
});
