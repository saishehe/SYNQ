import {
  areaPermissions, clubPermissions, departmentPermissions, departments, operationalAreas, permissions, rolePermissions, roles,
} from '@atmos/contracts';
import type { ClientBase } from 'pg';
import { seedWorkflows } from '../modules/workflow/definitions.ts';

/** Reference data only: no accounts, no demo activity. Makes the database match the contracts; safe to repeat. */
export async function seedReference(client: ClientBase): Promise<void> {
  const upsert = (table: string, entries: [string, string][], column = 'name') => client.query(
    `INSERT INTO ${table} (key, ${column}) SELECT * FROM unnest($1::text[], $2::text[])
     ON CONFLICT (key) DO UPDATE SET ${column} = excluded.${column}`,
    [entries.map((e) => e[0]), entries.map((e) => e[1])]);

  await client.query('BEGIN');
  try {
    await upsert('permissions', Object.entries(permissions), 'description');
    await client.query('DELETE FROM permissions WHERE key <> ALL ($1::text[])', [Object.keys(permissions)]);
    await upsert('roles', Object.entries(roles));
    await upsert('departments', Object.entries(departments));

    for (const [role, keys] of Object.entries(rolePermissions)) {
      await client.query('DELETE FROM role_permissions WHERE role_key = $1 AND permission_key <> ALL ($2::text[])', [role, keys]);
      await client.query(`INSERT INTO role_permissions (role_key, permission_key)
        SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [role, keys]);
    }
    // Removing a permission from a ceiling also removes it from every member who held it.
    for (const [key, keys] of Object.entries(departmentPermissions)) {
      await client.query(`DELETE FROM department_permissions USING departments d
        WHERE department_id = d.id AND d.key = $1 AND via_area_id IS NULL AND permission_key <> ALL ($2::text[])`, [key, keys]);
      await client.query(`INSERT INTO department_permissions (department_id, permission_key)
        SELECT d.id, unnest($2::text[]) FROM departments d WHERE d.key = $1 ON CONFLICT DO NOTHING`, [key, keys]);
    }
    await client.query('DELETE FROM club_grantable_permissions WHERE permission_key <> ALL ($1::text[])', [clubPermissions]);
    await client.query('INSERT INTO club_grantable_permissions SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [clubPermissions]);

    // Ownership is set on first creation only, so later delegation by Admin is never undone.
    for (const [key, area] of Object.entries(operationalAreas)) {
      await client.query(`INSERT INTO operational_areas (key, name, delegated_department_id)
        VALUES ($1, $2, (SELECT id FROM departments WHERE key = $3))
        ON CONFLICT (key) DO UPDATE SET name = excluded.name`, [key, area.name, area.owner ?? null]);
    }
    for (const [key, keys] of Object.entries(areaPermissions)) {
      await client.query('DELETE FROM area_permissions WHERE area_key = $1 AND permission_key <> ALL ($2::text[])', [key, keys]);
      await client.query('INSERT INTO area_permissions SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING', [key, keys]);
    }
    await client.query(`INSERT INTO operational_area_escalations (area_id, level, role_key, after_minutes)
      SELECT id, 1, 'super_admin', 60 FROM operational_areas ON CONFLICT DO NOTHING`);

    await seedWorkflows(client);

    await client.query(`INSERT INTO ledger_accounts (kind)
      SELECT unnest(ARRAY['cash_on_hand','swd_receivable','mock_gateway','ticket_revenue']) ON CONFLICT DO NOTHING`);
    await client.query(`INSERT INTO entry_policies (name) VALUES ('Single entry') ON CONFLICT DO NOTHING`);
    // Approved prices: Silver ₹500, Gold ₹1,000. A price changed later is kept. Not on sale until Admin or DoPE sets a quantity.
    await client.query(`INSERT INTO ticket_types (key, name, price_paise) VALUES ('silver', 'Silver', 50000), ('gold', 'Gold', 100000)
      ON CONFLICT (key) DO UPDATE SET price_paise = excluded.price_paise WHERE ticket_types.price_paise IS NULL`);
    await client.query(`INSERT INTO ticket_entitlements (ticket_type_id, scope)
      SELECT t.id, s FROM ticket_types t, unnest(ARRAY['campus','general_events','proshows']) s
      WHERE t.key = 'gold' OR (t.key = 'silver' AND s <> 'proshows') ON CONFLICT DO NOTHING`);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}
