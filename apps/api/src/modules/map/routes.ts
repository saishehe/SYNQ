import { FOOD_AREA, type MapLayers, pathKeys } from '@atmos/contracts/campus';
import { routeRuleBody } from '@atmos/contracts';
import { type RawBuilder, sql } from 'kysely';
import { holds, type Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, found, idParam, log, rows, rule, tx } from '../shared.ts';

/** Every kind of entry this person holds: more than one is possible, such as a Gold ticket and an invitation. */
async function passesOf(db: Database, p: Principal | null): Promise<string[]> {
  if (p?.role === 'student') return ['student'];
  if (p?.role !== 'guest') return [];
  return (await rows<{ category: string }>(db, sql`
    SELECT category FROM guest_invitations WHERE accepted_by = ${p.userId} AND revoked_at IS NULL
    UNION SELECT k.key FROM tickets t JOIN ticket_types k ON k.id = t.ticket_type_id LEFT JOIN group_members m ON m.id = t.group_member_id
      WHERE ${p.userId} IN (t.holder_id, m.user_id) AND t.status = 'active'`)).map((r) => r.category);
}

/**
 * The campus map's live layers. What a person may not see is never sent, so there is nothing to hide on the screen.
 * Without a sign-in: published events, open stalls, gate names and routes. No counts, no people.
 */
export async function mapLayers(db: Database, p: Principal | null): Promise<MapLayers> {
  const only = <T>(allowed: boolean, query: RawBuilder<unknown>) => (allowed ? rows<T>(db, query) : Promise.resolve(undefined));
  const may = (permission: Parameters<typeof holds>[1]) => !!p && holds(p, permission);
  /** The people who run the routes are not led around them. */
  const staff = p?.role === 'super_admin' || p?.role === 'guard' || may('gates.manage');
  const [events, food, gates, routes, passes, stay, accommodation, security, rooms, resources] = await Promise.all([
    rows<MapLayers['events'][number]>(db, sql`SELECT e.id, e.title, e.kind, e.starts_at AS "from", e.ends_at AS "to", s.name AS venue, b.map_key AS place,
        e.starts_at <= now() AS live, e.is_demo AS "isDemo",
        ARRAY(SELECT x.name FROM event_performers y JOIN performers x ON x.id = y.performer_id WHERE y.event_id = e.id ORDER BY 1) AS performers,
        coalesce((SELECT json_agg(json_build_object('name', g.name, 'status', g.status, 'place', gb.map_key, 'from', w.opens_at, 'to', w.closes_at) ORDER BY w.opens_at)
          FROM entry_windows w JOIN gates g ON g.id = w.gate_id LEFT JOIN buildings gb ON gb.id = g.building_id WHERE w.event_id = e.id), '[]') AS gates
      FROM events e LEFT JOIN spaces s ON s.id = e.space_id LEFT JOIN buildings b ON b.id = s.building_id
      WHERE e.status = 'published' AND e.ends_at > now() ORDER BY e.starts_at LIMIT 200`),
    rows<MapLayers['food'][number]>(db, sql`SELECT v.id, v.name, coalesce(b.map_key, ${FOOD_AREA}) AS place, b.id IS NOT NULL AS "ownPlace", v.is_demo AS "isDemo",
        ARRAY(SELECT m.name FROM menu_items m WHERE m.vendor_id = v.id AND m.available AND m.archived_at IS NULL ORDER BY m.name LIMIT 4) AS menu,
        q.level, q.created_at AS "reportedAt"
      FROM vendors v LEFT JOIN buildings b ON b.id = v.building_id
      LEFT JOIN LATERAL (SELECT level, created_at FROM queue_reports WHERE vendor_id = v.id AND created_at > now() - interval '30 minutes' ORDER BY created_at DESC LIMIT 1) q ON true
      WHERE v.status = 'active' ORDER BY v.name`),
    rows<MapLayers['gates'][number]>(db, sql`SELECT g.id, g.name, g.status, b.map_key AS place, c.level, c.source, c.created_at AS "reportedAt",
        ARRAY(SELECT category FROM gate_categories WHERE gate_id = g.id ORDER BY 1) AS categories
      FROM gates g LEFT JOIN buildings b ON b.id = g.building_id
      LEFT JOIN LATERAL (SELECT level, source, created_at FROM crowd_reports WHERE gate_id = g.id AND created_at > now() - interval '1 hour' ORDER BY created_at DESC LIMIT 1) c ON true
      ORDER BY g.name`),
    rows<Omit<MapLayers['routes'][number], 'open'>>(db, sql`SELECT id, name, paths, categories, starts_at AS "from", ends_at AS "to" FROM route_rules
      WHERE ended_at IS NULL AND ends_at > now() ORDER BY starts_at LIMIT 50`),
    passesOf(db, p),
    only<NonNullable<MapLayers['stay']>[number]>(p?.role === 'guest', sql`SELECT a.id, b.name AS building, u.room_label AS room, b.map_key AS place, lower(a.during) AS "from", upper(a.during) AS "to"
      FROM accommodation_allocations a JOIN accommodation_units u ON u.id = a.unit_id JOIN buildings b ON b.id = u.building_id
      WHERE a.guest_id = ${p?.userId ?? null} AND a.cancelled_at IS NULL AND upper(a.during) > now() ORDER BY lower(a.during)`),
    only<NonNullable<MapLayers['accommodation']>[number]>(may('accommodation.manage'), sql`SELECT b.map_key AS place, b.name AS building, count(*)::int AS rooms, sum(u.capacity)::int AS beds,
        sum((SELECT count(*) FROM accommodation_allocations a WHERE a.unit_id = u.id AND a.cancelled_at IS NULL AND a.during @> now()))::int AS occupied
      FROM accommodation_units u JOIN buildings b ON b.id = u.building_id GROUP BY b.id ORDER BY b.name`),
    only<NonNullable<MapLayers['security']>[number]>(may('gates.manage'), sql`SELECT g.id AS "gateId",
        (SELECT count(*)::int FROM guard_assignments a JOIN scanner_groups s ON s.id = a.scanner_group_id WHERE s.gate_id = g.id AND a.cancelled_at IS NULL AND a.during @> now()) AS guards,
        r.admitted, r.refused, (SELECT count(*)::int FROM scan_conflicts c JOIN scan_records x ON x.scan_id = c.second_scan_id JOIN scanner_groups s ON s.id = x.scanner_group_id
          WHERE s.gate_id = g.id AND c.status = 'open') AS "toReview"
      FROM gates g CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.accepted)::int AS admitted, count(*) FILTER (WHERE NOT x.accepted)::int AS refused
        FROM scan_records x JOIN scanner_groups s ON s.id = x.scanner_group_id WHERE s.gate_id = g.id AND x.scanned_at > now() - interval '1 hour') r`),
    only<NonNullable<MapLayers['rooms']>[number]>(may('rooms.manage'), sql`SELECT s.id, s.name, s.kind, s.capacity, b.map_key AS place, n.until, n.team AS "usedBy",
        (SELECT min(lower(r.during)) FROM reservations r WHERE r.space_id = s.id AND r.status = 'confirmed' AND lower(r.during) > now()) AS next
      FROM spaces s LEFT JOIN buildings b ON b.id = s.building_id LEFT JOIN LATERAL (
        SELECT upper(r.during) AS until, coalesce(c.name, d.name, u.full_name) AS team FROM reservations r JOIN users u ON u.id = r.requested_by
        LEFT JOIN clubs c ON c.id = r.club_id LEFT JOIN departments d ON d.id = r.department_id
        WHERE r.space_id = s.id AND r.status = 'confirmed' AND r.during @> now() LIMIT 1) n ON true
      WHERE s.active ORDER BY s.name`),
    only<NonNullable<MapLayers['resources']>[number]>(may('resources.manage'), sql`SELECT a.id, i.name AS item, a.quantity, a.status, s.name AS where, b.map_key AS place, upper(a.during) AS due
      FROM resource_allocations a JOIN resources i ON i.id = a.resource_id LEFT JOIN reservations r ON r.id = a.reservation_id LEFT JOIN events e ON e.id = a.event_id
      LEFT JOIN spaces s ON s.id = coalesce(r.space_id, e.space_id) LEFT JOIN buildings b ON b.id = s.building_id
      WHERE a.status = 'issued' OR (a.status = 'reserved' AND a.during @> now()) ORDER BY upper(a.during) LIMIT 200`),
  ]);
  return {
    now: new Date().toISOString(), events, food, gates,
    routes: routes.map((r) => ({ ...r, open: staff || r.categories.some((c) => passes.includes(c)) })),
    ...(stay && { stay }), ...(accommodation && { accommodation }), ...(security && { security }), ...(rooms && { rooms }), ...(resources && { resources }),
    ...(may('gates.manage') && { mayReserveRoutes: true }),
  };
}

export function mapRoutes({ db }: ModuleDeps): Route[] {
  const manage = { kind: 'permission', permission: 'gates.manage' } as const;
  return [
    route({ method: 'get', path: '/public/map', policy: { kind: 'public' }, handler: () => mapLayers(db, null) }),
    route({ method: 'get', path: '/map', policy: { kind: 'self' }, handler: ({ principal }) => mapLayers(db, principal) }),
    route({
      method: 'post', path: '/map/routes', policy: manage, body: routeRuleBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const paths = [...new Set(body.paths)];
        if (paths.some((p) => !pathKeys.has(p))) throw rule('That route is not on the campus map');
        if (Date.parse(body.to) <= Date.now()) throw rule('That time has already passed');
        const row = await found(trx, sql`INSERT INTO route_rules (name, paths, categories, starts_at, ends_at, created_by)
          VALUES (${body.name}, ${paths}::text[], ${[...new Set(body.categories)]}::text[], ${body.from}, ${body.to}, ${principal.userId}) RETURNING id`, 'Route');
        await log(trx, req, principal, 'map.route_reserve', 'route_rule', row.id, { name: body.name, categories: body.categories, from: body.from, to: body.to });
        await broadcast(trx, 'map', ['members']);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'delete', path: '/map/routes/:id', policy: manage, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`UPDATE route_rules SET ended_at = now() WHERE id = ${params.id} AND ended_at IS NULL RETURNING id`, 'Route');
        await log(trx, req, principal, 'map.route_end', 'route_rule', params.id);
        await broadcast(trx, 'map', ['members']);
      }),
    }),
  ];
}
