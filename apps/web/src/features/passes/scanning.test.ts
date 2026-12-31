import { type GateList, listBytes, makeToken, encodeCertificate, toBase64Url } from '@atmos/contracts';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { StoredList, StoredScan } from '../../lib/gateStore.ts';

const db = vi.hoisted(() => new Map<string, unknown>());
const server = vi.hoisted(() => ({ request: (async () => {}) as (method: string, path: string, body: any) => Promise<any> }));
vi.mock('../../lib/realtime.ts', () => ({ isLive: () => true }));
vi.mock('../../lib/api.ts', async (real) => ({ ...await real<object>(), request: (...a: [string, string, object]) => server.request(...a) }));
/** Stands in for IndexedDB, which the browser tests use for real. */
vi.mock('../../lib/gateStore.ts', () => {
  const all = () => [...db.values()] as StoredScan[];
  return {
    decide: async (passId: string, judge: (e: StoredScan[]) => StoredScan) => { const s = judge(all().filter((x) => x.passId === passId)); db.set(s.scanId, s); return s; },
    scansIn: async (state: string) => all().filter((s) => s.state === state),
    settle: async (changes: { scanId: string }[]) => { for (const c of changes) db.set(c.scanId, { ...db.get(c.scanId) as object, ...c }); },
    lists: async () => [], saveList: async () => {}, prune: async () => {},
  };
});
const { ApiError } = await import('../../lib/api.ts');
const { openStored, scanCode, sendScans } = await import('./scanning.ts');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const seconds = () => Date.now() / 1000;
const scanner = { id: id(1), credential: 'c', expiresAt: '' };
let code: string;
let opened: NonNullable<Awaited<ReturnType<typeof openStored>>>;
const scan = (scanId: string) => scanCode(code, scanId, { userId: 'u', scanner, scannerGroupId: id(2), opened, keys: new Map(), ahead: 0 });
const scans = () => [...db.values()] as StoredScan[];
const waiting = (n: number, extra = {}): StoredScan => ({ scanId: id(100 + n), userId: 'u', deviceId: scanner.id, credential: 'c', scannerGroupId: id(2), listId: id(3), windowId: id(4), code: 'x', passId: '', accepted: false, reason: 'malformed', scannedAt: n, state: 'waiting', ...extra });

beforeAll(async () => {
  const { subtle } = globalThis.crypto;
  const fest = await subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair;
  const phone = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const raw = async (k: CryptoKey) => new Uint8Array(await subtle.exportKey('raw', k));
  const sign = async (bytes: Uint8Array<ArrayBuffer>) => toBase64Url(new Uint8Array(await subtle.sign('Ed25519', fest.privateKey, bytes)));
  const [from, to] = [Math.floor(seconds()) - 100, Math.floor(seconds()) + 1000];
  const cert = encodeCertificate({ keyVersion: 1, passId: id(9), revision: 1, category: 'student', festDayId: id(8), eventId: null, validFrom: from, validUntil: to, deviceKey: await raw(phone.publicKey) });
  code = await makeToken(`${toBase64Url(cert)}.${await sign(cert)}`, phone.privateKey, seconds());
  const list: GateList = { v: 1, id: id(3), version: 1, deviceId: scanner.id, scannerGroupId: id(2), group: 'A', gateId: id(5), gate: 'G', open: true, categories: ['student'], day: { id: id(8), label: 'Day', from, to }, shift: { from, to },
    windows: [{ id: id(4), eventId: null, event: null, from, to }], elsewhere: [], madeAt: from, expiresAt: to, passes: [[id(9), 1, 'ZQ', 0, 1, 0, 0, 0]] };
  const text = JSON.stringify(list);
  const stored: StoredList = { key: '', userId: 'u', scannerGroupId: id(2), keys: [{ version: 1, publicKey: toBase64Url(await raw(fest.publicKey)) }], ahead: 0, list: text, signature: await sign(listBytes(text)), keyVersion: 1 };
  opened = (await openStored(stored))!;
  expect(await openStored({ ...stored, list: text.replace('"open":true', '"open":false') })).toBeNull();
});
beforeEach(() => { db.clear(); server.request = async () => { throw new ApiError(0, 'unreachable', ''); }; });

it('falls back to the list with the same scan ID when the server does not answer', async () => {
  let asked = '';
  server.request = async (_m, _p, body) => { asked = body.scanId; throw new ApiError(0, 'unreachable', ''); };
  expect(await scan(id(50))).toMatchObject({ accepted: true, offline: true, category: 'student', initials: 'ZQ', entries: 1 });
  expect(asked).toBe(id(50));
  expect(scans()).toMatchObject([{ scanId: id(50), accepted: true, state: 'waiting', passId: id(9) }]);
});
it('remembers what the server admitted, so the pass is refused here once the connection drops', async () => {
  server.request = async () => ({ accepted: true, reason: null });
  await scan(id(50));
  server.request = async () => { throw new ApiError(502, 'unexpected', ''); };
  expect(await scan(id(51))).toMatchObject({ accepted: false, reason: 'entry_limit', offline: true });
});
it('does not let a server that has not heard of an entry admit the same pass again', async () => {
  await scan(id(50));
  server.request = async () => ({ accepted: true, reason: null });
  expect(await scan(id(51))).toMatchObject({ accepted: false, reason: 'entry_limit' });
});
it('does not decide alone when the server refuses the guard or phone', async () => {
  server.request = async () => { throw new ApiError(403, 'not_on_shift', 'Not on shift'); };
  await expect(scan(id(50))).rejects.toThrow('Not on shift');
  expect(scans()).toEqual([]);
});
it('marks only what the server answered for, and keeps everything when it does not answer', async () => {
  for (const n of [1, 2]) db.set(id(100 + n), waiting(n));
  await expect(sendScans('u')).rejects.toThrow();
  expect(scans().map((s) => s.state)).toEqual(['waiting', 'waiting']);
  server.request = async () => ({ results: [{ scanId: id(101), outcome: 'created' }] });
  await sendScans('u');
  expect(scans().map((s) => s.state)).toEqual(['synced', 'waiting']);
});
it('sends the rest when one record is unreadable, and leaves another guard\'s scans alone', async () => {
  for (const n of [1, 2, 3]) db.set(id(100 + n), waiting(n));
  db.set(id(104), waiting(4, { userId: 'someone else' }));
  server.request = async (_m, _p, { scans: batch }) => {
    if (batch.some((s: StoredScan) => s.scanId === id(102))) throw new ApiError(400, 'invalid', 'Unreadable');
    return { results: batch.map((s: StoredScan) => ({ scanId: s.scanId, outcome: 'duplicate' })) };
  };
  expect(await sendScans('u')).toBe(2);
  expect(scans().map((s) => s.state)).toEqual(['synced', 'rejected', 'synced', 'waiting']);
});
it('keeps scans, marked, when DOSH has switched the phone off', async () => {
  db.set(id(101), waiting(1));
  server.request = async () => { throw new ApiError(403, 'scanner_refused', 'Switched off'); };
  await sendScans('u');
  expect(scans()).toMatchObject([{ state: 'rejected', message: 'Switched off' }]);
});
