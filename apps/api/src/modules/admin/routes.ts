import {
  areaOwnerBody, clubBody, clubPermissions, membershipBody, membershipPermissionsBody, roles, staffAccountBody,
  userStatusBody, vendorBody, vendorStatusBody,
} from '@atmos/contracts';
import type { Request } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../core/audit.ts';
import { AppError } from '../../core/errors.ts';
import { hashPassword, temporaryPassword } from '../../core/password.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import { initialsOf } from '../auth/me.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, placeId } from '../shared.ts';

const id = z.object({ id: z.uuid() });
const membershipParams = z.object({ kind: z.enum(['department', 'club']), id: z.uuid() });
const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found`);
const outsideLimit = (keys: string[]) =>
  new AppError(422, 'outside_limit', `These permissions cannot be granted here: ${keys.join(', ')}`);

/** Creates an account with a one-time password that must be replaced at first sign-in. */
async function createStaff(
  trx: Database, role: 'guard' | 'vendor', input: { email: string; fullName: string; phone?: string | undefined },
  password: string, password_hash: string,
) {
  const user = await trx.insertInto('users').values({
    role_key: role, email: input.email, password_hash, full_name: input.fullName, initials: initialsOf(input.fullName),
    phone: input.phone ?? null, must_change_password: true,
  }).onConflict((oc) => oc.doNothing()).returning('id').executeTakeFirst();
  if (!user) throw new AppError(409, 'already_registered', 'An account with that email already exists');
  return { id: user.id, temporaryPassword: password };
}

/** The most that can be granted in this department or club. */
async function ceiling(db: Database, kind: 'department' | 'club', targetId: string): Promise<string[]> {
  if (kind === 'club') return clubPermissions;
  const rows = await db.selectFrom('department_permissions').where('department_id', '=', targetId).select('permission_key').execute();
  return rows.map((r) => r.permission_key);
}

async function setPermissions(trx: Database, kind: 'department' | 'club', membershipId: string, departmentId: string, keys: string[]) {
  if (kind === 'department') {
    await trx.deleteFrom('membership_permissions').where('membership_id', '=', membershipId).execute();
    if (keys.length) await trx.insertInto('membership_permissions')
      .values(keys.map((permission_key) => ({ membership_id: membershipId, department_id: departmentId, permission_key }))).execute();
  } else {
    await trx.deleteFrom('club_membership_permissions').where('membership_id', '=', membershipId).execute();
    if (keys.length) await trx.insertInto('club_membership_permissions')
      .values(keys.map((permission_key) => ({ membership_id: membershipId, permission_key }))).execute();
  }
}

export function adminRoutes({ db, access }: ModuleDeps): Route[] {
  async function findMembership(trx: Database, kind: 'department' | 'club', membershipId: string) {
    const row = kind === 'department'
      ? await trx.selectFrom('department_memberships').where('id', '=', membershipId).where('revoked_at', 'is', null)
        .select(['user_id', 'department_id as target_id']).forUpdate().executeTakeFirst()
      : await trx.selectFrom('club_memberships').where('id', '=', membershipId).where('revoked_at', 'is', null)
        .select(['user_id', 'club_id as target_id']).forUpdate().executeTakeFirst();
    if (!row) throw notFound('Membership');
    return row;
  }

  /** Writes the audit entry and refreshes the screens that show it. */
  const record = async (trx: Database, req: Request, actorId: string, action: string, entityType: string, entityId: string, details?: object, rooms: string[] = []) => {
    await audit(trx, req, { actorId, action, entityType, entityId, ...(details && { details }) });
    await broadcast(trx, 'people', ['admin', ...rooms]);
  };

  return [
    route({
      method: 'get', path: '/admin/users', policy: { kind: 'permission', permission: 'users.manage' },
      query: z.object({ q: z.string().max(100).optional(), role: z.enum(Object.keys(roles) as [string, ...string[]]).optional() }),
      handler: async ({ query }) => {
        let q = db.selectFrom('users')
          .select(['id', 'email', 'full_name as fullName', 'role_key as role', 'student_id as studentId', 'status', 'is_demo as isDemo'])
          .orderBy('created_at', 'desc').limit(50);
        if (query.role) q = q.where('role_key', '=', query.role);
        if (query.q) {
          const like = `%${query.q.replace(/[\\%_]/g, '\\$&')}%`;
          q = q.where((eb) => eb.or([eb('email', 'ilike', like), eb('full_name', 'ilike', like), eb('student_id', 'ilike', like)]));
        }
        return q.execute();
      },
    }),
    route({
      method: 'patch', path: '/admin/users/:id/status', policy: { kind: 'permission', permission: 'users.manage' }, params: id, body: userStatusBody,
      handler: async ({ params, body, principal, req }) => {
        if (params.id === principal.userId) throw new AppError(422, 'rule_violation', 'You cannot suspend your own account');
        await db.transaction().execute(async (trx) => {
          const row = await trx.updateTable('users').set({ status: body.status }).where('id', '=', params.id).returning('id').executeTakeFirst();
          if (!row) throw notFound('User');
          if (body.status === 'suspended') {
            await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', params.id).where('revoked_at', 'is', null).execute();
          }
          await record(trx, req, principal.userId, `user.${body.status}`, 'user', params.id);
        });
        await access.changed(params.id);
      },
    }),
    route({
      method: 'post', path: '/admin/users/:id/reset-password', policy: { kind: 'permission', permission: 'users.manage' }, params: id,
      handler: async ({ params, principal, req }) => {
        if (params.id === principal.userId) throw new AppError(422, 'rule_violation', 'Change your own password from your profile');
        const password = temporaryPassword();
        const password_hash = await hashPassword(password);
        await db.transaction().execute(async (trx) => {
          const row = await trx.updateTable('users').set({ password_hash, must_change_password: true })
            .where('id', '=', params.id).returning('id').executeTakeFirst();
          if (!row) throw notFound('User');
          await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', params.id).where('revoked_at', 'is', null).execute();
          await record(trx, req, principal.userId, 'user.password_reset', 'user', params.id);
        });
        await access.changed(params.id);
        return { temporaryPassword: password };
      },
    }),
    route({
      method: 'post', path: '/admin/guards', policy: { kind: 'permission', permission: 'users.manage' }, body: staffAccountBody,
      handler: async ({ body, principal, req, res }) => {
        const password = temporaryPassword();
        const hash = await hashPassword(password);
        res.status(201);
        return db.transaction().execute(async (trx) => {
          const account = await createStaff(trx, 'guard', body, password, hash);
          await record(trx, req, principal.userId, 'user.create_guard', 'user', account.id, undefined, ['dept:dosh']);
          return account;
        });
      },
    }),
    route({
      method: 'get', path: '/admin/vendors', policy: { kind: 'permission', permission: 'vendors.manage' },
      handler: () => db.selectFrom('vendors as v').leftJoin('buildings as b', 'b.id', 'v.building_id')
        .select(['v.id', 'v.name', 'v.stall_code as stallCode', 'v.status', 'v.is_demo as isDemo', 'b.map_key as place']).orderBy('v.name').execute(),
    }),
    route({
      method: 'post', path: '/admin/vendors', policy: { kind: 'permission', permission: 'vendors.manage' }, body: vendorBody,
      handler: async ({ body, principal, req, res }) => {
        const password = temporaryPassword();
        const hash = await hashPassword(password);
        res.status(201);
        return db.transaction().execute(async (trx) => {
          const account = await createStaff(trx, 'vendor', body, password, hash);
          const vendor = await trx.insertInto('vendors').values({ name: body.stallName, stall_code: body.stallCode, onboarded_by: principal.userId })
            .returning('id').executeTakeFirstOrThrow();
          await trx.insertInto('vendor_members').values({ user_id: account.id, vendor_id: vendor.id }).execute();
          await trx.insertInto('ledger_accounts').values({ kind: 'vendor_payable', vendor_id: vendor.id }).execute();
          await record(trx, req, principal.userId, 'vendor.onboard', 'vendor', vendor.id, undefined, ['area:vendors']);
          return { ...account, vendorId: vendor.id };
        });
      },
    }),
    route({
      method: 'patch', path: '/admin/vendors/:id', policy: { kind: 'permission', permission: 'vendors.manage' }, params: id, body: vendorStatusBody,
      handler: async ({ params, body, principal, req }) => {
        const members = await db.transaction().execute(async (trx) => {
          const row = await trx.updateTable('vendors').set({ ...(body.status && { status: body.status }), ...(body.place !== undefined && { building_id: await placeId(trx, body.place) }) }).where('id', '=', params.id).returning('id').executeTakeFirst();
          if (!row) throw notFound('Vendor');
          await record(trx, req, principal.userId, 'vendor.status', 'vendor', params.id, body, ['area:vendors', 'members']);
          return trx.selectFrom('vendor_members').where('vendor_id', '=', params.id).select('user_id').execute();
        });
        for (const m of members) await access.changed(m.user_id);
      },
    }),
    route({
      method: 'get', path: '/admin/departments', policy: { kind: 'permission', permission: 'users.manage' },
      handler: async () => {
        const [departments, grantable, descriptions] = await Promise.all([
          db.selectFrom('departments').select(['id', 'key', 'name']).orderBy('name').execute(),
          db.selectFrom('department_permissions').select(['department_id', 'permission_key']).orderBy('permission_key').execute(),
          db.selectFrom('permissions').select(['key', 'description']).execute(),
        ]);
        return {
          departments: departments.map((d) => ({ ...d, grantable: grantable.filter((g) => g.department_id === d.id).map((g) => g.permission_key) })),
          clubGrantable: clubPermissions,
          descriptions: Object.fromEntries(descriptions.map((p) => [p.key, p.description])),
        };
      },
    }),
    route({
      method: 'get', path: '/admin/clubs', policy: { kind: 'permission', permission: 'users.manage' },
      handler: () => db.selectFrom('clubs').select(['id', 'name', 'active']).orderBy('name').execute(),
    }),
    route({
      method: 'post', path: '/admin/clubs', policy: { kind: 'permission', permission: 'users.manage' }, body: clubBody,
      handler: async ({ body, principal, req, res }) => {
        res.status(201);
        return db.transaction().execute(async (trx) => {
          const club = await trx.insertInto('clubs').values({ name: body.name, description: body.description ?? null })
            .returning('id').executeTakeFirstOrThrow();
          await record(trx, req, principal.userId, 'club.create', 'club', club.id);
          return club;
        });
      },
    }),
    route({
      method: 'get', path: '/admin/memberships', policy: { kind: 'permission', permission: 'users.manage' },
      handler: async () => {
        const { rows } = await sql<{ id: string; kind: string; targetId: string; target: string; userId: string; fullName: string; email: string; title: string | null; permissions: string[] }>`
          SELECT m.id, 'department' AS kind, d.id AS "targetId", d.name AS target, u.id AS "userId", u.full_name AS "fullName", u.email, m.title,
            ARRAY(SELECT permission_key FROM membership_permissions WHERE membership_id = m.id ORDER BY 1) AS permissions
          FROM department_memberships m JOIN departments d ON d.id = m.department_id JOIN users u ON u.id = m.user_id WHERE m.revoked_at IS NULL
          UNION ALL
          SELECT m.id, 'club', c.id, c.name, u.id, u.full_name, u.email, m.title,
            ARRAY(SELECT permission_key FROM club_membership_permissions WHERE membership_id = m.id ORDER BY 1)
          FROM club_memberships m JOIN clubs c ON c.id = m.club_id JOIN users u ON u.id = m.user_id WHERE m.revoked_at IS NULL
          ORDER BY target, "fullName"`.execute(db);
        return rows;
      },
    }),
    route({
      method: 'post', path: '/admin/memberships', policy: { kind: 'permission', permission: 'users.manage' }, body: membershipBody,
      handler: async ({ body, principal, req, res }) => {
        const keys = [...new Set(body.permissions)];
        const created = await db.transaction().execute(async (trx) => {
          const user = await trx.selectFrom('users').where('id', '=', body.userId).where('status', '=', 'active')
            .select('role_key').executeTakeFirst();
          if (!user) throw notFound('User');
          if (user.role_key !== 'student') throw new AppError(422, 'rule_violation', 'Only registered students can be given this access');
          const target = await trx.selectFrom(body.kind === 'department' ? 'departments' : 'clubs').where('id', '=', body.targetId)
            .select('id').executeTakeFirst();
          if (!target) throw notFound(body.kind === 'department' ? 'Department' : 'Club');
          const limit = await ceiling(trx, body.kind, body.targetId);
          const extra = keys.filter((k) => !limit.includes(k));
          if (extra.length) throw outsideLimit(extra);
          const common = { user_id: body.userId, title: body.title ?? null, granted_by: principal.userId };
          const row = body.kind === 'department'
            ? await trx.insertInto('department_memberships').values({ ...common, department_id: body.targetId }).returning('id').executeTakeFirstOrThrow()
            : await trx.insertInto('club_memberships').values({ ...common, club_id: body.targetId }).returning('id').executeTakeFirstOrThrow();
          await setPermissions(trx, body.kind, row.id, body.targetId, keys);
          await record(trx, req, principal.userId, 'membership.grant', `${body.kind}_membership`, row.id,
            { userId: body.userId, targetId: body.targetId, permissions: keys });
          return row;
        });
        await access.changed(body.userId);
        res.status(201);
        return created;
      },
    }),
    route({
      method: 'put', path: '/admin/memberships/:kind/:id/permissions', policy: { kind: 'permission', permission: 'users.manage' },
      params: membershipParams, body: membershipPermissionsBody,
      handler: async ({ params, body, principal, req }) => {
        const keys = [...new Set(body.permissions)];
        const userId = await db.transaction().execute(async (trx) => {
          const m = await findMembership(trx, params.kind, params.id);
          const limit = await ceiling(trx, params.kind, m.target_id);
          const extra = keys.filter((k) => !limit.includes(k));
          if (extra.length) throw outsideLimit(extra);
          await setPermissions(trx, params.kind, params.id, m.target_id, keys);
          await record(trx, req, principal.userId, 'membership.permissions', `${params.kind}_membership`, params.id,
            { userId: m.user_id, permissions: keys });
          return m.user_id;
        });
        await access.changed(userId);
      },
    }),
    route({
      method: 'delete', path: '/admin/memberships/:kind/:id', policy: { kind: 'permission', permission: 'users.manage' }, params: membershipParams,
      handler: async ({ params, principal, req }) => {
        const userId = await db.transaction().execute(async (trx) => {
          const m = await findMembership(trx, params.kind, params.id);
          await trx.updateTable(params.kind === 'department' ? 'department_memberships' : 'club_memberships')
            .set({ revoked_at: new Date(), revoked_by: principal.userId }).where('id', '=', params.id).execute();
          await record(trx, req, principal.userId, 'membership.revoke', `${params.kind}_membership`, params.id, { userId: m.user_id });
          return m.user_id;
        });
        await access.changed(userId);
      },
    }),
    route({
      method: 'get', path: '/admin/areas', policy: { kind: 'permission', permission: 'areas.manage' },
      handler: () => db.selectFrom('operational_areas as a')
        .leftJoin('users as u', 'u.id', 'a.delegated_user_id')
        .select(['a.id', 'a.key', 'a.name', 'a.delegated_department_id as departmentId', 'a.delegated_user_id as userId', 'u.full_name as userName'])
        .orderBy('a.name').execute(),
    }),
    route({
      method: 'patch', path: '/admin/areas/:id', policy: { kind: 'permission', permission: 'areas.manage' }, params: id, body: areaOwnerBody,
      handler: async ({ params, body, principal, req }) => {
        if (body.departmentId && body.userId) throw new AppError(422, 'rule_violation', 'Choose a department or a person, not both');
        const affected = await db.transaction().execute(async (trx) => {
          const before = await trx.selectFrom('operational_areas').where('id', '=', params.id)
            .select(['key', 'delegated_department_id', 'delegated_user_id']).forUpdate().executeTakeFirst();
          if (!before) throw notFound('Area');
          if (['auditorium', 'proshow_approval'].includes(before.key) && (body.departmentId || body.userId)) {
            throw new AppError(422, 'rule_violation', 'This area stays with Super Admin');
          }
          if (body.userId) {
            const user = await trx.selectFrom('users').where('id', '=', body.userId).where('role_key', '=', 'student')
              .where('status', '=', 'active').select('id').executeTakeFirst();
            if (!user) throw new AppError(422, 'rule_violation', 'Only an active registered student can be given an area');
          }
          await trx.updateTable('operational_areas').set({ delegated_department_id: body.departmentId, delegated_user_id: body.userId })
            .where('id', '=', params.id).execute();
          await record(trx, req, principal.userId, 'area.owner', 'operational_area', params.id,
            { departmentId: body.departmentId, userId: body.userId });
          const departments = [before.delegated_department_id, body.departmentId].filter((v): v is string => !!v);
          const members = departments.length ? await trx.selectFrom('department_memberships')
            .where('department_id', 'in', departments).where('revoked_at', 'is', null).select('user_id').execute() : [];
          return new Set([...members.map((m) => m.user_id), before.delegated_user_id, body.userId].filter((v): v is string => !!v));
        });
        for (const userId of affected) await access.changed(userId);
      },
    }),
    route({
      method: 'get', path: '/admin/audit', policy: { kind: 'permission', permission: 'audit.read' },
      query: z.object({ before: z.coerce.number().int().positive().optional() }),
      handler: async ({ query }) => {
        let q = db.selectFrom('audit_logs as a').leftJoin('users as u', 'u.id', 'a.actor_id')
          .select(['a.id', 'a.action', 'a.entity_type as entityType', 'a.details', 'a.created_at as at', 'u.full_name as actor'])
          .orderBy('a.id', 'desc').limit(50);
        if (query.before) q = q.where('a.id', '<', String(query.before));
        return q.execute();
      },
    }),
  ];
}
