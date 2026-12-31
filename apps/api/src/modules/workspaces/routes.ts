import { sql } from 'kysely';
import { z } from 'zod';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { eventColumns, eventFrom } from '../events/routes.ts';
import { rows } from '../shared.ts';

const key = z.object({ key: z.string().regex(/^[a-z_]{2,30}$/) });
const club = z.object({ id: z.uuid() });

/** Read views for each workspace. Every query is filtered by the scope the policy has already checked. */
export function workspaceRoutes({ db }: ModuleDeps): Route[] {
  const tickets = () => db.selectFrom('helpdesk_tickets as t').innerJoin('operational_areas as a', 'a.id', 't.area_id')
    .select(['t.id', 't.number', 't.subject', 't.category', 't.priority', 't.status', 't.created_at as createdAt'])
    .where('t.status', 'not in', ['resolved', 'closed']).orderBy('t.created_at', 'desc').limit(50);

  return [
    route({
      method: 'get', path: '/departments/:key/tickets', policy: { kind: 'department', permission: 'helpdesk.handle' }, params: key,
      // Tickets raised about a club go to that club, not to the department.
      handler: ({ params }) => tickets().innerJoin('departments as d', 'd.id', 'a.delegated_department_id')
        .where('d.key', '=', params.key).where('t.club_id', 'is', null).execute(),
    }),
    route({
      method: 'get', path: '/areas/:key/tickets', policy: { kind: 'area', permission: 'helpdesk.handle' }, params: key,
      handler: ({ params }) => tickets().where('a.key', '=', params.key).where('t.club_id', 'is', null).execute(),
    }),
    route({
      method: 'get', path: '/clubs/:id/events', policy: { kind: 'club', permission: 'events.propose' }, params: club,
      handler: ({ params }) => rows(db, sql`SELECT ${eventColumns} FROM ${eventFrom} WHERE e.club_id = ${params.id} ORDER BY e.starts_at LIMIT 100`),
    }),
    route({
      method: 'get', path: '/clubs/:id/tickets', policy: { kind: 'club', permission: 'helpdesk.handle' }, params: club,
      handler: ({ params }) => tickets().where('t.club_id', '=', params.id).execute(),
    }),
    route({
      method: 'get', path: '/guard/assignments', policy: { kind: 'permission', permission: 'scans.submit' },
      handler: ({ principal }) => rows(db, sql`SELECT a.id, g.name AS gate, s.name AS "group", lower(a.during) AS "from", upper(a.during) AS "to" FROM guard_assignments a
        JOIN scanner_groups s ON s.id = a.scanner_group_id JOIN gates g ON g.id = s.gate_id
        WHERE a.guard_id = ${principal.userId} AND a.cancelled_at IS NULL AND upper(a.during) > now() ORDER BY lower(a.during)`),
    }),
  ];
}
