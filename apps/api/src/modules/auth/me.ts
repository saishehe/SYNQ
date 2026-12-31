import type { Me } from '@atmos/contracts';
import type { Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';

export async function describeMe(db: Database, p: Principal): Promise<Me> {
  const u = await db.selectFrom('users').where('id', '=', p.userId)
    .select(['email', 'full_name', 'initials', 'phone', 'student_id']).executeTakeFirstOrThrow();
  return {
    id: p.userId, email: u.email, fullName: u.full_name, initials: u.initials, phone: u.phone, studentId: u.student_id,
    role: p.role, mustChangePassword: p.mustChangePassword, permissions: [...p.permissions].sort(),
    departments: [...p.departments].map(([key, d]) => ({ id: d.id, key, name: d.name, permissions: [...d.permissions].sort() })),
    clubs: [...p.clubs].map(([id, c]) => ({ id, name: c.name, permissions: [...c.permissions].sort() })),
    areas: [...p.areas].map(([key, a]) => ({ key, name: a.name })),
    vendor: p.vendor && { name: p.vendor.name, stallCode: p.vendor.stallCode },
  };
}

export const initialsOf = (name: string) => {
  const words = name.split(/\s+/).filter(Boolean);
  const picked = words.length > 1 ? [words[0]!, words.at(-1)!] : words;
  return picked.map((w) => [...w][0]!.toUpperCase()).join('') || '?';
};
