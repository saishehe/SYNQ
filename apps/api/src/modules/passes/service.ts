import { createPublicKey, randomBytes } from 'node:crypto';
import { checkToken, fromBase64Url, MIN_GAP_SECONDS, type PassCategory, type ScanReason, type scanBody } from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import type { Principal } from '../../core/principal.ts';
import { hashToken } from '../../core/tokens.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, first, found, log, rows, rule, type Row, tx } from '../shared.ts';
import { publicKeys, type Signer } from './signer.ts';

const seconds = (d: Date | string) => Math.floor(+new Date(d) / 1000);

/** Passes this person may show: their own, their own place in a group, and members of a group they lead who have no account. */
export const mayHold = (userId: string) => sql`(p.owner_id = ${userId} OR p.group_member_id IN (SELECT m.id FROM group_members m JOIN group_bookings g ON g.id = m.group_id
  WHERE m.user_id = ${userId} OR (m.user_id IS NULL AND g.leader_id = ${userId})))`;
const theirs = (userId: string | null) => (userId ? sql`(owner_id = ${userId} OR group_member_id IN (SELECT m.id FROM group_members m JOIN group_bookings g ON g.id = m.group_id
  WHERE m.user_id = ${userId} OR g.leader_id = ${userId}))` : sql`true`);

/**
 * Makes passes match `pass_entitlements`: withdraws those no longer earned, then issues the missing ones.
 * Run for one person when something changes for them, and for everyone by the scheduler.
 * A pass revoked by a person stays revoked: it is never quietly issued again.
 */
export async function syncPasses(trx: Database, userId: string | null = null) {
  const withdrawn = await rows(trx, sql`WITH stale AS (
      SELECT p.id FROM passes p WHERE p.status = 'active' AND p.valid_until > now() AND ${theirs(userId)} AND NOT EXISTS (
        SELECT 1 FROM pass_entitlements x WHERE x.source_id = p.source_id AND x.scope_id = p.scope_id AND x.fest_day_id = p.fest_day_id
          AND x.category = p.category AND x.valid_from = p.valid_from AND x.valid_until = p.valid_until)
      ORDER BY p.id FOR UPDATE)
    UPDATE passes SET status = 'revoked', revoked_reason = 'No longer valid' FROM stale WHERE passes.id = stale.id RETURNING passes.id`);
  const issued = await rows(trx, sql`INSERT INTO passes (fest_day_id, event_id, owner_id, group_member_id, ticket_id, claim_id, invitation_id, category, entry_policy_id, valid_from, valid_until)
    SELECT x.fest_day_id, x.event_id, x.owner_id, x.group_member_id, x.ticket_id, x.claim_id, x.invitation_id, x.category, policy_for(x.event_id, x.category), x.valid_from, x.valid_until
    FROM pass_entitlements x WHERE x.valid_until > now() AND ${theirs(userId)} AND NOT EXISTS (
      SELECT 1 FROM passes p WHERE p.source_id = x.source_id AND p.scope_id = x.scope_id AND (p.status = 'active' OR p.revoked_by IS NOT NULL))
    ON CONFLICT DO NOTHING RETURNING id`);
  return { issued: issued.length, withdrawn: withdrawn.length };
}

/** Accepts only a real point on P-256, so a certificate never carries a key that cannot be checked. */
function deviceKey(text: string) {
  const bytes = fromBase64Url(text);
  try {
    if (bytes?.length !== 65 || bytes[0] !== 4) throw new Error();
    const part = (from: number) => Buffer.from(bytes.subarray(from, from + 32)).toString('base64url');
    createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: part(1), y: part(33) }, format: 'jwk' });
    return bytes;
  } catch { throw new AppError(400, 'invalid_request', 'Some fields are not valid', { publicKey: ['Not a P-256 public key'] }); }
}

/** Ties a pass to one phone. Moving it to another raises the revision, which stops the first phone's codes. */
export async function activatePass(trx: Database, req: Request, p: Principal, signer: Signer, id: string, publicKey: string, move: boolean) {
  const key = deviceKey(publicKey);
  const pass = await found(trx, sql`SELECT p.* FROM passes p WHERE p.id = ${id} AND ${mayHold(p.userId)} FOR UPDATE`, 'Pass');
  if (pass.status !== 'active') throw rule('This pass is no longer valid');
  if (pass.valid_until <= new Date()) throw rule('This pass has expired');
  const current = await first(trx, sql`SELECT id, held_by, public_key FROM pass_devices WHERE pass_id = ${id} AND deactivated_at IS NULL`);
  let revision = pass.revision as number;
  if (!current || current.held_by !== p.userId || !Buffer.from(key).equals(current.public_key)) {
    if (current && !move) throw new AppError(409, 'other_phone', 'This pass is open on another phone');
    if (current) {
      await sql`UPDATE pass_devices SET deactivated_at = now() WHERE id = ${current.id}`.execute(trx);
      revision += 1;
    }
    await sql`INSERT INTO pass_devices (pass_id, held_by, public_key) VALUES (${id}, ${p.userId}, ${Buffer.from(key)})`.execute(trx);
    await log(trx, req, p, current ? 'pass.move_phone' : 'pass.activate', 'pass', id, { revision });
    await broadcast(trx, 'passes', [`user:${p.userId}`]);
  }
  await sql`UPDATE passes SET revision = ${revision}, key_version = ${signer.version} WHERE id = ${id} AND (revision, key_version) IS DISTINCT FROM (${revision}::int, ${signer.version}::int)`.execute(trx);
  return {
    credential: signer.issue({
      passId: id, revision, category: pass.category as PassCategory, festDayId: pass.fest_day_id, eventId: pass.event_id,
      validFrom: seconds(pass.valid_from), validUntil: seconds(pass.valid_until), deviceKey: key,
    }),
    serverTime: Date.now(),
  };
}

/** A guard's phone, named so DOSH can recognise and revoke it. Its credential is shown once. */
export async function registerScanner(trx: Database, req: Request, p: Principal, name: string) {
  const credential = randomBytes(32).toString('base64url');
  const row = await found(trx, sql`INSERT INTO scanner_devices (name, credential_hash, registered_by, lease_expires_at)
    VALUES (${name}, ${hashToken(credential)}, ${p.userId}, now() + interval '12 hours') RETURNING id, lease_expires_at AS "expiresAt"`, 'Scanner');
  await log(trx, req, p, 'scanner.register', 'scanner_device', row.id, { name });
  return { ...row, credential };
}

/** Where a guard is on shift, now or within `aheadMinutes`, and what each gate is admitting. */
export const shiftsNow = (db: Database, guardId: string, aheadMinutes = 0) => rows(db, sql`SELECT s.id AS "scannerGroupId", s.name AS "group", g.id AS "gateId", g.name AS gate, g.status, lower(a.during) AS "from", upper(a.during) AS until,
    coalesce((SELECT json_agg(json_build_object('event', e.title, 'to', w.closes_at) ORDER BY w.closes_at) FROM entry_windows w LEFT JOIN events e ON e.id = w.event_id
      WHERE w.gate_id = g.id AND w.opens_at <= now() AND w.closes_at > now()), '[]') AS admitting
  FROM guard_assignments a JOIN scanner_groups s ON s.id = a.scanner_group_id JOIN gates g ON g.id = s.gate_id
  WHERE a.guard_id = ${guardId} AND a.cancelled_at IS NULL AND a.during && tstzrange(now(), now() + make_interval(mins => ${aheadMinutes}), '[]') ORDER BY lower(a.during) > now(), g.name`);

interface Verdict { passId: string | null; presented: string | null; accepted: boolean; reason: ScanReason | null; windowId?: string | null }

/** The rules, in order. Reached only by a code whose signatures and age have been proved. */
async function judge(trx: Database, code: string, gate: Row, now: Date): Promise<Verdict> {
  const keys = new Map((await publicKeys(trx)).map((k) => [k.version, k.publicKey]));
  const check = await checkToken(code, keys, +now / 1000);
  const cert = check.certificate;
  const refuse = (reason: ScanReason, passId: string | null = null): Verdict => ({ passId, presented: cert?.passId ?? null, accepted: false, reason });
  // The lock makes two gates scanning the same pass take turns, so only one can use the last entry.
  const pass = cert && await first(trx, sql`SELECT p.*, r.max_entries, r.min_gap_minutes FROM passes p JOIN entry_policies r ON r.id = p.entry_policy_id WHERE p.id = ${cert.passId} FOR UPDATE OF p`);
  if (check.problem) return refuse(check.problem, pass?.id);
  if (!cert || !pass) return refuse('not_on_list');
  const no = (reason: ScanReason) => refuse(reason, pass.id);
  if (pass.fest_day_id !== cert.festDayId || pass.event_id !== cert.eventId || pass.category !== cert.category || cert.revision > pass.revision) return no('not_on_list');

  // Dates first: "yesterday's pass" is more use to a guard than "not valid".
  const today = await first(trx, sql`SELECT id FROM fest_days WHERE starts_at <= ${now} AND ends_at > ${now}`);
  if (pass.status === 'active') {
    if (today && today.id !== pass.fest_day_id) return no('wrong_day');
    if (now >= pass.valid_until) return no('pass_expired');
    if (now < pass.valid_from) return no('wrong_day');
  }
  // Asked again now, so a refund, suspension or cancelled show counts at once.
  if (pass.status !== 'active' || !await first(trx, sql`SELECT 1 FROM pass_entitlements WHERE source_id = ${pass.source_id} AND scope_id = ${pass.scope_id}
    AND fest_day_id = ${pass.fest_day_id} AND category = ${pass.category}`)) return no('revoked');
  if (cert.revision < pass.revision) return no('superseded');

  if (gate.status !== 'open') return no('gate_closed');
  const windows = await rows(trx, sql`SELECT id, gate_id, event_id, opens_at <= ${now} AND closes_at > ${now} AS open FROM entry_windows WHERE fest_day_id = ${pass.fest_day_id}`);
  const here = windows.filter((w) => w.gate_id === gate.id);
  const admits = here.find((w) => w.open && w.event_id === pass.event_id);
  if (!admits) {
    if (here.some((w) => w.open && w.event_id)) return no('wrong_event'); // this gate is admitting to another show
    if (here.some((w) => w.event_id === pass.event_id)) return no('outside_hours');
    if (pass.event_id && here.some((w) => w.open)) return no('wrong_event'); // a show pass is not campus entry
    return no(windows.some((w) => w.event_id === pass.event_id) ? 'wrong_gate' : 'outside_hours');
  }
  if (!await first(trx, sql`SELECT 1 FROM gate_categories WHERE gate_id = ${gate.id} AND category = ${pass.category}`)) return no('wrong_gate');
  const limited = await rows(trx, sql`SELECT scanner_group_id AS id FROM pass_scanner_groups WHERE pass_id = ${pass.id}`);
  if (limited.length && !limited.some((g) => g.id === gate.groupId)) return no('wrong_gate');

  // A repeated scan is judged by the rule DOSH set for this pass. Only entries that were allowed count.
  const used = await found(trx, sql`SELECT count(*)::int AS n, max(scanned_at) AS last FROM scan_records WHERE pass_id = ${pass.id} AND accepted`, 'Entries');
  if (used.n >= pass.max_entries) return no('entry_limit');
  // Never less than one code's lifetime, so even with re-entry a shared screenshot cannot be the second entry.
  if (used.last && +now - +used.last < Math.max(pass.min_gap_minutes * 60, MIN_GAP_SECONDS) * 1000) return no('too_soon');
  return { passId: pass.id, presented: cert.passId, accepted: true, reason: null, windowId: admits.id };
}

/** Exactly what a guard may see (D4): the result, the category and the initials. Never a name, ID, phone or profile. */
const describeScan = (trx: Database, scanId: string) => found(trx, sql`SELECT s.scan_id AS id, s.accepted, s.reason, s.scanned_at AS at, p.category, coalesce(m.initials, u.initials) AS initials,
    e.title AS event, d.label AS day, r.max_entries AS "maxEntries", r.min_gap_minutes AS "minGapMinutes",
    CASE WHEN p.id IS NOT NULL THEN (SELECT count(*)::int FROM scan_records x WHERE x.pass_id = p.id AND x.accepted AND x.scanned_at <= s.scanned_at) END AS entries
  FROM scan_records s LEFT JOIN passes p ON p.id = s.pass_id LEFT JOIN users u ON u.id = p.owner_id LEFT JOIN group_members m ON m.id = p.group_member_id
  LEFT JOIN events e ON e.id = p.event_id LEFT JOIN fest_days d ON d.id = p.fest_day_id LEFT JOIN entry_policies r ON r.id = p.entry_policy_id WHERE s.scan_id = ${scanId}`, 'Scan');

/** Decides one scan and records it, refused or not. Sending the same scan ID again returns the first answer. */
export async function scanPass(db: Database, p: Principal, body: z.infer<typeof scanBody>) {
  return tx(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${body.scanId}, 0))`.execute(trx);
    const device = await first(trx, sql`SELECT id FROM scanner_devices WHERE id = ${body.deviceId} AND credential_hash = ${hashToken(body.credential)}
      AND registered_by = ${p.userId} AND revoked_at IS NULL AND lease_expires_at > now()`);
    if (!device) throw new AppError(403, 'scanner_refused', 'Set up this phone as a scanner again');
    const earlier = await first(trx, sql`SELECT guard_id, device_id FROM scan_records WHERE scan_id = ${body.scanId}`);
    if (earlier) {
      if (earlier.guard_id !== p.userId || earlier.device_id !== body.deviceId) throw new AppError(409, 'id_reused', 'That scan ID was already used');
      return describeScan(trx, body.scanId);
    }
    const gate = (await shiftsNow(trx, p.userId)).find((s) => s.scannerGroupId === body.scannerGroupId);
    if (!gate) throw new AppError(403, 'not_on_shift', 'You are not on shift at this gate now');
    const now = new Date();
    const v = await judge(trx, body.code, { id: gate.gateId, status: gate.status, groupId: body.scannerGroupId }, now);
    await sql`INSERT INTO scan_records (scan_id, presented_pass_id, pass_id, device_id, guard_id, scanner_group_id, entry_window_id, accepted, reason, captured_offline, scanned_at)
      VALUES (${body.scanId}, ${v.presented}, ${v.passId}, ${body.deviceId}, ${p.userId}, ${body.scannerGroupId}, ${v.windowId ?? null}, ${v.accepted}, ${v.reason}, false, ${now})`.execute(trx);
    await sql`UPDATE scanner_devices SET last_sync_at = now() WHERE id = ${body.deviceId}`.execute(trx);
    const owner = v.accepted && await first(trx, sql`SELECT coalesce(p.owner_id, m.user_id, g.leader_id) AS id FROM passes p LEFT JOIN group_members m ON m.id = p.group_member_id
      LEFT JOIN group_bookings g ON g.id = m.group_id WHERE p.id = ${v.passId}`);
    await broadcast(trx, 'gates', ['dept:dosh', 'admin', ...(owner ? [`user:${owner.id}`] : [])]);
    return describeScan(trx, body.scanId);
  });
}
