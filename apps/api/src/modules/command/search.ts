import type { Permission, SearchHit } from '@atmos/contracts';
import { type RawBuilder, sql } from 'kysely';
import { holds, type Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { rows } from '../shared.ts';

type Sql = RawBuilder<unknown>;
const EACH = 6;

/**
 * Each kind of record is searched only for someone who may open it. Hits carry just enough to recognise a record:
 * never an email address, phone number, student ID or balance, even when that is what was typed.
 */
const sources: [Permission, (like: Sql, exact: string) => Sql][] = [
  ['users.manage', (like) => sql`SELECT 'Person' AS kind, full_name AS title, initcap(replace(role_key, '_', ' ')) || CASE WHEN status <> 'active' THEN ', ' || status ELSE '' END AS detail,
    '/admin/people' AS link, full_name AS look, is_demo AS "isDemo" FROM users WHERE full_name ILIKE ${like} OR email ILIKE ${like} OR student_id ILIKE ${like} ORDER BY full_name`],
  ['events.manage', (like) => sql`SELECT 'Event' AS kind, e.title, initcap(replace(e.status, '_', ' ')) || coalesce(', ' || c.name, '') AS detail,
    coalesce('/work/' || (SELECT i.id FROM workflow_instances i WHERE i.subject_type = 'event' AND i.subject_id = e.id ORDER BY i.created_at DESC LIMIT 1), CASE WHEN e.status = 'published' THEN '/events/' || e.id END, CASE e.kind WHEN 'proshow' THEN '/admin/tools/proshows' ELSE '/admin/tools/review' END) AS link,
    e.is_demo AS "isDemo" FROM events e LEFT JOIN clubs c ON c.id = e.club_id WHERE e.title ILIKE ${like} OR c.name ILIKE ${like} ORDER BY e.starts_at DESC NULLS LAST`],
  ['command_centre.read', (like) => sql`SELECT 'Workflow' AS kind, i.title, w.name || ', ' || i.status AS detail, '/work/' || i.id AS link, u.is_demo AS "isDemo"
    FROM workflow_instances i JOIN workflow_templates w ON w.id = i.template_id JOIN users u ON u.id = i.started_by WHERE i.title ILIKE ${like} AND i.subject_type NOT IN ('event','ticket') ORDER BY i.created_at DESC`],
  ['helpdesk.manage', (like, exact) => sql`SELECT 'Help ticket' AS kind, '#' || t.number || ' ' || t.subject AS title, initcap(replace(t.status, '_', ' ')) || ', ' || a.name AS detail, '/help/' || t.id AS link, u.is_demo AS "isDemo"
    FROM helpdesk_tickets t JOIN operational_areas a ON a.id = t.area_id JOIN users u ON u.id = t.created_by WHERE t.subject ILIKE ${like} OR '#' || t.number = ${exact} OR t.number::text = ${exact} ORDER BY t.created_at DESC`],
  ['vendors.manage', (like) => sql`SELECT 'Stall' AS kind, name AS title, stall_code || ', ' || status AS detail, '/admin/vendors' AS link, is_demo AS "isDemo" FROM vendors WHERE name ILIKE ${like} OR stall_code ILIKE ${like} ORDER BY name`],
  ['finance.read', (like) => sql`SELECT 'Stall order' AS kind, o.code AS title, v.name || ', ' || replace(o.status, '_', ' ') AS detail, '/admin/tools/finance' AS link, o.code AS look, (v.is_demo OR u.is_demo) AS "isDemo"
    FROM orders o JOIN vendors v ON v.id = o.vendor_id JOIN users u ON u.id = o.attendee_id WHERE o.code ILIKE ${like} ORDER BY o.created_at DESC`],
  ['finance.read', (like) => sql`SELECT 'Refill' AS kind, f.receipt_code AS title, 'Cash, ' || f.status AS detail, '/admin/tools/finance' AS link, CASE WHEN f.status = 'succeeded' THEN f.receipt_code END AS look, u.is_demo AS "isDemo"
    FROM refills f JOIN users u ON u.id = f.operator_id WHERE f.receipt_code ILIKE ${like} ORDER BY f.created_at DESC`],
  ['tickets.manage', (like) => sql`SELECT 'Ticket booking' AS kind, coalesce(g.reference, o.reference) AS title, CASE WHEN g.id IS NULL THEN '' ELSE 'Group, ' END || o.status AS detail, '/admin/tools/tickets' AS link, coalesce(g.reference, o.reference) AS look, u.is_demo AS "isDemo"
    FROM ticket_orders o JOIN users u ON u.id = o.buyer_id LEFT JOIN group_bookings g ON g.id = o.group_id WHERE o.paid_at IS NOT NULL AND (o.reference ILIKE ${like} OR g.reference ILIKE ${like} OR g.name ILIKE ${like}) ORDER BY o.created_at DESC`],
  ['gates.read', (like) => sql`SELECT 'Gate' AS kind, name AS title, initcap(status) AS detail, '/admin/tools/gates' AS link, is_demo AS "isDemo" FROM gates WHERE name ILIKE ${like} ORDER BY name`],
  ['rooms.manage', (like) => sql`SELECT initcap(kind) AS kind, name AS title, coalesce('Holds ' || capacity, 'Capacity not set') AS detail, '/admin/tools/rooms' AS link, is_demo AS "isDemo" FROM spaces WHERE name ILIKE ${like} ORDER BY name`],
  ['resources.manage', (like) => sql`SELECT 'Equipment' AS kind, name AS title, category || ', ' || total_quantity || ' in total' AS detail, '/admin/tools/equipment' AS link, is_demo AS "isDemo" FROM resources WHERE name ILIKE ${like} OR category ILIKE ${like} ORDER BY name`],
];

export async function searchRecords(db: Database, p: Principal, q: string): Promise<SearchHit[]> {
  const like = sql`${`%${q.replace(/[\\%_]/g, '\\$&')}%`}`;
  const found = await Promise.all(sources.filter(([permission]) => holds(p, permission)).map(([, source]) =>
    rows<SearchHit & { look?: string | null }>(db, sql`SELECT * FROM (${source(like, q)}) x LIMIT ${EACH}`)));
  // `look` is what to search for on the screen the link opens.
  return found.flat().map(({ look, ...hit }) => ({ ...hit, link: look ? `${hit.link}?q=${encodeURIComponent(look)}` : hit.link }));
}
