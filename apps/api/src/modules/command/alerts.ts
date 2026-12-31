import type { Permission } from '@atmos/contracts';
import { sql } from 'kysely';
import type { Database } from '../../db/client.ts';
import { broadcast, first, rows, tx } from '../shared.ts';

/** Who may read each kind of alert: the permission that guards the records it is about. */
export const alertPermission: Record<string, Permission> = {
  gate_congestion: 'gates.read', scan_conflict: 'scan_conflicts.manage', room_conflict: 'rooms.manage', resource_shortage: 'resources.manage',
  low_stock: 'vendors.manage', failed_transactions: 'finance.read', ledger_mismatch: 'finance.read', emergency: 'emergency.publish',
};

/** Payments refused in 15 minutes before it counts as a fault. Too little money in a wallet is not a fault. */
export const REFUSED_PAYMENTS = 5;

/** Each row is something wrong right now, worked out from live records. */
const conditions = sql`
  SELECT 'gate_congestion' AS kind, 'critical' AS severity, 'watch:gate-rate:' || g.id AS key, g.name || ': scans have reached the limit of ' || g.congestion_scans_per_minute || ' a minute' AS message, 'gate' AS entity_type, g.id::text AS entity_id
    FROM gates g WHERE g.congestion_scans_per_minute IS NOT NULL AND (SELECT count(*) FROM scan_records s JOIN scanner_groups sg ON sg.id = s.scanner_group_id
      WHERE sg.gate_id = g.id AND s.scanned_at > now() - interval '5 minutes' AND s.scanned_at <= now()) >= g.congestion_scans_per_minute * 5
  UNION ALL
  SELECT 'gate_congestion', 'warning', 'watch:gate-crowd:' || g.id, g.name || ': a large crowd was reported', 'gate', g.id::text
    FROM gates g JOIN LATERAL (SELECT level FROM crowd_reports WHERE gate_id = g.id AND created_at > now() - interval '30 minutes' ORDER BY created_at DESC LIMIT 1) c ON c.level = 'high'
  UNION ALL
  SELECT 'room_conflict', 'warning', 'watch:room:' || s.id, s.name || ': requests overlap with each other or with a booking', 'space', s.id::text
    FROM spaces s WHERE EXISTS (SELECT 1 FROM reservations a JOIN reservations b ON b.space_id = a.space_id AND b.id <> a.id AND b.during && a.during AND b.status IN ('requested','held','confirmed')
      WHERE a.space_id = s.id AND a.status = 'requested' AND upper(a.during) > now())
  UNION ALL
  SELECT 'resource_shortage', 'warning', 'watch:equipment:' || r.id, r.name || ': ' || r.free || ' of ' || r.total_quantity || ' available', 'resource', r.id::text
    FROM (SELECT r.*, (r.total_quantity - r.unusable_quantity - coalesce((SELECT sum(a.quantity) FROM resource_allocations a
      WHERE a.resource_id = r.id AND a.status IN ('reserved','issued') AND allocation_period(a.during, a.status) @> now()), 0))::int AS free FROM resources r) r
    WHERE r.low_stock_threshold > 0 AND r.free <= r.low_stock_threshold
  UNION ALL
  SELECT 'low_stock', 'warning', 'watch:stock:' || m.id, v.name || ': ' || m.name || CASE WHEN m.stock = 0 THEN ' has sold out' ELSE ', only ' || m.stock || ' left' END, 'vendor', v.id::text
    FROM menu_items m JOIN vendors v ON v.id = m.vendor_id WHERE v.status = 'active' AND m.archived_at IS NULL AND m.available AND m.stock <= coalesce(m.low_stock_threshold, 0)
  UNION ALL
  SELECT 'failed_transactions', 'critical', 'watch:refills', n || CASE WHEN n = 1 THEN ' cash refill has' ELSE ' cash refills have' END || ' not reached a wallet', 'refill', NULL
    FROM (SELECT count(*) AS n FROM refills WHERE status = 'failed' AND method = 'cash' AND returned_at IS NULL) f WHERE n > 0
  UNION ALL
  SELECT 'failed_transactions', 'warning', 'watch:payments', 'At least ' || ${sql.lit(REFUSED_PAYMENTS)} || ' stall payments were refused in 15 minutes, not counting low balances', 'order', NULL
    FROM (SELECT count(*) AS n FROM audit_logs WHERE action = 'payment.refused' AND created_at > now() - interval '15 minutes' AND details ->> 'reason' <> 'insufficient_balance') f WHERE n >= ${sql.lit(REFUSED_PAYMENTS)}`;

/** Opens an alert when a condition starts and closes it when the condition ends. Safe with several servers running. */
export async function watchConditions(db: Database) {
  return tx(db, async (trx) => {
    if (!(await first(trx, sql`SELECT pg_try_advisory_xact_lock(hashtext('watch-conditions')) AS mine`))?.mine) return false;
    const now = await rows(trx, sql`SELECT * FROM (${conditions}) c`);
    const keys = now.map((c) => c.key as string);
    const closed = await rows(trx, sql`UPDATE alerts SET resolved_at = now() WHERE resolved_at IS NULL AND starts_with(dedupe_key, 'watch:') AND dedupe_key <> ALL(${keys}::text[]) RETURNING id`);
    const opened = now.length ? await rows(trx, sql`INSERT INTO alerts (kind, severity, dedupe_key, message, entity_type, entity_id)
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(now)}::jsonb) AS c(kind text, severity text, key text, message text, entity_type text, entity_id text)
      ON CONFLICT (dedupe_key) WHERE resolved_at IS NULL DO UPDATE SET message = EXCLUDED.message WHERE alerts.message <> EXCLUDED.message RETURNING id`) : [];
    if (closed.length || opened.length) await broadcast(trx, 'alerts', ['admin']);
    return true;
  });
}
