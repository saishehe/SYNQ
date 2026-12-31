import { assignmentBody, crowdBody, festDayBody, gateBody, gatePatch, policyBody, scannerGroupBody, windowBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, found, idParam, log, notify, placeId, range, rows, rule, tx } from '../shared.ts';
import { syncWorkflow } from '../workflow/engine.ts';

export function gateRoutes({ db }: ModuleDeps): Route[] {
  const changed = (trx: Database) => broadcast(trx, 'gates', ['dept:dosh', 'dept:dope', 'admin']);
  const manage = { kind: 'permission', permission: 'gates.manage' } as const;
  const view = { kind: 'permission', permission: 'gates.read' } as const;
  const setCategories = async (trx: Database, id: string, categories: string[]) => {
    await sql`DELETE FROM gate_categories WHERE gate_id = ${id}`.execute(trx);
    await sql`INSERT INTO gate_categories SELECT ${id}, unnest(${[...new Set(categories)]}::text[])`.execute(trx);
  };

  return [
    route({
      method: 'get', path: '/gates', policy: view,
      handler: () => rows(db, sql`SELECT g.id, g.name, g.status, (SELECT map_key FROM buildings WHERE id = g.building_id) AS place, g.congestion_scans_per_minute AS "congestionPerMinute",
        ARRAY(SELECT category FROM gate_categories WHERE gate_id = g.id ORDER BY 1) AS categories,
        coalesce((SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.name) FROM scanner_groups s WHERE s.gate_id = g.id), '[]') AS groups,
        (SELECT level FROM crowd_reports WHERE gate_id = g.id AND created_at > now() - interval '1 hour' ORDER BY created_at DESC LIMIT 1) AS crowd
        FROM gates g ORDER BY g.name`),
    }),
    route({
      method: 'post', path: '/gates', policy: manage, body: gateBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const gate = await found(trx, sql`INSERT INTO gates (name, congestion_scans_per_minute, building_id) VALUES (${body.name}, ${body.congestionPerMinute ?? null}, ${await placeId(trx, body.place)}) RETURNING id`, 'Gate');
        await setCategories(trx, gate.id, body.categories);
        await log(trx, req, principal, 'gate.create', 'gate', gate.id, body);
        await changed(trx);
        res.status(201);
        return gate;
      }),
    }),
    route({
      method: 'patch', path: '/gates/:id', policy: manage, params: idParam, body: gatePatch,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM gates WHERE id = ${params.id} FOR UPDATE`, 'Gate');
        await sql`UPDATE gates SET name = coalesce(${body.name ?? null}, name), status = coalesce(${body.status ?? null}, status)
          ${body.place === undefined ? sql`` : sql`, building_id = ${await placeId(trx, body.place)}`}
          ${body.congestionPerMinute === undefined ? sql`` : sql`, congestion_scans_per_minute = ${body.congestionPerMinute}`} WHERE id = ${params.id}`.execute(trx);
        if (body.categories) await setCategories(trx, params.id, body.categories);
        await log(trx, req, principal, 'gate.update', 'gate', params.id, body);
        await changed(trx);
      }),
    }),
    route({
      method: 'post', path: '/gates/:id/scanner-groups', policy: manage, params: idParam, body: scannerGroupBody,
      handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO scanner_groups (gate_id, name) VALUES (${params.id}, ${body.name}) RETURNING id`, 'Gate');
        await log(trx, req, principal, 'gate.group', 'scanner_group', row.id);
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'get', path: '/fest-days', policy: { kind: 'self' },
      handler: () => rows(db, sql`SELECT id, label, starts_at AS "from", ends_at AS "to" FROM fest_days ORDER BY starts_at`),
    }),
    route({
      method: 'post', path: '/fest-days', policy: manage, body: festDayBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO fest_days (label, starts_at, ends_at) VALUES (${body.label}, ${body.from}, ${body.to}) RETURNING id`, 'Day');
        await log(trx, req, principal, 'fest_day.create', 'fest_day', row.id);
        await broadcast(trx, 'gates', ['members', 'dept:dosh', 'dept:dope', 'admin']);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'get', path: '/entry-windows', policy: view,
      handler: () => rows(db, sql`SELECT w.id, g.name AS gate, d.label AS day, e.title AS event, w.opens_at AS "from", w.closes_at AS "to"
        FROM entry_windows w JOIN gates g ON g.id = w.gate_id JOIN fest_days d ON d.id = w.fest_day_id
        LEFT JOIN events e ON e.id = w.event_id ORDER BY w.opens_at`),
    }),
    /** Events that can be given an entry window */
    route({
      method: 'get', path: '/entry-windows/events', policy: manage,
      handler: () => rows(db, sql`SELECT id, title, starts_at AS "from" FROM events WHERE kind = 'proshow' AND status <> 'cancelled' ORDER BY starts_at`),
    }),
    route({
      method: 'post', path: '/entry-windows', policy: manage, body: windowBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const day = await found(trx, sql`SELECT starts_at, ends_at FROM fest_days WHERE id = ${body.festDayId}`, 'Day');
        if (Date.parse(body.from) < +day.starts_at || Date.parse(body.to) > +day.ends_at) throw rule('The window must fall within the fest day');
        const row = await found(trx, sql`INSERT INTO entry_windows (gate_id, fest_day_id, event_id, opens_at, closes_at)
          VALUES (${body.gateId}, ${body.festDayId}, ${body.eventId ?? null}, ${body.from}, ${body.to}) RETURNING id`, 'Window');
        await log(trx, req, principal, 'gate.window', 'entry_window', row.id, body);
        if (body.eventId) await syncWorkflow(trx, principal.userId, 'event', body.eventId);
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'delete', path: '/entry-windows/:id', policy: manage, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const row = await found(trx, sql`DELETE FROM entry_windows WHERE id = ${params.id} RETURNING event_id`, 'Window');
        await log(trx, req, principal, 'gate.window_delete', 'entry_window', params.id);
        if (row.event_id) await syncWorkflow(trx, principal.userId, 'event', row.event_id);
        await changed(trx);
      }),
    }),
    route({
      method: 'get', path: '/entry-policies', policy: view,
      handler: () => rows(db, sql`SELECT id, name, max_entries AS "maxEntries", reentry_allowed AS "reentryAllowed", min_gap_minutes AS "minGapMinutes" FROM entry_policies ORDER BY name`),
    }),
    // Only DOSH sets re-entry rules (decision D3): Super Admin does not hold this permission.
    route({
      method: 'post', path: '/entry-policies', policy: { kind: 'permission', permission: 'entry_policies.manage' }, body: policyBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO entry_policies (name, max_entries, reentry_allowed, min_gap_minutes, configured_by)
          VALUES (${body.name}, ${body.maxEntries}, ${body.reentryAllowed}, ${body.minGapMinutes}, ${principal.userId}) RETURNING id`, 'Rule');
        await log(trx, req, principal, 'entry_policy.create', 'entry_policy', row.id, body);
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'get', path: '/guards', policy: { kind: 'permission', permission: 'guards.assign' },
      handler: () => rows(db, sql`SELECT id, full_name AS name FROM users WHERE role_key = 'guard' AND status = 'active' ORDER BY full_name`),
    }),
    route({
      method: 'get', path: '/guard-assignments', policy: view,
      handler: () => rows(db, sql`SELECT a.id, u.full_name AS guard, g.name AS gate, s.name AS "group", lower(a.during) AS "from", upper(a.during) AS "to"
        FROM guard_assignments a JOIN users u ON u.id = a.guard_id JOIN scanner_groups s ON s.id = a.scanner_group_id
        JOIN gates g ON g.id = s.gate_id WHERE a.cancelled_at IS NULL AND upper(a.during) > now() ORDER BY lower(a.during)`),
    }),
    route({
      method: 'post', path: '/guard-assignments', policy: { kind: 'permission', permission: 'guards.assign' }, body: assignmentBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM users WHERE id = ${body.guardId} AND role_key = 'guard' AND status = 'active'`, 'Guard');
        const row = await found(trx, sql`INSERT INTO guard_assignments (guard_id, scanner_group_id, during, assigned_by)
          VALUES (${body.guardId}, ${body.scannerGroupId}, ${range(body.from, body.to)}, ${principal.userId}) RETURNING id`, 'Assignment');
        await log(trx, req, principal, 'guard.assign', 'guard_assignment', row.id, body);
        await notify(trx, [body.guardId], { kind: 'gates', title: 'You have a new gate assignment' });
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'delete', path: '/guard-assignments/:id', policy: { kind: 'permission', permission: 'guards.assign' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const row = await found(trx, sql`UPDATE guard_assignments SET cancelled_at = now() WHERE id = ${params.id} AND cancelled_at IS NULL RETURNING guard_id`, 'Assignment');
        await log(trx, req, principal, 'guard.unassign', 'guard_assignment', params.id);
        await notify(trx, [row.guard_id], { kind: 'gates', title: 'A gate assignment was removed' });
        await changed(trx);
      }),
    }),
    route({
      method: 'post', path: '/crowd-reports', policy: { kind: 'permission', permission: 'crowd.report' }, body: crowdBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO crowd_reports (gate_id, space_id, level, source, reported_by)
          VALUES (${body.gateId ?? null}, ${body.spaceId ?? null}, ${body.level}, 'reported', ${principal.userId}) RETURNING id`, 'Report');
        await log(trx, req, principal, 'crowd.report', 'crowd_report', row.id, body);
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    // Real records only. These stay empty until guard phones start sending scans.
    route({
      method: 'get', path: '/gate-activity', policy: view,
      handler: async () => ({
        footfall: await rows(db, sql`SELECT g.name AS gate, date_trunc('hour', s.scanned_at) AS hour, count(*)::int AS entries
          FROM scan_records s JOIN scanner_groups sg ON sg.id = s.scanner_group_id JOIN gates g ON g.id = sg.gate_id
          WHERE s.accepted AND s.scanned_at > now() - interval '7 days' GROUP BY 1, 2 ORDER BY 2 DESC, 1 LIMIT 200`),
        scans: await rows(db, sql`SELECT s.scan_id AS id, g.name AS gate, s.accepted, s.reason, s.scanned_at AS at, s.captured_offline AS offline
          FROM scan_records s JOIN scanner_groups sg ON sg.id = s.scanner_group_id JOIN gates g ON g.id = sg.gate_id ORDER BY s.scanned_at DESC LIMIT 100`),
        conflicts: await rows(db, sql`SELECT id, status, created_at AS at FROM scan_conflicts ORDER BY created_at DESC LIMIT 50`),
      }),
    }),
  ];
}
