import { decisionBody, incidentBody, resourceBody, resourcePatch, resourceRequestBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { asTeam, found, idParam, log, myTeams, range, rows, rule, tx, workflowOf } from '../shared.ts';
import { startWorkflow, syncWorkflow } from '../workflow/engine.ts';
import { decideResourceRequest, itemListChanged, resourcesChanged, stepAllocation } from './service.ts';

const requestColumns = sql`q.id, q.quantity, q.status, q.decision_note AS note, lower(q.during) AS "from", upper(q.during) AS "to",
  r.name AS resource, coalesce(c.name, d.name) AS team, ev.title AS event,
  ${workflowOf(sql`i.subject_type = 'resource_request' AND i.subject_id = q.id`)}`;
const requestFrom = sql`resource_requests q JOIN resources r ON r.id = q.resource_id
  LEFT JOIN clubs c ON c.id = q.club_id LEFT JOIN departments d ON d.id = q.department_id LEFT JOIN events ev ON ev.id = q.event_id`;
const inventory = sql`SELECT r.id, r.name, r.category, r.total_quantity AS total, r.unusable_quantity AS unusable,
  r.low_stock_threshold AS "lowStockThreshold", coalesce(out.n, 0)::int AS allocated,
  (r.total_quantity - r.unusable_quantity - coalesce(out.n, 0))::int AS available,
  (r.total_quantity - r.unusable_quantity - coalesce(out.n, 0)) <= r.low_stock_threshold AS "lowStock"
  FROM resources r LEFT JOIN LATERAL (SELECT sum(quantity) AS n FROM resource_allocations a
    WHERE a.resource_id = r.id AND a.status IN ('reserved','issued') AND allocation_period(a.during, a.status) @> now()) out ON true`;

export function resourceRoutes({ db }: ModuleDeps): Route[] {
  const changed = resourcesChanged;
  return [
    route({
      method: 'get', path: '/resources', policy: { kind: 'permission', permission: 'resources.request' },
      handler: () => rows(db, sql`${inventory} ORDER BY r.category, r.name`),
    }),
    route({
      method: 'post', path: '/resources', policy: { kind: 'permission', permission: 'resources.manage' }, body: resourceBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO resources (name, category, total_quantity, low_stock_threshold)
          VALUES (${body.name}, ${body.category}, ${body.totalQuantity}, ${body.lowStockThreshold}) RETURNING id`, 'Item');
        await log(trx, req, principal, 'resource.create', 'resource', row.id, body);
        await itemListChanged(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'patch', path: '/resources/:id', policy: { kind: 'permission', permission: 'resources.manage' }, params: idParam, body: resourcePatch,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM resources WHERE id = ${params.id} FOR UPDATE`, 'Item');
        if (body.totalQuantity !== undefined) {
          const peak = await found(trx, sql`SELECT coalesce(max(n), 0)::int AS n FROM (
            SELECT (SELECT sum(b.quantity) FROM resource_allocations b WHERE b.resource_id = a.resource_id AND b.status IN ('reserved','issued')
              AND allocation_period(b.during, b.status) @> lower(a.during)) AS n
            FROM resource_allocations a WHERE a.resource_id = ${params.id} AND a.status IN ('reserved','issued')) x`, 'Item');
          if (body.totalQuantity < peak.n) throw rule(`${peak.n} are already promised out`);
        }
        await sql`UPDATE resources SET name = coalesce(${body.name ?? null}, name), category = coalesce(${body.category ?? null}, category),
          total_quantity = coalesce(${body.totalQuantity ?? null}::int, total_quantity),
          low_stock_threshold = coalesce(${body.lowStockThreshold ?? null}::int, low_stock_threshold) WHERE id = ${params.id}`.execute(trx);
        await log(trx, req, principal, 'resource.update', 'resource', params.id, body);
        await itemListChanged(trx);
      }),
    }),
    route({
      method: 'get', path: '/resource-requests/mine', policy: { kind: 'permission', permission: 'resources.request' },
      handler: ({ principal }) => {
        const teams = myTeams(principal);
        return rows(db, sql`SELECT ${requestColumns} FROM ${requestFrom} WHERE q.requested_by = ${principal.userId}
          OR q.department_id = ANY(${teams.departments}::uuid[]) OR q.club_id = ANY(${teams.clubs}::uuid[]) ORDER BY q.created_at DESC LIMIT 100`);
      },
    }),
    route({
      method: 'get', path: '/resource-requests', policy: { kind: 'permission', permission: 'resources.manage' },
      handler: () => rows(db, sql`SELECT ${requestColumns} FROM ${requestFrom} WHERE q.status = 'requested'
        AND (ev.id IS NULL OR ev.status IN ('approved','published')) ORDER BY lower(q.during)`),
    }),
    route({
      method: 'post', path: '/resource-requests', policy: { kind: 'permission', permission: 'resources.request' }, body: resourceRequestBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        if (body.teamKind === 'self') throw rule('Equipment is requested for a department or club');
        const team = await asTeam(trx, principal, 'resources.request', body);
        const item = await found(trx, sql`SELECT name FROM resources WHERE id = ${body.resourceId}`, 'Item');
        const event = body.eventId ? await found(trx, sql`SELECT status FROM events WHERE id = ${body.eventId} AND status NOT IN ('cancelled','completed')
          AND (club_id = ${team.clubId} OR department_id = ${team.departmentId}) FOR UPDATE`, 'Event') : null;
        const row = await found(trx, sql`INSERT INTO resource_requests (resource_id, requested_by, department_id, club_id, event_id, quantity, during)
          VALUES (${body.resourceId}, ${principal.userId}, ${team.departmentId}, ${team.clubId}, ${body.eventId ?? null}, ${body.quantity}, ${range(body.from, body.to)})
          RETURNING id`, 'Request');
        await log(trx, req, principal, 'resource.request', 'resource_request', row.id);
        // Equipment for an event is considered once the event itself is approved.
        if (!event || ['approved', 'published'].includes(event.status)) {
          await startWorkflow(trx, principal.userId, 'equipment_request', `${body.quantity} × ${item.name}`, { type: 'resource_request', id: row.id });
        }
        if (body.eventId) await syncWorkflow(trx, principal.userId, 'event', body.eventId);
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'post', path: '/resource-requests/:id/decision', policy: { kind: 'permission', permission: 'resources.manage' },
      params: idParam, body: decisionBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => decideResourceRequest(trx, req, principal, params.id, body.decision, body.note)),
    }),
    /** The events a team can request equipment for */
    route({
      method: 'get', path: '/resource-requests/events', policy: { kind: 'permission', permission: 'resources.request' },
      handler: ({ principal }) => {
        const teams = myTeams(principal);
        return rows(db, sql`SELECT id, title, club_id AS "clubId", department_id AS "departmentId" FROM events WHERE status NOT IN ('cancelled','completed')
          AND (club_id = ANY(${teams.clubs}::uuid[]) OR department_id = ANY(${teams.departments}::uuid[])) ORDER BY starts_at`);
      },
    }),
    route({
      method: 'get', path: '/allocations', policy: { kind: 'permission', permission: 'resources.manage' },
      handler: () => rows(db, sql`SELECT a.id, a.quantity, a.status, r.name AS resource, coalesce(c.name, d.name) AS team,
        lower(a.during) AS "from", upper(a.during) AS "to", a.returned_at AS "returnedAt",
        a.status = 'issued' AND upper(a.during) < now() AS overdue
        FROM resource_allocations a JOIN resources r ON r.id = a.resource_id
        LEFT JOIN clubs c ON c.id = a.club_id LEFT JOIN departments d ON d.id = a.department_id
        ORDER BY a.status IN ('reserved','issued') DESC, upper(a.during) LIMIT 200`),
    }),
    ...(['issue', 'return', 'cancel'] as const).map((step) => route({
      method: 'post', path: `/allocations/:id/${step}`, policy: { kind: 'permission', permission: 'resources.manage' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, (trx) => stepAllocation(trx, req, principal, params.id, step)),
    })),
    route({
      method: 'post', path: '/resources/:id/incidents', policy: { kind: 'permission', permission: 'resources.manage' }, params: idParam, body: incidentBody,
      handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM resources WHERE id = ${params.id} FOR UPDATE`, 'Item');
        await sql`UPDATE resources SET unusable_quantity = unusable_quantity + ${body.quantity} WHERE id = ${params.id}`.execute(trx);
        await sql`INSERT INTO resource_incidents (resource_id, kind, quantity, notes, reported_by)
          VALUES (${params.id}, ${body.kind}, ${body.quantity}, ${body.notes ?? null}, ${principal.userId})`.execute(trx);
        await log(trx, req, principal, `resource.${body.kind}`, 'resource', params.id, body);
        await changed(trx);
        res.status(201);
        return {};
      }),
    }),
    route({
      method: 'get', path: '/resource-incidents', policy: { kind: 'permission', permission: 'resources.manage' },
      handler: () => rows(db, sql`SELECT i.id, r.name AS resource, i.kind, i.quantity, i.notes, i.created_at AS at, u.full_name AS "reportedBy"
        FROM resource_incidents i JOIN resources r ON r.id = i.resource_id JOIN users u ON u.id = i.reported_by ORDER BY i.created_at DESC LIMIT 100`),
    }),
  ];
}
