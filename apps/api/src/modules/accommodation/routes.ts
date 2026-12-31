import { allocationBody, unitBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, first, found, idParam, log, notify, range, rows, tx } from '../shared.ts';

/** Super Admin's until delegated (decision D7). */
export function accommodationRoutes({ db }: ModuleDeps): Route[] {
  const manage = { kind: 'permission', permission: 'accommodation.manage' } as const;
  return [
    route({
      method: 'get', path: '/accommodation/units', policy: manage,
      handler: () => rows(db, sql`SELECT u.id, b.name AS building, u.room_label AS room, u.capacity, u.instructions,
        (SELECT count(*)::int FROM accommodation_allocations a WHERE a.unit_id = u.id AND a.cancelled_at IS NULL AND a.during @> now()) AS "occupiedNow",
        (SELECT count(*)::int FROM accommodation_allocations a WHERE a.unit_id = u.id AND a.cancelled_at IS NULL AND upper(a.during) > now()) AS bookings
        FROM accommodation_units u JOIN buildings b ON b.id = u.building_id ORDER BY b.name, u.room_label`),
    }),
    route({
      method: 'post', path: '/accommodation/units', policy: manage, body: unitBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        // Entered by hand and not verified against the campus until confirmed (decision D10).
        const building = await first<{ id: string }>(trx, sql`SELECT id FROM buildings WHERE lower(name) = lower(${body.buildingName}) ORDER BY map_key IS NULL LIMIT 1`)
          ?? await found<{ id: string }>(trx, sql`INSERT INTO buildings (name) VALUES (${body.buildingName}) RETURNING id`, 'Building');
        const unit = await found(trx, sql`INSERT INTO accommodation_units (building_id, room_label, capacity, instructions)
          VALUES (${building.id}, ${body.roomLabel}, ${body.capacity}, ${body.instructions ?? null}) RETURNING id`, 'Room');
        await log(trx, req, principal, 'accommodation.unit_create', 'accommodation_unit', unit.id);
        await broadcast(trx, 'stay', ['admin', 'area:accommodation']);
        res.status(201);
        return unit;
      }),
    }),
    route({
      method: 'get', path: '/accommodation/guests', policy: manage,
      handler: () => rows(db, sql`SELECT u.id, u.full_name AS name, u.email, i.id IS NOT NULL AS "needsRoom", i.note, i.category,
          i.id IS NOT NULL AND EXISTS (SELECT 1 FROM accommodation_allocations a WHERE a.guest_id = u.id AND a.cancelled_at IS NULL AND upper(a.during) > now()) AS "hasRoom"
        FROM users u LEFT JOIN LATERAL (SELECT id, note, category FROM guest_invitations WHERE accepted_by = u.id AND revoked_at IS NULL AND needs_accommodation ORDER BY accepted_at DESC LIMIT 1) i ON true
        WHERE u.role_key = 'guest' AND u.status = 'active' ORDER BY i.id IS NULL, u.full_name LIMIT 500`),
    }),
    route({
      method: 'get', path: '/accommodation/allocations', policy: manage,
      handler: () => rows(db, sql`SELECT a.id, g.full_name AS guest, b.name AS building, u.room_label AS room, lower(a.during) AS "from", upper(a.during) AS "to"
        FROM accommodation_allocations a JOIN users g ON g.id = a.guest_id JOIN accommodation_units u ON u.id = a.unit_id
        JOIN buildings b ON b.id = u.building_id WHERE a.cancelled_at IS NULL AND upper(a.during) > now() ORDER BY lower(a.during)`),
    }),
    route({
      method: 'post', path: '/accommodation/allocations', policy: manage, body: allocationBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM users WHERE id = ${body.guestId} AND role_key = 'guest' AND status = 'active'`, 'Guest');
        await found(trx, sql`SELECT id FROM accommodation_units WHERE id = ${body.unitId}`, 'Room');
        const row = await found(trx, sql`INSERT INTO accommodation_allocations (unit_id, guest_id, during, allocated_by)
          VALUES (${body.unitId}, ${body.guestId}, ${range(body.from, body.to)}, ${principal.userId}) RETURNING id`, 'Allocation');
        await log(trx, req, principal, 'accommodation.allocate', 'accommodation_allocation', row.id);
        await notify(trx, [body.guestId], { kind: 'stay', title: 'Your accommodation has been allocated', link: '/stay' });
        await broadcast(trx, 'stay', ['admin', 'area:accommodation']);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'delete', path: '/accommodation/allocations/:id', policy: manage, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const row = await found(trx, sql`UPDATE accommodation_allocations SET cancelled_at = now() WHERE id = ${params.id} AND cancelled_at IS NULL RETURNING guest_id`, 'Allocation');
        await log(trx, req, principal, 'accommodation.cancel', 'accommodation_allocation', params.id);
        await notify(trx, [row.guest_id], { kind: 'stay', title: 'Your accommodation allocation was cancelled' });
        await broadcast(trx, 'stay', ['admin', 'area:accommodation']);
      }),
    }),
    // A guest sees their own stay and nothing else.
    route({
      method: 'get', path: '/me/stay', policy: { kind: 'permission', permission: 'accommodation.own' },
      handler: ({ principal }) => rows(db, sql`SELECT a.id, b.name AS building, u.room_label AS room, u.instructions,
        lower(a.during) AS "from", upper(a.during) AS "to", b.verified_at IS NOT NULL AS "locationVerified", b.map_key AS place
        FROM accommodation_allocations a JOIN accommodation_units u ON u.id = a.unit_id JOIN buildings b ON b.id = u.building_id
        WHERE a.guest_id = ${principal.userId} AND a.cancelled_at IS NULL AND upper(a.during) > now() ORDER BY lower(a.during)`),
    }),
  ];
}
