import { scheduleBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, found, log, rows, tx } from '../shared.ts';

const columns = sql`i.id, i.kind, i.title, i.starts_at AS "from", i.ends_at AS "to", g.name AS gate`;

/** One operational calendar each for departments and clubs. The owner always comes from the checked path. */
export function scheduleRoutes({ db }: ModuleDeps): Route[] {
  const scopes = [
    { base: '/departments/:key/schedule', kind: 'department' as const, params: z.object({ key: z.string().max(30), itemId: z.uuid().optional() }),
      column: sql.ref('department_id'), room: (p: { key?: string }) => `dept:${p.key}`,
      owner: async (trx: Database, p: { key?: string }) => (await found(trx, sql`SELECT id FROM departments WHERE key = ${p.key}`, 'Department')).id as string },
    { base: '/clubs/:id/schedule', kind: 'club' as const, params: z.object({ id: z.uuid(), itemId: z.uuid().optional() }),
      column: sql.ref('club_id'), room: (p: { id?: string }) => `club:${p.id}`,
      owner: async (trx: Database, p: { id?: string }) => (await found(trx, sql`SELECT id FROM clubs WHERE id = ${p.id}`, 'Club')).id as string },
  ];

  return scopes.flatMap((scope) => {
    const policy = { kind: scope.kind, permission: 'schedule.edit' } as const;
    const changed = (trx: Database, p: object) => broadcast(trx, 'schedule', [scope.room(p), 'admin']);
    const record = (trx: Database, req: import('express').Request, p: Principal, action: string, id: string) =>
      log(trx, req, p, `schedule.${action}`, 'schedule_item', id);
    return [
      route({
        method: 'get', path: scope.base, policy, params: scope.params,
        handler: async ({ params }) => rows(db, sql`SELECT ${columns} FROM operational_schedule_items i
          LEFT JOIN gates g ON g.id = i.gate_id WHERE i.${scope.column} = ${await scope.owner(db, params)} ORDER BY i.starts_at`),
      }),
      route({
        method: 'post', path: scope.base, policy, params: scope.params, body: scheduleBody,
        handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
          const owner = await scope.owner(trx, params);
          const row = await found(trx, sql`INSERT INTO operational_schedule_items (${scope.column}, gate_id, kind, title, starts_at, ends_at, updated_by)
            VALUES (${owner}, ${body.gateId ?? null}, ${body.kind}, ${body.title}, ${body.from}, ${body.to}, ${principal.userId}) RETURNING id`, 'Entry');
          await record(trx, req, principal, 'create', row.id);
          await changed(trx, params);
          res.status(201);
          return row;
        }),
      }),
      route({
        method: 'put', path: `${scope.base}/:itemId`, policy, params: scope.params, body: scheduleBody,
        handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
          const owner = await scope.owner(trx, params);
          await found(trx, sql`UPDATE operational_schedule_items SET kind = ${body.kind}, title = ${body.title}, gate_id = ${body.gateId ?? null},
            starts_at = ${body.from}, ends_at = ${body.to}, updated_by = ${principal.userId}
            WHERE id = ${params.itemId} AND ${scope.column} = ${owner} RETURNING id`, 'Entry');
          await record(trx, req, principal, 'update', params.itemId!);
          await changed(trx, params);
        }),
      }),
      route({
        method: 'delete', path: `${scope.base}/:itemId`, policy, params: scope.params,
        handler: ({ params, principal, req }) => tx(db, async (trx) => {
          const owner = await scope.owner(trx, params);
          await found(trx, sql`DELETE FROM operational_schedule_items WHERE id = ${params.itemId} AND ${scope.column} = ${owner} RETURNING id`, 'Entry');
          await record(trx, req, principal, 'delete', params.itemId!);
          await changed(trx, params);
        }),
      }),
    ];
  });
}
