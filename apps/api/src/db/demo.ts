import { clubPermissions, departments } from '@atmos/contracts';
import type { ClientBase } from 'pg';
import { hashPassword } from '../core/password.ts';
import { initialsOf } from '../modules/auth/me.ts';

/** Published on purpose: these accounts exist only when DEMO_MODE is on. */
export const DEMO_PASSWORD = 'Atmos-demo-2026!';

/** Made-up domain on purpose: demo students must never look like real BITS addresses. */
const STUDENT_DOMAIN = 'students.atmos.example';

/** Fictional accounts and records, all flagged as demo data. Safe to repeat. */
export async function seedDemo(client: ClientBase): Promise<void> {
  const hash = await hashPassword(DEMO_PASSWORD);
  const one = async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows[0]?.id as string | undefined;
  let serial = 0;
  async function user(local: string, role: string, name: string) {
    const email = `${local}@${role === 'student' ? STUDENT_DOMAIN : 'atmos.example'}`;
    const studentId = role === 'student' ? `DEMO${String(++serial).padStart(4, '0')}` : null;
    await client.query(`INSERT INTO users (role_key, email, password_hash, full_name, initials, student_id, is_demo)
      VALUES ($1,$2,$3,$4,$5,$6,true) ON CONFLICT (email) DO NOTHING`, [role, email, hash, name, initialsOf(name), studentId]);
    return (await one('SELECT id FROM users WHERE email = $1', [email]))!;
  }

  await client.query('BEGIN');
  try {
    const admin = await user('admin', 'super_admin', 'Demo Admin');
    await user('student', 'student', 'Asha Demo');
    const guest = await user('guest', 'guest', 'Guest Demo');
    await client.query('INSERT INTO guest_profiles (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [guest]);
    await user('guard', 'guard', 'Guard Demo');

    for (const [key, name] of Object.entries(departments)) {
      const member = await user(key, 'student', `${name} Demo`);
      const department = (await one('SELECT id FROM departments WHERE key = $1', [key]))!;
      const membership = await one(`INSERT INTO department_memberships (department_id, user_id, granted_by, title)
        VALUES ($1,$2,$3,'POR') ON CONFLICT DO NOTHING RETURNING id`, [department, member, admin]);
      // Only on first creation, so a later change by Admin is kept.
      if (membership) await client.query(`INSERT INTO membership_permissions (membership_id, department_id, permission_key)
        SELECT $1, $2, permission_key FROM department_permissions WHERE department_id = $2`, [membership, department]);
    }

    for (const [local, clubName] of [['club', 'Demo Music Club'], ['club2', 'Demo Drama Club']] as const) {
      await client.query('INSERT INTO clubs (name, is_demo) VALUES ($1, true) ON CONFLICT DO NOTHING', [clubName]);
      const club = (await one('SELECT id FROM clubs WHERE name = $1', [clubName]))!;
      const member = await user(local, 'student', `${clubName.split(' ')[1]} Demo`);
      const membership = await one(`INSERT INTO club_memberships (club_id, user_id, granted_by, title)
        VALUES ($1,$2,$3,'POR') ON CONFLICT DO NOTHING RETURNING id`, [club, member, admin]);
      if (membership) {
        await client.query('INSERT INTO club_membership_permissions SELECT $1, unnest($2::text[])', [membership, clubPermissions]);
        await client.query(`INSERT INTO events (kind, club_id, created_by, title, is_demo) VALUES ('cultural',$1,$2,$3,true)`,
          [club, member, `${clubName} showcase (demo draft)`]);
      }
    }

    for (const [local, stall, code, items] of [
      ['vendor', 'Demo Chai Stall', 'DEMO-CHAI', [['Masala chai', 2000], ['Samosa', 2500]]],
      ['vendor2', 'Demo Dosa Stall', 'DEMO-DOSA', [['Plain dosa', 6000], ['Filter coffee', 3000]]],
    ] as const) {
      const member = await user(local, 'vendor', `${stall.split(' ')[1]} Vendor`);
      const created = await one(`INSERT INTO vendors (name, stall_code, onboarded_by, is_demo) VALUES ($1,$2,$3,true)
        ON CONFLICT (stall_code) DO NOTHING RETURNING id`, [stall, code, admin]);
      if (!created) continue;
      await client.query('INSERT INTO vendor_members (user_id, vendor_id) VALUES ($1,$2)', [member, created]);
      await client.query(`INSERT INTO ledger_accounts (kind, vendor_id) VALUES ('vendor_payable', $1)`, [created]);
      for (const [name, price] of items) {
        await client.query('INSERT INTO menu_items (vendor_id, name, price_paise) VALUES ($1,$2,$3)', [created, name, price]);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}
