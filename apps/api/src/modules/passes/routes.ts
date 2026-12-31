import { activateBody, entryRuleBody, gateListBody, passGroupsBody, reasonBody, scanBody, scannerBody, syncBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, found, idParam, log, notify, rows, rule, tx } from '../shared.ts';
import { listConflicts, makeGateList, resolveConflict, syncScans } from './offline.ts';
import { activatePass, mayHold, registerScanner, scanPass, shiftsNow, syncPasses } from './service.ts';
import { createSigner, publicKeys, signerMissing } from './signer.ts';

const versionParam = z.object({ version: z.coerce.number().int().min(1).max(65535) });
const holder = sql`coalesce(m.full_name, u.full_name)`;
const passFrom = sql`passes p JOIN fest_days d ON d.id = p.fest_day_id JOIN entry_policies r ON r.id = p.entry_policy_id LEFT JOIN events e ON e.id = p.event_id
  LEFT JOIN users u ON u.id = p.owner_id LEFT JOIN group_members m ON m.id = p.group_member_id LEFT JOIN tickets t ON t.id = p.ticket_id LEFT JOIN ticket_orders o ON o.id = t.order_id
  LEFT JOIN group_bookings g ON g.id = m.group_id`;
const passColumns = sql`p.id, p.category, d.label AS day, e.title AS event, p.valid_from AS "validFrom", p.valid_until AS "validUntil", p.status, p.revoked_reason AS "revokedReason",
  coalesce(g.reference, o.reference) AS reference, r.max_entries AS "maxEntries", r.min_gap_minutes AS "minGapMinutes",
  (SELECT count(*)::int FROM scan_records s WHERE s.pass_id = p.id AND s.accepted) AS entries`;

export function passRoutes({ db, config }: ModuleDeps): Route[] {
  const signer = createSigner(config);
  const own = { kind: 'permission', permission: 'passes.own' } as const;
  const guard = { kind: 'permission', permission: 'scans.submit' } as const;
  const manage = { kind: 'permission', permission: 'passes.manage' } as const;
  return [
    // ---- Attendees
    route({
      method: 'get', path: '/me/passes', policy: own,
      handler: ({ principal }) => tx(db, async (trx) => {
        await syncPasses(trx, principal.userId);
        // A pass withdrawn automatically has a replacement or no longer applies; one revoked by a person is explained.
        return rows(trx, sql`SELECT ${passColumns}, m.full_name AS member,
          EXISTS (SELECT 1 FROM pass_devices x WHERE x.pass_id = p.id AND x.deactivated_at IS NULL) AS activated,
          coalesce((SELECT json_agg(json_build_object('name', y.name, 'from', w.opens_at, 'to', w.closes_at) ORDER BY w.opens_at) FROM entry_windows w JOIN gates y ON y.id = w.gate_id
            JOIN gate_categories c ON c.gate_id = y.id AND c.category = p.category WHERE w.fest_day_id = p.fest_day_id AND w.event_id IS NOT DISTINCT FROM p.event_id
            AND (NOT EXISTS (SELECT 1 FROM pass_scanner_groups l WHERE l.pass_id = p.id)
              OR EXISTS (SELECT 1 FROM pass_scanner_groups l JOIN scanner_groups sg ON sg.id = l.scanner_group_id WHERE l.pass_id = p.id AND sg.gate_id = y.id))), '[]') AS gates
          FROM ${passFrom} WHERE ${mayHold(principal.userId)} AND p.valid_until > now() AND (p.status = 'active' OR p.revoked_by IS NOT NULL)
          ORDER BY p.valid_from, p.event_id NULLS FIRST, m.full_name`);
      }),
    }),
    route({
      method: 'post', path: '/me/passes/:id/activate', policy: own, params: idParam, body: activateBody,
      handler: async ({ params, body, principal, req }) => {
        if (!signer) throw signerMissing();
        await signer.register(db);
        return tx(db, (trx) => activatePass(trx, req, principal, signer, params.id, body.publicKey, body.move ?? false));
      },
    }),

    // ---- Guards. Public keys only: nothing here could be used to make a pass.
    route({
      method: 'get', path: '/guard/station', policy: guard,
      handler: async ({ principal }) => ({ keys: await publicKeys(db), shifts: await shiftsNow(db, principal.userId, 120), serverTime: Date.now() }),
    }),
    route({
      method: 'post', path: '/guard/scanner', policy: guard, body: scannerBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        res.status(201);
        return registerScanner(trx, req, principal, body.name);
      }),
    }),
    route({ method: 'post', path: '/guard/scans', policy: guard, body: scanBody, handler: ({ body, principal }) => scanPass(db, principal, body) }),

    // ---- Without a connection: a signed list to judge by, and what the phone decided meanwhile
    route({
      method: 'post', path: '/guard/list', policy: guard, body: gateListBody,
      handler: async ({ body, principal }) => {
        if (!signer) throw signerMissing();
        await signer.register(db);
        return makeGateList(db, principal, signer, body);
      },
    }),
    route({ method: 'post', path: '/guard/scans/sync', policy: guard, body: syncBody, handler: ({ body, principal }) => syncScans(db, principal, body) }),

    // ---- DOSH
    route({ method: 'get', path: '/scan-conflicts', policy: { kind: 'permission', permission: 'scan_conflicts.manage' }, handler: () => listConflicts(db) }),
    route({
      method: 'post', path: '/scan-conflicts/:id/resolve', policy: { kind: 'permission', permission: 'scan_conflicts.manage' }, params: idParam, body: reasonBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => resolveConflict(trx, req, principal, params.id, body.reason)),
    }),
    route({
      method: 'get', path: '/entry-rules', policy: { kind: 'permission', permission: 'gates.read' },
      handler: () => rows(db, sql`SELECT x.id, x.event_id AS "eventId", e.title AS event, x.category, r.name AS policy, r.max_entries AS "maxEntries", r.min_gap_minutes AS "minGapMinutes"
        FROM entry_rules x JOIN entry_policies r ON r.id = x.policy_id LEFT JOIN events e ON e.id = x.event_id ORDER BY e.title NULLS FIRST, x.category NULLS FIRST`),
    }),
    // The only way to allow re-entry. Super Admin does not hold this permission (D3).
    route({
      method: 'put', path: '/entry-rules', policy: { kind: 'permission', permission: 'entry_policies.manage' }, body: entryRuleBody,
      handler: ({ body, principal, req }) => tx(db, async (trx) => {
        if (body.eventId) await found(trx, sql`SELECT id FROM events WHERE id = ${body.eventId} AND kind = 'proshow'`, 'Pro-show');
        await sql`DELETE FROM entry_rules WHERE event_id IS NOT DISTINCT FROM ${body.eventId}::uuid AND category IS NOT DISTINCT FROM ${body.category}::text`.execute(trx);
        if (body.policyId) await sql`INSERT INTO entry_rules (event_id, category, policy_id, set_by) VALUES (${body.eventId}, ${body.category}, ${body.policyId}, ${principal.userId})`.execute(trx);
        // Passes already issued follow the new rule from now on.
        await sql`UPDATE passes SET entry_policy_id = policy_for(event_id, category) WHERE status = 'active' AND valid_until > now()
          AND event_id IS NOT DISTINCT FROM ${body.eventId}::uuid AND entry_policy_id <> policy_for(event_id, category)`.execute(trx);
        await log(trx, req, principal, 'entry_rule.set', 'entry_rule', body.eventId ?? 'campus', body);
        await broadcast(trx, 'gates', ['dept:dosh', 'admin', 'members']);
      }),
    }),
    route({
      method: 'get', path: '/scanner-devices', policy: { kind: 'permission', permission: 'guards.assign' },
      handler: () => rows(db, sql`SELECT x.id, x.name, u.full_name AS guard, x.lease_expires_at AS "expiresAt", x.last_sync_at AS "lastUsed" FROM scanner_devices x
        JOIN users u ON u.id = x.registered_by WHERE x.revoked_at IS NULL AND x.lease_expires_at > now() ORDER BY x.created_at DESC`),
    }),
    route({
      method: 'post', path: '/scanner-devices/:id/revoke', policy: { kind: 'permission', permission: 'guards.assign' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`UPDATE scanner_devices SET revoked_at = now() WHERE id = ${params.id} AND revoked_at IS NULL RETURNING id`, 'Scanner');
        await log(trx, req, principal, 'scanner.revoke', 'scanner_device', params.id);
        await broadcast(trx, 'gates', ['dept:dosh', 'admin']);
      }),
    }),

    // ---- Super Admin
    route({
      method: 'get', path: '/passes', policy: manage, query: z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(100) }),
      handler: ({ query }) => rows(db, sql`SELECT ${passColumns}, ${holder} AS holder, p.revision, p.revoked_by IS NOT NULL AS "byHand",
          ARRAY(SELECT scanner_group_id FROM pass_scanner_groups WHERE pass_id = p.id) AS "scannerGroupIds"
        FROM ${passFrom} WHERE strpos(lower(concat_ws(' ', ${holder}, u.email, u.student_id, g.reference, o.reference, g.name)), lower(${query.q})) > 0 AND (p.status = 'active' OR p.revoked_by IS NOT NULL)
        ORDER BY p.valid_from, holder LIMIT 200`),
    }),
    route({
      method: 'post', path: '/passes/:id/revoke', policy: manage, params: idParam, body: reasonBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const row = await found(trx, sql`UPDATE passes SET status = 'revoked', revoked_reason = ${body.reason}, revoked_by = ${principal.userId}
          WHERE id = ${params.id} AND status = 'active' RETURNING owner_id`, 'Pass');
        await log(trx, req, principal, 'pass.revoke', 'pass', params.id, body);
        await notify(trx, [row.owner_id], { kind: 'passes', title: 'One of your passes was withdrawn', body: body.reason, link: '/passes' });
      }),
    }),
    route({
      method: 'post', path: '/passes/:id/reinstate', policy: manage, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const pass = await found(trx, sql`SELECT * FROM passes WHERE id = ${params.id} AND status = 'revoked' AND revoked_by IS NOT NULL FOR UPDATE`, 'Withdrawn pass');
        if (!(await rows(trx, sql`SELECT 1 FROM pass_entitlements WHERE source_id = ${pass.source_id} AND scope_id = ${pass.scope_id}`)).length) throw rule('The holder is no longer entitled to this pass');
        // A new revision, so codes from before it was withdrawn stay refused until the phone fetches the pass again.
        await sql`UPDATE passes SET status = 'active', revoked_reason = NULL, revoked_by = NULL, revision = revision + 1 WHERE id = ${params.id}`.execute(trx);
        await log(trx, req, principal, 'pass.reinstate', 'pass', params.id);
        await notify(trx, [pass.owner_id], { kind: 'passes', title: 'Your pass is valid again', link: '/passes' });
      }),
    }),
    /** Limits one pass to chosen scanner groups. Empty: any gate that admits its category. */
    route({
      method: 'put', path: '/passes/:id/scanner-groups', policy: manage, params: idParam, body: passGroupsBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM passes WHERE id = ${params.id} FOR UPDATE`, 'Pass');
        await sql`DELETE FROM pass_scanner_groups WHERE pass_id = ${params.id}`.execute(trx);
        await sql`INSERT INTO pass_scanner_groups SELECT ${params.id}, unnest(${[...new Set(body.scannerGroupIds)]}::uuid[])`.execute(trx);
        await log(trx, req, principal, 'pass.limit_gates', 'pass', params.id, body);
      }),
    }),
    route({
      method: 'get', path: '/signing-keys', policy: manage,
      handler: () => rows(db, sql`SELECT version, status, created_at AS at, (SELECT count(*)::int FROM passes WHERE key_version = version AND status = 'active' AND valid_until > now()) AS passes FROM signing_keys ORDER BY version DESC`),
    }),
    // For a leaked key, after the server has moved to a new one. Phones fetch a fresh certificate the next time a pass is opened online.
    route({
      method: 'post', path: '/signing-keys/:version/revoke', policy: manage, params: versionParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const key = await found(trx, sql`SELECT status FROM signing_keys WHERE version = ${params.version} FOR UPDATE`, 'Key');
        if (key.status === 'active') throw rule('This key is in use. Start the server with a new key first');
        await sql`UPDATE signing_keys SET status = 'revoked' WHERE version = ${params.version}`.execute(trx);
        await log(trx, req, principal, 'signing_key.revoke', 'signing_key', String(params.version));
      }),
    }),
  ];
}
