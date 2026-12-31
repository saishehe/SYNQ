/**
 * The list a guard's phone downloads so it can judge passes without a connection, and the rules it applies.
 * Pure: no clock, storage or network, so the same function can be tested against the server's own decisions.
 *
 * It cannot know what other phones are doing. Two phones that are both offline can each admit the same pass;
 * the server finds that when they reconnect.
 */
import { CLOCK_SLACK_SECONDS, fromBase64Url, MAX_AGE_SECONDS, type PassCategory, type PassCertificate, type ScanReason } from './pass.ts';

/** A code lives this long, so two entries on one pass are never closer together, whatever the policy. */
export const MIN_GAP_SECONDS = MAX_AGE_SECONDS + CLOCK_SLACK_SECONDS;

/** Arrays, because a list can hold many thousands. Never a name, ID or contact detail (D4). */
export type ListedPass = [
  id: string, revision: number, initials: string, /** 0 valid, 1 withdrawn, 2 limited to other gates */ state: 0 | 1 | 2,
  maxEntries: number, minGapMinutes: number, /** Entries at other phones when the list was made */ usedElsewhere: number, /** Seconds since 1970, 0 if none */ lastElsewhere: number,
];
export interface GateList {
  v: 1; id: string; version: number; deviceId: string;
  scannerGroupId: string; group: string; gateId: string; gate: string; open: boolean; categories: PassCategory[];
  day: { id: string; label: string; from: number; to: number };
  /** All times: seconds since 1970 */
  shift: { from: number; to: number };
  windows: { id: string; eventId: string | null; event: string | null; from: number; to: number }[];
  /** What has a window at another gate that day, to tell "wrong gate" from "not open". Null: campus entry */
  elsewhere: (string | null)[];
  madeAt: number; expiresAt: number;
  passes: ListedPass[];
}
export interface SignedList { list: string; signature: string; keyVersion: number }

/** Prefixed, so a signature on a list can never be mistaken for one on a pass. */
export const listBytes = (list: string) => new TextEncoder().encode(`ATMOS gate list 1\n${list}`);

/** Null unless the server signed exactly this text. */
export async function openList(signed: SignedList, keys: ReadonlyMap<number, string>): Promise<GateList | null> {
  const key = keys.get(signed.keyVersion);
  const signature = fromBase64Url(signed.signature);
  if (!key || !signature) return null;
  const { subtle } = globalThis.crypto;
  const server = await subtle.importKey('raw', fromBase64Url(key)!, 'Ed25519', false, ['verify']);
  return await subtle.verify('Ed25519', server, signature, listBytes(signed.list)) ? JSON.parse(signed.list) as GateList : null;
}

export type ListProblem = 'expired' | 'not_started' | 'clock';
/** Why a list cannot be used now, if it cannot. A clock behind the list's own time means the phone's clock was changed. */
export const listProblem = (list: GateList, now: number): ListProblem | null =>
  (now < list.madeAt - CLOCK_SLACK_SECONDS ? 'clock' : now >= list.expiresAt ? 'expired' : now < list.shift.from ? 'not_started' : null);

export interface ListVerdict { accepted: boolean; reason: ScanReason | null; pass: ListedPass | null; windowId: string | null; /** Entries used, counting this one if accepted */ entries: number }

/**
 * Judges a certificate whose signatures and age `checkToken` has already proved. Same order as the server.
 * `entriesHere`: times this phone admitted this pass, in seconds.
 */
export function judgeByList(cert: PassCertificate, list: GateList, listed: ListedPass | undefined, entriesHere: readonly number[], now: number): ListVerdict {
  const pass = listed ?? null;
  const used = (pass?.[6] ?? 0) + entriesHere.length;
  const no = (reason: ScanReason): ListVerdict => ({ accepted: false, reason, pass, windowId: null, entries: used });
  if (listProblem(list, now)) return no('no_list');
  if (cert.festDayId !== list.day.id) return no('wrong_day');
  if (now >= cert.validUntil) return no('pass_expired');
  if (now < cert.validFrom) return no('wrong_day');
  if (pass?.[3] === 1) return no('revoked');
  if (pass && cert.revision < pass[1]) return no('superseded');
  if (pass && cert.revision > pass[1]) return no('not_on_list'); // changed after this list was made

  if (!list.open) return no('gate_closed');
  const openNow = list.windows.filter((w) => w.from <= now && now < w.to);
  const window = openNow.find((w) => w.eventId === cert.eventId);
  if (!window) {
    if (openNow.some((w) => w.eventId)) return no('wrong_event');
    if (list.windows.some((w) => w.eventId === cert.eventId)) return no('outside_hours');
    if (cert.eventId && openNow.length) return no('wrong_event');
    return no(list.elsewhere.includes(cert.eventId) ? 'wrong_gate' : 'outside_hours');
  }
  if (!list.categories.includes(cert.category)) return no('wrong_gate');
  if (!pass) return no('not_on_list'); // genuine, but not known here: the help counter decides (D2)
  if (pass[3] === 2) return no('wrong_gate');

  if (used >= pass[4]) return no('entry_limit');
  const last = Math.max(pass[7], ...entriesHere);
  if (last && now - last < Math.max(pass[5] * 60, MIN_GAP_SECONDS)) return no('too_soon');
  return { accepted: true, reason: null, pass, windowId: window.id, entries: used + 1 };
}
