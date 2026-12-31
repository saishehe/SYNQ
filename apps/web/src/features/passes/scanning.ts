/** How a guard's phone decides a scan: the server if it answers, otherwise the signed list. */
import { checkToken, type GateList, judgeByList, listProblem, openList, type ScanReason, SYNC_BATCH, type SyncOutcome } from '@atmos/contracts';
import { ApiError, noAnswer, request } from '../../lib/api.ts';
import { decide, lists, prune, saveList, scansIn, settle, type StoredList, type StoredScan } from '../../lib/gateStore.ts';
import { isLive } from '../../lib/realtime.ts';

export interface Scanner { id: string; credential: string; expiresAt: string }
export interface Result {
  accepted: boolean; reason: ScanReason | null; category: string | null; initials: string | null; event: string | null; day: string | null;
  entries: number | null; maxEntries: number | null; minGapMinutes: number | null; /** Decided by this phone alone */ offline?: boolean;
}
export interface OpenedList { stored: StoredList; list: GateList; keys: Map<number, string> }

export async function openStored(stored: StoredList): Promise<OpenedList | null> {
  const keys = new Map(stored.keys.map((k) => [k.version, k.publicKey]));
  const list = await openList(stored, keys).catch(() => null);
  return list && { stored, list, keys };
}
/** Every list on this phone that still verifies, for the gates this guard was given. */
export const openLists = async (userId: string) => (await Promise.all((await lists(userId)).map(openStored))).filter((l) => l !== null);

/** Checks the signature before replacing the copy that is there. */
export async function downloadList(userId: string, scanner: Scanner, scannerGroupId: string): Promise<OpenedList> {
  const { serverTime, ...signed } = await request<Pick<StoredList, 'list' | 'signature' | 'keyVersion' | 'keys'> & { serverTime: number }>(
    'POST', '/guard/list', { deviceId: scanner.id, credential: scanner.credential, scannerGroupId }, 30_000);
  const stored = { ...signed, userId, scannerGroupId, ahead: serverTime - Date.now(), key: '' };
  const opened = await openStored(stored);
  if (!opened) throw new Error('The downloaded list could not be verified. Download it again');
  await saveList(stored);
  await prune(serverTime);
  return opened;
}

const eventName = (list: GateList | undefined, eventId: string | null) => (eventId ? list?.windows.find((w) => w.eventId === eventId)?.event ?? 'A pro-show' : null);

export async function scanCode(code: string, scanId: string, at: {
  userId: string; scanner: Scanner; scannerGroupId: string; opened: OpenedList | null; /** From the server this session, for when there is no list */ keys: Map<number, string>; ahead: number;
}): Promise<Result> {
  const { userId, scanner, scannerGroupId } = at;
  // A list made for a phone set up earlier counts that phone's entries differently.
  const opened = at.opened?.list.deviceId === scanner.id ? at.opened : null;
  const now = () => Date.now() + (opened?.stored.ahead ?? at.ahead);
  const check = await checkToken(code, opened?.keys ?? at.keys, now() / 1000).catch(() => ({ problem: 'malformed' as const, certificate: undefined }));
  const cert = check.certificate;
  const blank = { scanId, userId, deviceId: scanner.id, credential: scanner.credential, scannerGroupId, listId: opened?.list.id ?? null, windowId: null, code: code.slice(0, 600), passId: cert?.passId ?? '' };

  // Someone this phone let in, whom the server has not heard about yet: only this phone knows, so it decides.
  const unheard = cert && (await scansIn('waiting')).some((s) => s.accepted && s.passId === cert.passId);
  if (navigator.onLine && !unheard) {
    try {
      // The queue should not wait long on a weak signal. The same scan ID is used below, so an answer that arrives late is not counted twice.
      const result = await request<Result>('POST', '/guard/scans', { scanId, deviceId: scanner.id, credential: scanner.credential, scannerGroupId, code: code.slice(0, 4000) }, isLive() ? 4_000 : 2_000);
      // Remembered, so the same pass is still refused here if the connection drops next.
      if (result.accepted && cert) await decide(cert.passId, () => ({ ...blank, accepted: true, reason: null, scannedAt: now(), state: 'synced', syncedAt: now() })).catch(() => {});
      return result;
    } catch (err) {
      if (!noAnswer(err) && !(err instanceof ApiError && err.status === 429)) throw err;
    }
  }

  let pass: ReturnType<typeof judgeByList>['pass'] = null;
  let entries: number | null = null;
  const scan = await decide(blank.passId, (earlier): StoredScan => {
    const time = now();
    const put = (accepted: boolean, reason: ScanReason | null, windowId: string | null = null): StoredScan => ({ ...blank, accepted, reason, windowId, scannedAt: time, state: 'waiting' });
    if (!opened || listProblem(opened.list, time / 1000)) return put(false, 'no_list');
    if (check.problem) return put(false, check.problem);
    // The list already counts other phones' entries, unless they were made here under an earlier setup and sent after the list was made.
    const here = earlier.filter((s) => s.accepted && s.scanId !== scanId && (s.deviceId === scanner.id || s.state !== 'synced' || (s.syncedAt ?? 0) / 1000 > opened.list.madeAt));
    const v = judgeByList(cert!, opened.list, opened.list.passes.find((p) => p[0] === cert!.passId), here.map((s) => s.scannedAt / 1000), time / 1000);
    pass = v.pass; entries = v.entries;
    return put(v.accepted, v.reason, v.windowId);
  });
  const known = pass as ReturnType<typeof judgeByList>['pass'];
  const proved = cert && scan.reason !== 'no_list' && !check.problem;
  return {
    accepted: scan.accepted, reason: scan.reason, offline: true, category: proved ? cert.category : null, initials: known?.[2] ?? null,
    event: proved ? eventName(opened?.list, cert.eventId) : null, day: proved && cert.festDayId === opened?.list.day.id ? opened.list.day.label : null,
    entries, maxEntries: known?.[4] ?? null, minGapMinutes: known?.[5] ?? null,
  };
}

/** Sends this guard's waiting scans, oldest first. Only records the server has answered for are marked. */
export async function sendScans(userId: string): Promise<number> {
  let sent = 0;
  let size = SYNC_BATCH;
  const tried = new Set<string>();
  for (;;) {
    const [next, ...rest] = (await scansIn('waiting')).filter((s) => s.userId === userId && !tried.has(s.scanId));
    if (!next) return sent;
    const batch = [next, ...rest.filter((s) => s.deviceId === next.deviceId)].slice(0, size);
    batch.forEach((s) => tried.add(s.scanId));
    try {
      const { results } = await request<{ results: SyncOutcome[] }>('POST', '/guard/scans/sync', {
        deviceId: next.deviceId, credential: next.credential,
        scans: batch.map((s) => ({ scanId: s.scanId, scannerGroupId: s.scannerGroupId, listId: s.listId, windowId: s.windowId, code: s.code, accepted: s.accepted, reason: s.reason, scannedAt: new Date(s.scannedAt).toISOString() })),
      });
      await settle(results.map((r) => ({ scanId: r.scanId, state: r.outcome === 'rejected' ? 'rejected' as const : 'synced' as const, message: r.message })), Date.now());
      sent += results.length;
    } catch (err) {
      // One record the server cannot read must not hold up the others, so they are sent one at a time.
      if (err instanceof ApiError && err.status === 400 && batch.length > 1) { size = 1; batch.forEach((s) => tried.delete(s.scanId)); continue; }
      if (!(err instanceof ApiError) || (err.code !== 'scanner_refused' && err.status !== 400)) throw err;
      // DOSH switched this phone off. Its scans are kept here, marked, instead of being tried for ever.
      await settle(batch.map((s) => ({ scanId: s.scanId, state: 'rejected' as const, message: err.message })), Date.now());
    }
  }
}
