import type { Permission } from '@atmos/contracts';
import type { Request } from 'express';
import { type RawBuilder, sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../core/audit.ts';
import { AppError } from '../core/errors.ts';
import type { Principal } from '../core/principal.ts';
import type { Database } from '../db/client.ts';

export type Row = Record<string, any>;
export const rows = async <T = Row>(db: Database, query: RawBuilder<unknown>): Promise<T[]> =>
  (await query.execute(db)).rows as T[];
export const first = async <T = Row>(db: Database, query: RawBuilder<unknown>): Promise<T | undefined> =>
  (await rows<T>(db, query))[0];
/** Like `first`, but a missing row is a 404. */
export async function found<T = Row>(db: Database, query: RawBuilder<unknown>, what: string): Promise<T> {
  const row = await first<T>(db, query);
  if (!row) throw new AppError(404, 'not_found', `${what} not found`);
  return row;
}
/** The record behind a numbered place on the campus map. No key means no place. */
export async function placeId(db: Database, key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  return (await found<{ id: string }>(db, sql`SELECT id FROM buildings WHERE map_key = ${key}`, 'Place')).id;
}
export const rule = (message: string) => new AppError(422, 'rule_violation', message);
export const forbidden = () => new AppError(403, 'forbidden', 'You do not have access to this');
export const tx = <T>(db: Database, run: (trx: Database) => Promise<T>) => db.transaction().execute(run);

export const idParam = z.object({ id: z.uuid() });
export const range = (from: string, to: string) => sql`tstzrange(${from}::timestamptz, ${to}::timestamptz, '[)')`;

export const log = (trx: Database, req: Request, p: Principal, action: string, entityType: string, entityId: string, details?: object) =>
  audit(trx, req, { actorId: p.userId, action, entityType, entityId, ...(details && { details }) });

/** Tells connected screens to reload. Written with the change, so it is sent only if the change commits. */
export async function broadcast(trx: Database, topic: string, rooms: string[]) {
  if (!rooms.length) return;
  await sql`INSERT INTO outbox (room, event, payload)
    SELECT unnest(${[...new Set(rooms)]}::text[]), 'changed', ${JSON.stringify({ topic })}::jsonb`.execute(trx);
}

/** Saves a notification for each person and refreshes their screens. */
export async function notify(trx: Database, userIds: (string | null | undefined)[], n: { kind: string; title: string; body?: string; link?: string }) {
  const ids = [...new Set(userIds.filter((v): v is string => !!v))];
  if (!ids.length) return;
  await sql`INSERT INTO notifications (user_id, kind, title, body, link)
    SELECT unnest(${ids}::uuid[]), ${n.kind}, ${n.title}, ${n.body ?? null}, ${n.link ?? null}`.execute(trx);
  await broadcast(trx, n.kind, ids.map((id) => `user:${id}`));
}

/** Everyone who holds a permission through a department, or Super Admin if nobody does. */
export async function holdersOf(trx: Database, permission: Permission): Promise<string[]> {
  const members = await rows<{ user_id: string }>(trx, sql`SELECT DISTINCT m.user_id FROM department_memberships m
    JOIN membership_permissions p ON p.membership_id = m.id WHERE m.revoked_at IS NULL AND p.permission_key = ${permission}`);
  if (members.length) return members.map((m) => m.user_id);
  return (await rows<{ id: string }>(trx, sql`SELECT id FROM users WHERE role_key = 'super_admin' AND status = 'active'`)).map((u) => u.id);
}

/** Checks the person may act for the team they name, and returns its columns. */
export async function asTeam(
  db: Database, p: Principal, permission: Permission, team: { teamKind: 'self' | 'department' | 'club'; teamId?: string | undefined },
) {
  const admin = p.role === 'super_admin';
  if (team.teamKind === 'self') {
    if (!p.permissions.has(permission)) throw forbidden();
    return { departmentId: null, clubId: null };
  }
  if (!team.teamId) throw rule('Choose the team you are requesting for');
  if (team.teamKind === 'department') {
    const member = [...p.departments.values()].find((d) => d.id === team.teamId);
    if (!member?.permissions.has(permission) && !admin) throw forbidden();
    await found(db, sql`SELECT id FROM departments WHERE id = ${team.teamId}`, 'Department');
    return { departmentId: team.teamId, clubId: null };
  }
  if (!p.clubs.get(team.teamId)?.permissions.has(permission) && !admin) throw forbidden();
  await found(db, sql`SELECT id FROM clubs WHERE id = ${team.teamId}`, 'Club');
  return { departmentId: null, clubId: team.teamId };
}

export const myTeams = (p: Principal) => ({
  departments: [...p.departments.values()].map((d) => d.id),
  clubs: [...p.clubs.keys()],
});

/** The latest workflow about a record, for a link to its tracker. */
export const workflowOf = (match: RawBuilder<unknown>) =>
  sql`(SELECT i.id FROM workflow_instances i WHERE ${match} ORDER BY i.created_at DESC LIMIT 1) AS "workflowId"`;
