import { randomUUID } from 'node:crypto';
import { checkToken, type gateListBody, type GateList, MIN_GAP_SECONDS, type syncBody, type SyncOutcome, toBase64Url } from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import type { Principal } from '../../core/principal.ts';
import { hashToken } from '../../core/tokens.ts';
import type { Database } from '../../db/client.ts';
import { broadcast, first, found, holdersOf, log, notify, rows, rule, type Row, tx } from '../shared.ts';
import { shiftsNow } from './service.ts';
import { publicKeys, type Signer } from './signer.ts';

const seconds = (d: Date | string) => Math.floor(+new Date(d) / 1000);

/** The guard's own phone, not switched off. Its lease is checked by the caller: scans made during it may arrive after it. */
async function ownDevice(db: Database, p: Principal, body: { deviceId: string; credential: string }) {
  const device = await first(db, sql`SELECT id, created_at, lease_expires_at FROM scanner_devices
    WHERE id = ${body.deviceId} AND credential_hash = ${hashToken(body.credential)} AND registered_by = ${p.userId} AND revoked_at IS NULL`);
  if (!device) throw new AppError(403, 'scanner_refused', 'This phone may no longer scan. Ask DOSH');
  return device;
}

/** Everything one gate needs for its current fest day, or the next one. Signed, and usable until the shift, the day or the phone's lease ends. */
export async function makeGateList(db: Database, p: Principal, signer: Signer, body: z.infer<typeof gateListBody>) {
  // One snapshot, so the passes, windows and entry counts agree with each other.
  const made = await db.transaction().setIsolationLevel('repeatable read').execute(async (trx) => {
    const device = await ownDevice(trx, p, body);
    if (device.lease_expires_at <= new Date()) throw new AppError(403, 'scanner_refused', 'Set up this phone as a scanner again');
    const shift = (await shiftsNow(trx, p.userId, 120)).find((s) => s.scannerGroupId === body.scannerGroupId);
    if (!shift) throw new AppError(403, 'not_on_shift', 'You are not on shift at this gate');
    const day = await first(trx, sql`SELECT id, label, starts_at, ends_at FROM fest_days WHERE ends_at > now() ORDER BY starts_at LIMIT 1`);
    if (!day) throw rule('No fest day has been set up');

    const windows = await rows(trx, sql`SELECT w.id, w.gate_id, w.event_id, e.title, w.opens_at, w.closes_at FROM entry_windows w LEFT JOIN events e ON e.id = w.event_id WHERE w.fest_day_id = ${day.id} ORDER BY w.opens_at`);
    const here = windows.filter((w) => w.gate_id === shift.gateId);
    const categories = (await rows(trx, sql`SELECT category FROM gate_categories WHERE gate_id = ${shift.gateId}`)).map((c) => c.category);
    const passes = await rows(trx, sql`SELECT p.id, p.revision, coalesce(m.initials, u.initials) AS initials, r.max_entries, r.min_gap_minutes,
        CASE WHEN p.status <> 'active' OR x.source_id IS NULL THEN 1
          WHEN EXISTS (SELECT 1 FROM pass_scanner_groups l WHERE l.pass_id = p.id) AND NOT EXISTS (SELECT 1 FROM pass_scanner_groups l WHERE l.pass_id = p.id AND l.scanner_group_id = ${body.scannerGroupId}) THEN 2
          ELSE 0 END AS state, coalesce(s.n, 0) AS used, s.last
      FROM passes p JOIN entry_policies r ON r.id = p.entry_policy_id LEFT JOIN users u ON u.id = p.owner_id LEFT JOIN group_members m ON m.id = p.group_member_id
      LEFT JOIN pass_entitlements x ON x.source_id = p.source_id AND x.scope_id = p.scope_id AND x.fest_day_id = p.fest_day_id AND x.category = p.category
      -- This phone counts its own entries itself.
      LEFT JOIN (SELECT pass_id, count(*)::int AS n, max(scanned_at) AS last FROM scan_records WHERE accepted AND device_id <> ${device.id} GROUP BY pass_id) s ON s.pass_id = p.id
      WHERE p.fest_day_id = ${day.id} AND ((p.status = 'active' AND p.category = ANY(${categories}::text[])
        AND (p.event_id = ANY(${here.filter((w) => w.event_id).map((w) => w.event_id)}::uuid[]) OR (p.event_id IS NULL AND ${here.some((w) => !w.event_id)}))
        -- Withdrawn passes, whatever gate they were for, so the guard is told the real reason. Only if a phone ever held them.
        ) OR (p.status <> 'active' AND p.key_version IS NOT NULL))`);

    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${body.scannerGroupId}, 2))`.execute(trx);
    const list: GateList = {
      v: 1, id: randomUUID(), version: 0, deviceId: device.id,
      scannerGroupId: body.scannerGroupId, group: shift.group, gateId: shift.gateId, gate: shift.gate, open: shift.status === 'open', categories,
      day: { id: day.id, label: day.label, from: seconds(day.starts_at), to: seconds(day.ends_at) },
      shift: { from: seconds(shift.from), to: seconds(shift.until) },
      windows: here.map((w) => ({ id: w.id, eventId: w.event_id, event: w.title, from: seconds(w.opens_at), to: seconds(w.closes_at) })),
      elsewhere: [...new Set(windows.filter((w) => w.gate_id !== shift.gateId).map((w) => w.event_id as string | null))],
      madeAt: seconds(new Date()), expiresAt: Math.min(seconds(day.ends_at), seconds(shift.until), seconds(device.lease_expires_at)),
      passes: passes.map((x) => [x.id, x.revision, x.initials, x.state, x.max_entries, x.min_gap_minutes, x.used, x.last ? seconds(x.last) : 0]),
    };
    // The number comes from a sequence of rows other phones may be adding, so it is taken outside this snapshot's view.
    list.version = (await found(db, sql`SELECT coalesce(max(version), 0) + 1 AS n FROM gate_manifests WHERE scanner_group_id = ${body.scannerGroupId} AND fest_day_id = ${day.id}`, 'Version')).n;
    const text = JSON.stringify(list);
    const signature = signer.signList(text);
    await sql`INSERT INTO gate_manifests (id, scanner_group_id, fest_day_id, version, pass_count, key_version, signature)
      VALUES (${list.id}, ${body.scannerGroupId}, ${day.id}, ${list.version}, ${list.passes.length}, ${signer.version}, ${signature})`.execute(trx);
    return { list: text, signature: toBase64Url(signature), keyVersion: signer.version, keys: await publicKeys(trx), serverTime: Date.now() };
  });
  // Outside the snapshot: two downloads at once by one phone would otherwise clash on this row.
  await sql`UPDATE scanner_devices SET last_sync_at = now() WHERE id = ${body.deviceId}`.execute(db);
  return made;
}

type OfflineScan = z.infer<typeof syncBody>['scans'][number];
const refused = (scanId: string, message: string): SyncOutcome => ({ scanId, outcome: 'rejected', message });

/**
 * Takes in what a phone decided on its own. Each scan has its own transaction and answer, and its ID makes a repeat harmless.
 * An entry that broke a rule is kept, because the person did go in, and is flagged for DOSH.
 */
export async function syncScans(db: Database, p: Principal, body: z.infer<typeof syncBody>): Promise<{ results: SyncOutcome[] }> {
  const device = await ownDevice(db, p, body);
  // Every key ever used: a scan made before a key was withdrawn is still a real entry.
  const keys = new Map((await rows(db, sql`SELECT version, public_key FROM signing_keys`)).map((k) => [k.version as number, toBase64Url(k.public_key)]));
  const results: SyncOutcome[] = [];
  let flags = 0;
  for (const scan of body.scans) {
    const { outcome, flagged } = await tx(db, (trx) => saveScan(trx, p, device, keys, scan));
    results.push(outcome);
    flags += flagged;
  }
  await tx(db, async (trx) => {
    await sql`UPDATE scanner_devices SET last_sync_at = now() WHERE id = ${device.id}`.execute(trx);
    if (flags) {
      const about = { kind: 'gates', title: `${flags} ${flags === 1 ? 'entry needs' : 'entries need'} review`, body: 'Found when an offline scanner reconnected' };
      const admins = (await rows(trx, sql`SELECT id FROM users WHERE role_key = 'super_admin' AND status = 'active'`)).map((x) => x.id as string);
      await notify(trx, (await holdersOf(trx, 'scan_conflicts.manage')).filter((id) => !admins.includes(id)), { ...about, link: '/dept/dosh/gates' });
      await notify(trx, admins, { ...about, link: '/admin/tools/gates' });
    }
    if (results.some((r) => r.outcome === 'created') || flags) await broadcast(trx, 'gates', ['dept:dosh', 'admin']);
  });
  return { results };
}

async function saveScan(trx: Database, p: Principal, device: Row, keys: Map<number, string>, scan: OfflineScan): Promise<{ outcome: SyncOutcome; flagged: number }> {
  const answer = (outcome: SyncOutcome, flagged = 0) => ({ outcome, flagged });
  const at = new Date(scan.scannedAt);
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${scan.scanId}, 0))`.execute(trx); // the same lock an online scan takes
  const earlier = await first(trx, sql`SELECT device_id, pass_id, accepted FROM scan_records WHERE scan_id = ${scan.scanId}`);
  if (earlier) {
    if (earlier.device_id !== device.id) return answer(refused(scan.scanId, 'That scan ID belongs to another phone'));
    // The server had refused this very scan, but its answer never arrived and the phone let the person in.
    const flagged = scan.accepted && !earlier.accepted && earlier.pass_id ? await flag(trx, 'overruled', earlier.pass_id, null, scan.scanId) : 0;
    return answer({ scanId: scan.scanId, outcome: 'duplicate' }, flagged);
  }
  // The times are the phone's own, corrected by the server's clock when it last heard it.
  if (+at > Date.now() + 60_000) return answer(refused(scan.scanId, 'The time of this scan is in the future'));
  if (+at < +device.created_at - 60_000 || at > device.lease_expires_at) return answer(refused(scan.scanId, 'This phone was not set up to scan at that time'));
  if (!await first(trx, sql`SELECT 1 FROM guard_assignments WHERE guard_id = ${p.userId} AND scanner_group_id = ${scan.scannerGroupId} AND during @> ${at}::timestamptz`)) return answer(refused(scan.scanId, 'You were not on shift at that gate at that time'));
  if (scan.listId && !await first(trx, sql`SELECT 1 FROM gate_manifests WHERE id = ${scan.listId} AND scanner_group_id = ${scan.scannerGroupId}`)) return answer(refused(scan.scanId, 'That gate list is not known'));

  // The phone's word is not enough: an entry counts against a pass only if the code really was that pass, at that time.
  const check = await checkToken(scan.code, keys, +at / 1000);
  const cert = check.certificate;
  const pass = cert && await first(trx, sql`SELECT p.id, p.status, p.updated_at, r.max_entries, r.min_gap_minutes FROM passes p JOIN entry_policies r ON r.id = p.entry_policy_id WHERE p.id = ${cert.passId} FOR UPDATE OF p`);
  if (scan.accepted && (check.problem || !pass || !scan.listId)) return answer(refused(scan.scanId, 'The code in this scan could not be verified'));
  const window = scan.windowId && await first(trx, sql`SELECT w.id FROM entry_windows w JOIN scanner_groups g ON g.gate_id = w.gate_id WHERE w.id = ${scan.windowId} AND g.id = ${scan.scannerGroupId}`);
  await sql`INSERT INTO scan_records (scan_id, presented_pass_id, pass_id, device_id, guard_id, scanner_group_id, entry_window_id, manifest_id, accepted, reason, captured_offline, scanned_at)
    VALUES (${scan.scanId}, ${cert?.passId ?? null}, ${pass?.id ?? null}, ${device.id}, ${p.userId}, ${scan.scannerGroupId}, ${window ? window.id : null}, ${scan.listId}, ${scan.accepted}, ${scan.reason}, true, ${at})`.execute(trx);
  if (!scan.accepted || !pass) return answer({ scanId: scan.scanId, outcome: 'created' });

  let flagged = 0;
  if (pass.status === 'revoked' && pass.updated_at < at) flagged += await flag(trx, 'withdrawn', pass.id, null, scan.scanId);
  // The pass is locked, so entries arriving from several phones at once are compared one after another.
  const entries = await rows(trx, sql`SELECT scan_id, scanned_at FROM scan_records WHERE pass_id = ${pass.id} AND accepted ORDER BY scanned_at, received_at, scan_id`);
  const mine = entries.findIndex((e) => e.scan_id === scan.scanId);
  const [before, after] = [entries[mine - 1], entries[mine + 1]];
  const gap = Math.max(pass.min_gap_minutes * 60, MIN_GAP_SECONDS) * 1000;
  const near = (e: Row | undefined) => !!e && Math.abs(+e.scanned_at - +at) < gap;
  if (entries.length > pass.max_entries || near(before) || near(after)) {
    const beside = near(after) && !near(before) ? after! : before ?? after!;
    const [one, two] = beside === before ? [beside.scan_id, scan.scanId] : [scan.scanId, beside.scan_id];
    flagged += await flag(trx, 'duplicate', pass.id, one, two);
  }
  return answer({ scanId: scan.scanId, outcome: 'created' }, flagged);
}

async function flag(trx: Database, kind: 'duplicate' | 'withdrawn' | 'overruled', passId: string, firstScan: string | null, secondScan: string) {
  const made = await first(trx, sql`INSERT INTO scan_conflicts (kind, pass_id, first_scan_id, second_scan_id) VALUES (${kind}, ${passId}, ${firstScan}, ${secondScan}) ON CONFLICT DO NOTHING RETURNING id`);
  if (!made) return 0;
  const message = { duplicate: 'One pass was admitted more often than allowed', withdrawn: 'A withdrawn pass was admitted offline', overruled: 'A phone admitted a pass the server had refused' }[kind];
  await sql`INSERT INTO alerts (kind, severity, dedupe_key, message, entity_type, entity_id) VALUES ('scan_conflict', 'warning', ${`conflict:${made.id}`}, ${message}, 'scan_conflict', ${made.id})
    ON CONFLICT (dedupe_key) WHERE resolved_at IS NULL DO NOTHING`.execute(trx);
  return 1;
}

const scanDetail = (id: string) => sql`(SELECT json_build_object('gate', g.name, 'at', s.scanned_at, 'phone', d.name, 'guard', u.full_name, 'offline', s.captured_offline)
  FROM scan_records s JOIN scanner_groups sg ON sg.id = s.scanner_group_id JOIN gates g ON g.id = sg.gate_id JOIN scanner_devices d ON d.id = s.device_id JOIN users u ON u.id = s.guard_id WHERE s.scan_id = ${sql.ref(id)})`;
export const listConflicts = (db: Database) => rows(db, sql`SELECT c.id, c.kind, c.status, c.resolution, r.full_name AS "resolvedBy", c.created_at AS "foundAt", p.category, coalesce(m.initials, h.initials) AS initials,
    e.title AS event, y.label AS day, l.max_entries AS "maxEntries", ${scanDetail('c.first_scan_id')} AS first, ${scanDetail('c.second_scan_id')} AS second
  FROM scan_conflicts c JOIN passes p ON p.id = c.pass_id JOIN fest_days y ON y.id = p.fest_day_id JOIN entry_policies l ON l.id = p.entry_policy_id LEFT JOIN events e ON e.id = p.event_id
  LEFT JOIN users h ON h.id = p.owner_id LEFT JOIN group_members m ON m.id = p.group_member_id LEFT JOIN users r ON r.id = c.resolved_by ORDER BY c.status = 'open' DESC, c.created_at DESC LIMIT 200`);

export async function resolveConflict(trx: Database, req: Request, p: Principal, id: string, resolution: string) {
  const row = await found(trx, sql`UPDATE scan_conflicts SET status = 'resolved', resolution = ${resolution}, resolved_by = ${p.userId}, resolved_at = now() WHERE id = ${id} AND status = 'open' RETURNING pass_id`, 'Open conflict');
  await sql`UPDATE alerts SET resolved_at = now() WHERE dedupe_key = ${`conflict:${id}`} AND resolved_at IS NULL`.execute(trx);
  await log(trx, req, p, 'scan_conflict.resolve', 'scan_conflict', id, { resolution, passId: row.pass_id });
  await broadcast(trx, 'gates', ['dept:dosh', 'admin']);
}
