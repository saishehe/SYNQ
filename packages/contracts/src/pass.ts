/**
 * The entry QR code. Shared by the server, the attendee's phone and the guard's phone, so all three read it the same way.
 *
 *   ATM1 . certificate . server signature . issued at . phone signature
 *
 * - The certificate is signed once by the server (Ed25519). It names the pass, its fest day, its event if any, and the phone's public key.
 * - The phone signs everything before the last dot, including the time (ECDSA P-256), and does so again every few seconds.
 *
 * Checking needs public keys only. It proves a code is genuine and fresh. Whether the person may enter is a separate question.
 */
const PREFIX = 'ATM1';
/** A new code every 15 seconds. */
export const ROTATE_SECONDS = 15;
/** Refused this long after it was made: allows for a queue at the scanner. */
export const MAX_AGE_SECONDS = 45;
/** Allowed difference between the phone's clock and the checker's. */
export const CLOCK_SLACK_SECONDS = 15;

/** Order matters: the position is what a certificate stores. Only add to the end. */
export const passCategories = ['student', 'silver', 'gold', 'performer', 'artist', 'vip', 'visitor'] as const;
export type PassCategory = (typeof passCategories)[number];

export interface PassCertificate {
  keyVersion: number; passId: string; revision: number; category: PassCategory;
  festDayId: string; /** Null: campus entry */ eventId: string | null;
  /** Seconds since 1970 */
  validFrom: number; validUntil: number;
  /** The phone's P-256 public key, 65 bytes */
  deviceKey: Uint8Array;
}

const NO_EVENT = '00000000-0000-0000-0000-000000000000';
const SIZE = 129;
type Bytes = Uint8Array<ArrayBuffer>;
const { subtle } = globalThis.crypto ?? {};

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
export function fromBase64Url(text: string): Bytes | null {
  if (!/^[\w-]+$/.test(text)) return null;
  try {
    const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    return toBase64Url(bytes) === text ? bytes : null; // one spelling only
  } catch { return null; }
}
const uuidBytes = (id: string) => Uint8Array.from(id.replaceAll('-', '').match(/../g)!, (h) => parseInt(h, 16));
const uuidText = (b: Uint8Array) => [...b].map((n) => n.toString(16).padStart(2, '0')).join('').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');

export function encodeCertificate(c: PassCertificate): Bytes {
  const bytes = new Uint8Array(SIZE);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 1); // layout version
  view.setUint16(1, c.keyVersion);
  view.setUint32(3, c.revision);
  view.setUint8(7, passCategories.indexOf(c.category));
  view.setUint32(8, c.validFrom);
  view.setUint32(12, c.validUntil);
  bytes.set(uuidBytes(c.passId), 16);
  bytes.set(uuidBytes(c.festDayId), 32);
  bytes.set(uuidBytes(c.eventId ?? NO_EVENT), 48);
  bytes.set(c.deviceKey, 64);
  return bytes;
}

function decodeCertificate(bytes: Bytes): PassCertificate | null {
  if (bytes.length !== SIZE || bytes[0] !== 1) return null;
  const view = new DataView(bytes.buffer);
  const category = passCategories[view.getUint8(7)];
  if (!category) return null;
  const event = uuidText(bytes.subarray(48, 64));
  return {
    keyVersion: view.getUint16(1), revision: view.getUint32(3), category, validFrom: view.getUint32(8), validUntil: view.getUint32(12),
    passId: uuidText(bytes.subarray(16, 32)), festDayId: uuidText(bytes.subarray(32, 48)), eventId: event === NO_EVENT ? null : event,
    deviceKey: bytes.slice(64),
  };
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const p256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const p256Sign = { name: 'ECDSA', hash: 'SHA-256' } as const;

/** On the attendee's phone. `credential` is "certificate.signature" as the server returned it. */
export async function makeToken(credential: string, deviceKey: CryptoKey, nowSeconds: number): Promise<string> {
  const head = `${PREFIX}.${credential}.${Math.floor(nowSeconds).toString(36)}`;
  return `${head}.${toBase64Url(new Uint8Array(await subtle.sign(p256Sign, deviceKey, utf8(head))))}`;
}

export type TokenProblem = 'malformed' | 'unknown_key' | 'bad_signature' | 'token_expired';
/** `certificate` is present only once the server's signature has been proved. */
export type TokenCheck = { problem: null; certificate: PassCertificate } | { problem: TokenProblem; certificate?: PassCertificate };

/** `keys`: the server's public keys by version, base64url. No private key is involved. */
export async function checkToken(text: string, keys: ReadonlyMap<number, string>, nowSeconds: number): Promise<TokenCheck> {
  const parts = text.length <= 600 ? text.split('.') : [];
  const [prefix, cert64, sig64, time, device64] = parts;
  const certBytes = cert64 ? fromBase64Url(cert64) : null;
  const signature = sig64 ? fromBase64Url(sig64) : null;
  const deviceSignature = device64 ? fromBase64Url(device64) : null;
  const certificate = certBytes && decodeCertificate(certBytes);
  if (parts.length !== 5 || prefix !== PREFIX || !certificate || signature?.length !== 64 || deviceSignature?.length !== 64
    || !/^[0-9a-z]{1,8}$/.test(time ?? '')) return { problem: 'malformed' };

  const key = keys.get(certificate.keyVersion);
  if (!key) return { problem: 'unknown_key' };
  const server = await subtle.importKey('raw', fromBase64Url(key)!, 'Ed25519', false, ['verify']);
  if (!await subtle.verify('Ed25519', server, signature, certBytes)) return { problem: 'bad_signature' };
  try {
    const device = await subtle.importKey('raw', certificate.deviceKey as Bytes, p256, false, ['verify']);
    if (!await subtle.verify(p256Sign, device, deviceSignature, utf8(parts.slice(0, 4).join('.')))) return { problem: 'bad_signature' };
  } catch { return { problem: 'bad_signature' }; }

  const age = nowSeconds - parseInt(time!, 36);
  if (age > MAX_AGE_SECONDS || age < -CLOCK_SLACK_SECONDS) return { problem: 'token_expired', certificate };
  return { problem: null, certificate };
}

export const scanReasons = ['malformed', 'unknown_key', 'bad_signature', 'token_expired', 'pass_expired', 'wrong_day', 'wrong_event', 'not_on_list',
  'revoked', 'superseded', 'wrong_gate', 'gate_closed', 'outside_hours', 'entry_limit', 'too_soon', 'no_list'] as const;
export type ScanReason = (typeof scanReasons)[number];
