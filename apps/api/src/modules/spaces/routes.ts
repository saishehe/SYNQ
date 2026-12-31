import { decisionBody, messageBody, reservationBody, spaceBody, spacePatch } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { holds, type Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { asTeam, forbidden, found, holdersOf, idParam, log, myTeams, notify, placeId, range, rows, rule, tx, workflowOf } from '../shared.ts';
import { startWorkflow } from '../workflow/engine.ts';
import { decideReservation, mayDecide, releaseReservation, roomListChanged, roomsChanged } from './service.ts';

const reservationColumns = sql`r.id, r.space_id AS "spaceId", s.name AS space, s.kind, r.purpose, r.headcount, r.equipment, r.status,
  lower(r.during) AS "from", upper(r.during) AS "to", r.decision_note AS note, r.event_id AS "eventId",
  coalesce(c.name, d.name, u.full_name) AS team, u.full_name AS "requestedBy", r.closed_at AS "closedAt",
  ${workflowOf(sql`(i.subject_type = 'reservation' AND i.subject_id = r.id) OR (i.subject_type = 'event' AND i.subject_id = r.event_id)`)}`;
const reservationFrom = sql`reservations r JOIN spaces s ON s.id = r.space_id JOIN users u ON u.id = r.requested_by
  LEFT JOIN clubs c ON c.id = r.club_id LEFT JOIN departments d ON d.id = r.department_id`;

export function spaceRoutes({ db }: ModuleDeps): Route[] {
  async function visible(trx: Database, p: Principal, id: string) {
    const r = await found(trx, sql`SELECT r.*, s.kind FROM reservations r JOIN spaces s ON s.id = r.space_id WHERE r.id = ${id}`, 'Request');
    const teams = myTeams(p);
    if (r.requested_by !== p.userId && !mayDecide(p, r.kind)
      && !teams.departments.includes(r.department_id) && !teams.clubs.includes(r.club_id)) throw forbidden();
    return r;
  }

  async function book(p: Principal, body: z.infer<typeof reservationBody>, direct: boolean, req: import('express').Request) {
    return tx(db, async (trx) => {
      const space = await found(trx, sql`SELECT kind, name, capacity FROM spaces WHERE id = ${body.spaceId} AND active`, 'Room');
      if (direct && !mayDecide(p, space.kind)) throw forbidden();
      if (space.capacity && body.headcount > space.capacity) throw rule(`${space.name} holds ${space.capacity} people`);
      const team = direct && body.teamKind === 'self' ? { departmentId: null, clubId: null } : await asTeam(trx, p, 'rooms.request', body);
      const { id } = await found(trx, sql`INSERT INTO reservations
        (space_id, requested_by, department_id, club_id, purpose, during, headcount, equipment, status, decided_by)
        VALUES (${body.spaceId}, ${p.userId}, ${team.departmentId}, ${team.clubId}, ${body.purpose}, ${range(body.from, body.to)},
          ${body.headcount}, ${body.equipment ?? null}, ${direct ? 'confirmed' : 'requested'}, ${direct ? p.userId : null}) RETURNING id`, 'Request');
      await log(trx, req, p, direct ? 'room.assign' : 'room.request', 'reservation', id);
      await startWorkflow(trx, p.userId, 'room_request', `${space.name}: ${body.purpose}`.slice(0, 200), { type: 'reservation', id });
      await roomsChanged(trx);
      return { id };
    });
  }

  return [
    // Names and availability only: who booked is shown to those who manage the room.
    route({
      method: 'get', path: '/spaces', policy: { kind: 'permission', permission: 'rooms.request' },
      handler: async ({ principal }) => {
        const manager = holds(principal, 'rooms.manage');
        const list = await rows(db, sql`SELECT s.id, s.name, s.kind, s.capacity, s.active, (SELECT map_key FROM buildings WHERE id = s.building_id) AS place,
          now_r.id IS NOT NULL AS occupied, now_r.team AS "usedBy", now_r.until
          FROM spaces s LEFT JOIN LATERAL (
            SELECT r.id, coalesce(c.name, d.name, u.full_name) AS team, upper(r.during) AS until FROM reservations r
            JOIN users u ON u.id = r.requested_by LEFT JOIN clubs c ON c.id = r.club_id LEFT JOIN departments d ON d.id = r.department_id
            WHERE r.space_id = s.id AND r.status = 'confirmed' AND r.during @> now() LIMIT 1) now_r ON true
          ORDER BY s.kind, s.name`);
        return manager ? list : list.map((s) => ({ ...s, usedBy: null }));
      },
    }),
    route({
      method: 'get', path: '/spaces/calendar', policy: { kind: 'permission', permission: 'rooms.request' },
      query: z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }),
      handler: async ({ query, principal }) => {
        const list = await rows(db, sql`SELECT ${reservationColumns} FROM ${reservationFrom}
          WHERE r.during && ${range(query.from, query.to)} AND r.status IN ('confirmed','held') ORDER BY lower(r.during)`);
        if (holds(principal, 'rooms.manage')) return list;
        return list.map((r) => ({ spaceId: r.spaceId, space: r.space, from: r.from, to: r.to, status: 'booked' }));
      },
    }),
    route({
      method: 'post', path: '/spaces', policy: { kind: 'permission', permission: 'rooms.manage' }, body: spaceBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        if (body.kind === 'auditorium' && !holds(principal, 'auditorium.allocate')) throw forbidden();
        const row = await found(trx, sql`INSERT INTO spaces (name, kind, capacity, building_id) VALUES (${body.name}, ${body.kind}, ${body.capacity}, ${await placeId(trx, body.place)}) RETURNING id`, 'Room');
        await log(trx, req, principal, 'room.create', 'space', row.id);
        await roomListChanged(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'patch', path: '/spaces/:id', policy: { kind: 'permission', permission: 'rooms.manage' }, params: idParam, body: spacePatch,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const space = await found(trx, sql`SELECT kind FROM spaces WHERE id = ${params.id} FOR UPDATE`, 'Room');
        if (!mayDecide(principal, space.kind)) throw forbidden();
        await sql`UPDATE spaces SET name = coalesce(${body.name ?? null}, name), capacity = coalesce(${body.capacity ?? null}::int, capacity),
          active = coalesce(${body.active ?? null}::boolean, active)
          ${body.place === undefined ? sql`` : sql`, building_id = ${await placeId(trx, body.place)}`} WHERE id = ${params.id}`.execute(trx);
        await log(trx, req, principal, 'room.update', 'space', params.id, body);
        await roomListChanged(trx);
      }),
    }),

    route({
      method: 'get', path: '/reservations/mine', policy: { kind: 'permission', permission: 'rooms.request' },
      handler: ({ principal }) => {
        const teams = myTeams(principal);
        return rows(db, sql`SELECT ${reservationColumns} FROM ${reservationFrom}
          WHERE r.requested_by = ${principal.userId} OR r.department_id = ANY(${teams.departments}::uuid[]) OR r.club_id = ANY(${teams.clubs}::uuid[])
          ORDER BY lower(r.during) DESC LIMIT 100`);
      },
    }),
    route({
      method: 'get', path: '/reservations', policy: { kind: 'permission', permission: 'rooms.manage' },
      handler: () => rows(db, sql`SELECT ${reservationColumns} FROM ${reservationFrom}
        WHERE upper(r.during) > now() - interval '1 day' AND r.status IN ('requested','held','confirmed')
        ORDER BY r.status = 'requested' DESC, lower(r.during) LIMIT 200`),
    }),
    route({
      method: 'post', path: '/reservations', policy: { kind: 'permission', permission: 'rooms.request' }, body: reservationBody,
      handler: ({ body, principal, req, res }) => { res.status(201); return book(principal, body, false, req); },
    }),
    route({
      method: 'post', path: '/reservations/assign', policy: { kind: 'permission', permission: 'rooms.manage' }, body: reservationBody,
      handler: ({ body, principal, req, res }) => { res.status(201); return book(principal, body, true, req); },
    }),
    route({
      method: 'post', path: '/reservations/:id/decision', policy: { kind: 'permission', permission: 'rooms.manage' },
      params: idParam, body: decisionBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => decideReservation(trx, req, principal, params.id, body.decision, body.note)),
    }),
    route({
      method: 'post', path: '/reservations/:id/release', policy: { kind: 'permission', permission: 'rooms.request' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await visible(trx, principal, params.id);
        await releaseReservation(trx, req, principal, params.id);
      }),
    }),
    route({
      method: 'get', path: '/reservations/:id/messages', policy: { kind: 'permission', permission: 'rooms.request' }, params: idParam,
      handler: async ({ params, principal }) => {
        await visible(db, principal, params.id);
        return rows(db, sql`SELECT m.id, m.body, m.created_at AS at, u.full_name AS author FROM reservation_messages m
          JOIN users u ON u.id = m.author_id WHERE m.reservation_id = ${params.id} ORDER BY m.created_at`);
      },
    }),
    route({
      method: 'post', path: '/reservations/:id/messages', policy: { kind: 'permission', permission: 'rooms.request' },
      params: idParam, body: messageBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const r = await visible(trx, principal, params.id);
        await sql`INSERT INTO reservation_messages (reservation_id, author_id, body) VALUES (${params.id}, ${principal.userId}, ${body.body})`.execute(trx);
        await log(trx, req, principal, 'room.message', 'reservation', params.id);
        const others = r.requested_by === principal.userId ? await holdersOf(trx, 'rooms.manage') : [r.requested_by];
        await notify(trx, others, { kind: 'room', title: 'New message about a room request', body: body.body.slice(0, 200) });
      }),
    }),
  ];
}
