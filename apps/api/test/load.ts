/**
 * Measures the real server under a fest-like load: `npm run test:load`.
 * It ERASES and uses the test database, so do not run it beside other tests. Takes under a minute.
 * The callers share the computer with the server, so a dedicated server should do better than this.
 */
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { makeToken, toBase64Url } from '@atmos/contracts';
import { io, type Socket } from 'socket.io-client';
import { signAccessToken } from '../src/core/tokens.ts';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { ledgerChecks } from '../src/modules/finance/service.ts';
import setup from './global-setup.ts';
import { appPool } from './helpers.ts';

process.loadEnvFile(join(import.meta.dirname, '../../../.env'));
const [PEOPLE, SCREENS, BUYERS] = [5_000, 1_000, 300];
const JWT_SECRET = 'load-secret-that-is-at-least-32-chars';
const PORT = 4400;
const base = `http://127.0.0.1:${PORT}`;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const failures = new Map<string, number>();
async function call(token: string | null, method: string, path: string, body?: object): Promise<any> {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, ...(body && { body: JSON.stringify(body) }) }).catch((e: Error) => e);
  if (res instanceof Error || !res.ok) {
    const why = res instanceof Error ? `${res.message}` : `${res.status} ${(await res.text()).slice(0, 160)}`;
    failures.set(`${method} ${path.replace(/[\w-]{20,}/g, ':id')}: ${why}`, (failures.get(why) ?? 0) + 1);
    throw new Error(why);
  }
  return res.status === 204 ? null : res.json();
}
const table: Record<string, string | number>[] = [];
/** Runs every job with a fixed number in progress at once, and records how long each took. */
async function measure(name: string, atOnce: number, jobs: (() => Promise<unknown>)[]) {
  const times: number[] = [];
  let failed = 0;
  let next = 0;
  const started = performance.now();
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++]!;
      const t = performance.now();
      try { await job(); times.push(performance.now() - t); } catch { failed++; }
    }
  }));
  add(name, atOnce, times, failed, performance.now() - started);
}
function add(name: string, atOnce: number, times: number[], failed: number, took: number) {
  times.sort((a, b) => a - b);
  const at = (q: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * q))] ?? 0);
  table.push({ what: name, 'at once': atOnce, done: times.length, failed, 'per second': Math.round(times.length / (took / 1000)), 'median ms': at(0.5), 'p95 ms': at(0.95), 'p99 ms': at(0.99) });
}

await setup();
const pool = appPool();
const server = spawn(process.execPath, [join(import.meta.dirname, '../src/server.ts')], { stdio: ['ignore', 'inherit', 'inherit'], env: {
  ...process.env, NODE_ENV: 'production', PORT: String(PORT), WEB_ORIGIN: base, DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET, LOG_LEVEL: 'error', RATE_LIMIT_PER_MINUTE: '1000000',
  PASS_SIGNING_KEY: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), PASS_KEY_VERSION: '901',
} });
const sockets: Socket[] = [];
try {
  while (!await fetch(`${base}/health/ready`).then((r) => r.ok, () => false)) await wait(100);
  const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
  const login = async (email: string, password = DEMO_PASSWORD) => (await call(null, 'POST', '/auth/login', { email, password })).accessToken as string;
  const [admin, dosh, dosm, vendor] = await Promise.all(['admin@atmos.example', 'dosh@students.atmos.example', 'dosm@students.atmos.example', 'vendor@atmos.example'].map((e) => login(e))) as [string, string, string, string];

  // Accounts and sessions go straight into the test database; everything measured goes through the server.
  const { rows: people } = await pool.query<{ id: string; sid: string; email: string }>(`WITH u AS (
      INSERT INTO users (role_key, email, password_hash, full_name, initials, student_id)
      SELECT 'student', 'load' || n || '@students.atmos.example', (SELECT password_hash FROM users WHERE email = 'student@students.atmos.example'), 'Load Person', 'LP', 'LOAD' || n FROM generate_series(1, $1) n RETURNING id, email),
    s AS (INSERT INTO sessions (user_id, family_id, refresh_token_hash, expires_at) SELECT id, gen_random_uuid(), uuid_send(gen_random_uuid()), now() + interval '1 day' FROM u RETURNING user_id, family_id)
    SELECT u.id, u.email, s.family_id AS sid FROM u JOIN s ON s.user_id = u.id`, [PEOPLE]);
  const tokens = await Promise.all(people.map((p) => signAccessToken(JWT_SECRET, p.id, p.sid)));
  const day = await call(dosh, 'POST', '/fest-days', { label: 'Load day', from: hours(-3), to: hours(6) });

  await measure('Sign in (password check)', 20, people.slice(0, 100).map((p) => () => login(p.email)));

  const connecting = performance.now();
  await Promise.all(tokens.slice(0, SCREENS).map((token) => new Promise<void>((done, fail) => {
    const s = io(base, { auth: { token }, transports: ['websocket'], forceNew: true });
    s.once('connect', done).once('connect_error', fail);
    sockets.push(s);
  })));
  const connected = Math.round(performance.now() - connecting);

  const pages = ['/events', '/me/passes', '/bulletins', '/queues', '/notifications', '/me/schedule', '/me/wallet'];
  await measure('Browse attendee screens', 50, Array.from({ length: 8_000 }, (_, i) => () => call(tokens[i % PEOPLE]!, 'GET', pages[i % pages.length]!)));

  await measure('Refill a wallet (SWD)', 10, people.slice(0, BUYERS).map((p) => () => call(dosm, 'POST', '/refills', { id: randomUUID(), account: p.email, amountPaise: 20_000, method: 'swd', capturedAt: new Date().toISOString(), capturedOffline: false })));
  const item = (await call(vendor, 'POST', '/vendor/menu', { name: 'Load plate', pricePaise: 5_000 })).id;
  const quotes: { token: string }[] = [];
  await measure('Stall enters an order', 10, Array.from({ length: BUYERS }, () => async () => { quotes.push(await call(vendor, 'POST', '/vendor/quotes', { items: [{ itemId: item, quantity: 1 }] })); }));
  await measure('Pay one busy stall', 50, quotes.map((q, i) => () => call(tokens[i]!, 'POST', `/pay/quotes/${q.token}/confirm`, { key: randomUUID(), amountPaise: 5_000 })));

  // One gate, scanned by one device as fast as its answers come back, eight codes at a time.
  const gate = await call(dosh, 'POST', '/gates', { name: 'Load gate', categories: ['student'] });
  await call(dosh, 'PATCH', `/gates/${gate.id}`, { status: 'open' });
  const group = await call(dosh, 'POST', `/gates/${gate.id}/scanner-groups`, { name: 'A' });
  await call(dosh, 'POST', '/entry-windows', { gateId: gate.id, festDayId: day.id, from: hours(-1), to: hours(3) });
  const made = await call(admin, 'POST', '/admin/guards', { email: 'load@guard.example', fullName: 'Load Guard' });
  await call(await login('load@guard.example', made.temporaryPassword), 'POST', '/me/password', { currentPassword: made.temporaryPassword, newPassword: DEMO_PASSWORD });
  await call(dosh, 'POST', '/guard-assignments', { guardId: made.id, scannerGroupId: group.id, from: hours(-1), to: hours(3) });
  const guard = await login('load@guard.example');
  const device = await call(guard, 'POST', '/guard/scanner', { name: 'Load phone' });
  const holders: { key: CryptoKey; credential: string }[] = [];
  await measure('Open a pass for the first time', 20, tokens.slice(0, 400).map((token) => async () => {
    const [pass] = await call(token, 'GET', '/me/passes');
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    holders.push({ key: pair.privateKey, credential: (await call(token, 'POST', `/me/passes/${pass.id}/activate`, { publicKey, move: false })).credential });
  }));
  await measure('Scan a pass at a gate', 8, holders.map((h) => async () => {
    const answer = await call(guard, 'POST', '/guard/scans', { scanId: randomUUID(), deviceId: device.id, credential: device.credential, scannerGroupId: group.id, code: await makeToken(h.credential, h.key, Date.now() / 1000) });
    if (!answer.accepted) throw new Error(answer.reason);
  }));

  // An emergency: every open screen is told, then reloads itself as the app does.
  const [told, reloaded]: [number[], number[]] = [[], []];
  let missed = 0;
  await wait(1_000); // earlier announcements have gone out
  const sent = performance.now();
  const everyone = Promise.all(sockets.map((s, i) => new Promise<void>((done) => {
    const give = setTimeout(() => { missed++; done(); }, 20_000);
    s.once('changed', () => {
      clearTimeout(give);
      told.push(performance.now() - sent);
      setTimeout(() => void Promise.all(['/notifications', '/bulletins'].map((p) => call(tokens[i]!, 'GET', p))).then(() => reloaded.push(performance.now() - sent), () => missed++).finally(done), 200 + Math.random() * 600);
    });
  })));
  await call(admin, 'POST', '/emergency', { kind: 'general', title: 'Load test', body: 'Measured' });
  const answered = Math.round(performance.now() - sent);
  await everyone;
  add('Emergency alert reaches an open screen', SCREENS, told, missed, Math.max(...told));
  add('…and that screen shows it', SCREENS, reloaded, missed, Math.max(...reloaded));

  const books = (await ledgerChecks(createDatabase(pool))).filter((c) => c.problems);
  console.log(`\n${cpus()[0]!.model}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GB, Node ${process.versions.node}. ${PEOPLE} accounts; ${SCREENS} live screens, all connected in ${connected} ms.`);
  console.table(table);
  console.log(`Emergency: ${PEOPLE} people notified; the sender got an answer in ${answered} ms.`);
  console.log(books.length ? `LEDGER DOES NOT BALANCE: ${JSON.stringify(books)}` : 'The ledger balances.');
  for (const [why, n] of failures) console.log(`Failed ${n}×: ${why}`);
  if (failures.size || books.length || missed) process.exitCode = 1;
} finally {
  for (const s of sockets) s.disconnect();
  server.kill('SIGTERM');
  await pool.end();
}
