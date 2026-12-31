import { platformPermissions, type Permission, type Role } from '@atmos/contracts';
import { sql } from 'kysely';
import type { Database } from '../db/client.ts';

/** Who is asking, and everything they may do. Built from the database on every request. */
export interface Principal {
  userId: string;
  sessionId: string;
  role: Role;
  mustChangePassword: boolean;
  permissions: Set<Permission>;
  departments: Map<string, { id: string; name: string; permissions: Set<Permission> }>;
  clubs: Map<string, { name: string; permissions: Set<Permission> }>;
  areas: Map<string, { name: string }>;
  vendor: { id: string; name: string; stallCode: string } | null;
}

/** Returns null if the session or account is no longer good. */
export async function loadPrincipal(db: Database, userId: string, sessionId: string): Promise<Principal | null> {
  const user = await db.selectFrom('users as u')
    .innerJoin('sessions as s', (j) => j.onRef('s.user_id', '=', 'u.id').on('s.family_id', '=', sessionId)
      .on('s.revoked_at', 'is', null).on('s.expires_at', '>', sql<Date>`now()`))
    .where('u.id', '=', userId).where('u.status', '=', 'active')
    .select(['u.role_key', 'u.must_change_password']).executeTakeFirst();
  if (!user) return null;

  const [rolePerms, departments, clubs, areas, vendor] = await Promise.all([
    db.selectFrom('role_permissions').where('role_key', '=', user.role_key).select('permission_key').execute(),
    db.selectFrom('department_memberships as m').innerJoin('departments as d', 'd.id', 'm.department_id')
      .leftJoin('membership_permissions as p', 'p.membership_id', 'm.id')
      .where('m.user_id', '=', userId).where('m.revoked_at', 'is', null)
      .select(['d.id', 'd.key', 'd.name', 'p.permission_key']).execute(),
    db.selectFrom('club_memberships as m').innerJoin('clubs as c', 'c.id', 'm.club_id')
      .leftJoin('club_membership_permissions as p', 'p.membership_id', 'm.id')
      .where('m.user_id', '=', userId).where('m.revoked_at', 'is', null).where('c.active', '=', true)
      .select(['c.id', 'c.name', 'p.permission_key']).execute(),
    db.selectFrom('operational_areas as a').innerJoin('area_permissions as p', 'p.area_key', 'a.key')
      .where('a.delegated_user_id', '=', userId).select(['a.key', 'a.name', 'p.permission_key']).execute(),
    db.selectFrom('vendor_members as vm').innerJoin('vendors as v', 'v.id', 'vm.vendor_id')
      .where('vm.user_id', '=', userId).where('v.status', '!=', 'closed')
      .select(['v.id', 'v.name', 'v.stall_code']).executeTakeFirst(),
  ]);

  const principal: Principal = {
    userId, sessionId, role: user.role_key as Role, mustChangePassword: user.must_change_password,
    permissions: new Set(rolePerms.map((r) => r.permission_key as Permission)),
    departments: new Map(), clubs: new Map(), areas: new Map(),
    vendor: vendor ? { id: vendor.id, name: vendor.name, stallCode: vendor.stall_code } : null,
  };
  // Platform-wide permissions gained through a department or a delegated area
  const promote = (key: string) => {
    if (platformPermissions.includes(key as Permission)) principal.permissions.add(key as Permission);
  };
  for (const row of departments) {
    const entry = principal.departments.get(row.key) ?? { id: row.id, name: row.name, permissions: new Set<Permission>() };
    if (row.permission_key) { entry.permissions.add(row.permission_key as Permission); promote(row.permission_key); }
    principal.departments.set(row.key, entry);
  }
  for (const row of clubs) {
    const entry = principal.clubs.get(row.id) ?? { name: row.name, permissions: new Set<Permission>() };
    if (row.permission_key) entry.permissions.add(row.permission_key as Permission);
    principal.clubs.set(row.id, entry);
  }
  for (const row of areas) { principal.areas.set(row.key, { name: row.name }); promote(row.permission_key); }
  return principal;
}

/** Platform-wide, or through any department or club membership. Use scoped checks where the team matters. */
export const holds = (p: Principal, permission: Permission): boolean =>
  p.permissions.has(permission)
  || [...p.departments.values()].some((d) => d.permissions.has(permission))
  || [...p.clubs.values()].some((c) => c.permissions.has(permission));
