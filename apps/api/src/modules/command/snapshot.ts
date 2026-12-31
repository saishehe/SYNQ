import type { Permission, Period, Point, Snapshot } from '@atmos/contracts';
import { type RawBuilder, sql } from 'kysely';
import { holds, type Principal } from '../../core/principal.ts';
import type { Database } from '../../db/client.ts';
import { first, found, rows } from '../shared.ts';
import { alertPermission } from './alerts.ts';

type Sql = RawBuilder<unknown>;
/** What every section needs to know about the question being asked. */
interface Scope {
  db: Database; from: Date; unit: 'hour' | 'day' | 'week';
  /** Falls in the chosen period */
  within: (time: Sql) => Sql;
  /** Leaves out demo records when they are not wanted */
  keep: (isDemo: Sql) => Sql;
  /** Totals per hour, day or week in campus time. Empty ones are kept, so gaps show. The source has columns t and v. */
  chart: (source: Sql) => Promise<Point[]>;
}

const zone = sql`'Asia/Kolkata'`;

async function people({ db, within, keep, chart }: Scope) {
  const who = sql`role_key IN ('student','guest') AND ${keep(sql`is_demo`)}`;
  return {
    ...await found(db, sql`SELECT count(*) FILTER (WHERE is_demo)::int AS demo,
      count(*) FILTER (WHERE role_key = 'student')::int AS students, count(*) FILTER (WHERE role_key = 'guest')::int AS guests,
      count(*) FILTER (WHERE role_key = 'student' AND ${within(sql`created_at`)})::int AS "newStudents",
      count(*) FILTER (WHERE role_key = 'guest' AND ${within(sql`created_at`)})::int AS "newGuests",
      count(*) FILTER (WHERE status <> 'active')::int AS suspended,
      (SELECT count(*)::int FROM guest_invitations i JOIN users u ON u.id = i.invited_by WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() AND ${keep(sql`u.is_demo`)}) AS "invitationsWaiting",
      (SELECT count(*)::int FROM group_bookings b JOIN users u ON u.id = b.leader_id WHERE b.status = 'open' AND ${keep(sql`u.is_demo`)}) AS "openGroups"
      FROM users WHERE ${who}`, 'Figures'),
    guestKinds: await rows(db, sql`SELECT coalesce(p.category, 'visitor') AS category, count(*)::int AS count FROM users u LEFT JOIN guest_profiles p ON p.user_id = u.id
      WHERE u.role_key = 'guest' AND ${keep(sql`u.is_demo`)} GROUP BY 1 ORDER BY 2 DESC, 1`),
    registrations: await chart(sql`SELECT created_at AS t, 1 AS v FROM users WHERE ${who}`),
  };
}

async function tickets({ db, within, keep }: Scope) {
  const types = await rows(db, sql`SELECT k.key, k.name, k.on_sale AS "onSale", k.price_paise::float8 AS "pricePaise", k.quantity, k.quantity - k.sold AS remaining,
      count(t.id) FILTER (WHERE t.status = 'active')::int AS sold, count(t.id) FILTER (WHERE t.status = 'reserved')::int AS reserved,
      count(t.id) FILTER (WHERE t.status = 'refunded')::int AS refunded, count(t.id) FILTER (WHERE t.status = 'active' AND ${within(sql`t.paid_at`)})::int AS "soldInPeriod",
      coalesce(sum(t.unit_price_paise) FILTER (WHERE t.ledger_transaction_id IS NOT NULL AND t.status <> 'refunded'), 0)::float8 AS "revenuePaise", count(t.id) FILTER (WHERE t.is_demo AND t.status <> 'cancelled')::int AS demo
    FROM ticket_types k LEFT JOIN (SELECT t.*, o.paid_at, u.is_demo FROM tickets t JOIN ticket_orders o ON o.id = t.order_id JOIN users u ON u.id = o.buyer_id) t
      ON t.ticket_type_id = k.id AND ${keep(sql`t.is_demo`)}
    GROUP BY k.id ORDER BY k.key DESC`);
  return { demo: types.reduce((n, t) => n + t.demo, 0), types: types.map(({ demo: _, ...t }) => t) };
}

async function proshows({ db, within, keep }: Scope) {
  const shows = await rows(db, sql`SELECT e.id, e.title, e.starts_at AS "from", e.status, e.is_demo AS "isDemo", a.gold_reserved AS "goldReserved", a.gold_quota AS "goldQuota",
      a.student_quota AS "studentQuota", count(c.id)::int AS claimed, count(c.id) FILTER (WHERE ${within(sql`c.created_at`)})::int AS "claimedInPeriod",
      count(c.id) FILTER (WHERE c.is_demo)::int AS demo
    FROM proshow_allocations a JOIN events e ON e.id = a.event_id
    LEFT JOIN (SELECT c.*, u.is_demo FROM proshow_claims c JOIN users u ON u.id = c.user_id WHERE c.status = 'active') c ON c.event_id = e.id AND ${keep(sql`c.is_demo`)}
    WHERE e.status <> 'cancelled' AND ${keep(sql`e.is_demo`)} GROUP BY e.id, a.event_id ORDER BY e.starts_at NULLS LAST`);
  return { demo: shows.reduce((n, s) => n + s.demo + (s.isDemo ? 1 : 0), 0), shows: shows.map(({ demo: _, ...s }) => s) };
}

/** A movement belongs to the wallet's owner, so what is left always equals what came in less what went out. */
async function wallet({ db, within, keep, chart }: Scope) {
  const moves = sql`SELECT t.id, t.kind, t.created_at, e.amount_paise AS amount, u.is_demo FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id
    JOIN ledger_accounts a ON a.id = e.account_id AND a.kind = 'wallet' JOIN wallets w ON w.id = a.wallet_id JOIN users u ON u.id = w.user_id WHERE ${keep(sql`u.is_demo`)}`;
  const sum = (kind: string, sign = 1) => sql`coalesce(sum(amount) FILTER (WHERE kind = ${sql.lit(kind)}), 0)::float8 * ${sql.lit(sign)}`;
  return {
    ...await found(db, sql`SELECT coalesce(sum(w.balance_paise), 0)::float8 AS "circulationPaise", count(*)::int AS wallets,
      count(*) FILTER (WHERE w.balance_paise > 0)::int AS funded, count(*) FILTER (WHERE w.status = 'frozen')::int AS frozen, count(*) FILTER (WHERE u.is_demo)::int AS demo
      FROM wallets w JOIN users u ON u.id = w.user_id WHERE ${keep(sql`u.is_demo`)}`, 'Figures'),
    ...await found(db, sql`SELECT count(*)::int AS transactions, ${sum('refill_cash')} AS "cashPaise", ${sum('refill_swd')} AS "swdPaise",
      ${sum('correction', -1)} AS "correctedPaise", ${sum('purchase', -1)} AS "spentPaise", ${sum('refund')} AS "refundedPaise" FROM (${moves}) m WHERE ${within(sql`created_at`)}`, 'Figures'),
    ...await found(db, sql`SELECT count(*)::int AS uncredited, coalesce(sum(f.amount_paise), 0)::float8 AS "uncreditedPaise"
      FROM refills f JOIN users u ON u.id = f.operator_id WHERE f.status = 'failed' AND f.method = 'cash' AND f.returned_at IS NULL AND ${keep(sql`u.is_demo`)}`, 'Figures'),
    ...await found(db, sql`SELECT
      (SELECT count(*)::int FROM refund_requests r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = o.attendee_id JOIN vendors v ON v.id = o.vendor_id
        WHERE r.status = 'requested' AND ${keep(sql`(u.is_demo OR v.is_demo)`)}) AS "refundsWaiting",
      (SELECT count(*)::int FROM cash_shifts s JOIN users u ON u.id = s.operator_id WHERE s.closed_at IS NULL AND ${keep(sql`u.is_demo`)}) AS "openShifts"`, 'Figures'),
    refills: await chart(sql`SELECT created_at AS t, amount AS v FROM (${moves}) m WHERE kind IN ('refill_cash','refill_swd')`),
    spending: await chart(sql`SELECT created_at AS t, -amount AS v FROM (${moves}) m WHERE kind = 'purchase'`),
  };
}

const orderFrom = sql`orders o JOIN users u ON u.id = o.attendee_id JOIN vendors v ON v.id = o.vendor_id`;
const orderDemo = sql`(u.is_demo OR v.is_demo)`;
/** Counted as a stall counts its own sales: by when the order was paid, leaving out those refunded since. */
async function sales({ db, within, keep, chart }: Scope) {
  const totals = sql`count(o.id) FILTER (WHERE o.status <> 'refunded')::int AS orders, coalesce(sum(o.total_paise) FILTER (WHERE o.status <> 'refunded'), 0)::float8 AS "revenuePaise",
    coalesce(sum(o.total_paise) FILTER (WHERE o.status = 'refunded'), 0)::float8 AS "refundedPaise"`;
  const counted = sql`${within(sql`o.created_at`)} AND ${keep(orderDemo)}`;
  return {
    ...await found(db, sql`SELECT ${totals}, count(*) FILTER (WHERE o.status = 'refunded')::int AS refunds, count(*) FILTER (WHERE ${orderDemo})::int AS demo FROM ${orderFrom} WHERE ${counted}`, 'Figures'),
    byTime: await chart(sql`SELECT o.created_at AS t, o.total_paise AS v FROM ${orderFrom} WHERE o.status <> 'refunded' AND ${keep(orderDemo)}`),
    stalls: await rows(db, sql`SELECT v.id, v.name, v.is_demo AS "isDemo", ${totals} FROM ${orderFrom} WHERE ${counted} GROUP BY v.id ORDER BY "revenuePaise" DESC, v.name`),
  };
}

async function stalls({ db, keep }: Scope) {
  const list = await rows(db, sql`SELECT v.id, v.name, v.stall_code AS code, v.status, v.is_demo AS "isDemo", q.level AS queue, q.created_at AS "queueAt",
      (SELECT count(*)::int FROM orders o JOIN users u ON u.id = o.attendee_id WHERE o.vendor_id = v.id AND o.status = 'paid' AND ${keep(sql`u.is_demo`)}) AS "toPrepare",
      (SELECT count(*)::int FROM menu_items m WHERE m.vendor_id = v.id AND m.archived_at IS NULL AND m.available AND m.stock <= coalesce(m.low_stock_threshold, 0)) AS "lowItems"
    FROM vendors v LEFT JOIN LATERAL (SELECT level, created_at FROM queue_reports WHERE vendor_id = v.id AND created_at > now() - interval '1 hour' ORDER BY created_at DESC LIMIT 1) q ON true
    WHERE v.status <> 'closed' AND ${keep(sql`v.is_demo`)} ORDER BY v.name`);
  return { demo: list.filter((v) => v.isDemo).length, total: list.length, open: list.filter((v) => v.status === 'active').length, stalls: list };
}

const scanDemo = sql`(g.is_demo OR coalesce(ou.is_demo, false) OR coalesce(bu.is_demo, false))`;
const scanFrom = sql`scan_records s JOIN scanner_groups sg ON sg.id = s.scanner_group_id JOIN gates g ON g.id = sg.gate_id LEFT JOIN passes p ON p.id = s.pass_id
  LEFT JOIN users ou ON ou.id = p.owner_id LEFT JOIN tickets tk ON tk.id = p.ticket_id LEFT JOIN ticket_orders tor ON tor.id = tk.order_id LEFT JOIN users bu ON bu.id = tor.buyer_id`;
async function gates({ db, within, keep, chart }: Scope) {
  const scans = sql`FROM ${scanFrom} WHERE ${within(sql`s.scanned_at`)} AND ${keep(scanDemo)}`;
  const onShift = sql`a.cancelled_at IS NULL AND a.during @> now()`;
  const list = await rows(db, sql`SELECT g.id, g.name, g.status, g.is_demo AS "isDemo", g.congestion_scans_per_minute AS limit, c.level AS crowd, c.created_at AS "crowdAt",
      coalesce(x.entries, 0) AS entries, coalesce(h.n, 0) AS "lastHour", coalesce(h.rate, 0) AS "perMinute", coalesce(h.last, x.last) AS "lastScanAt",
      (SELECT count(DISTINCT a.guard_id)::int FROM guard_assignments a JOIN scanner_groups sg ON sg.id = a.scanner_group_id WHERE sg.gate_id = g.id AND ${onShift}) AS guards
    FROM gates g
    LEFT JOIN (SELECT g.id, count(*) FILTER (WHERE s.accepted)::int AS entries, max(s.scanned_at) AS last ${scans} GROUP BY g.id) x ON x.id = g.id
    LEFT JOIN (SELECT g.id, count(*) FILTER (WHERE s.accepted)::int AS n, max(s.scanned_at) AS last,
        round(count(*) FILTER (WHERE s.scanned_at > now() - interval '5 minutes') / 5.0, 1)::float8 AS rate
      FROM ${scanFrom} WHERE s.scanned_at > now() - interval '1 hour' AND s.scanned_at <= now() AND ${keep(scanDemo)} GROUP BY g.id) h ON h.id = g.id
    LEFT JOIN LATERAL (SELECT level, created_at FROM crowd_reports WHERE gate_id = g.id AND created_at > now() - interval '1 hour' ORDER BY created_at DESC LIMIT 1) c ON true
    WHERE ${keep(sql`g.is_demo`)} ORDER BY g.name`);
  return {
    ...await found(db, sql`SELECT count(*) FILTER (WHERE s.accepted)::int AS entries, count(DISTINCT coalesce(p.owner_id, p.group_member_id)) FILTER (WHERE s.accepted)::int AS people,
      count(*) FILTER (WHERE NOT s.accepted)::int AS refused, count(*) FILTER (WHERE s.accepted AND s.captured_offline)::int AS offline, count(*) FILTER (WHERE ${scanDemo})::int AS demo ${scans}`, 'Figures'),
    ...await found(db, sql`SELECT
      (SELECT count(*)::int FROM scan_conflicts c JOIN scan_records r ON r.scan_id = c.second_scan_id JOIN (SELECT s.scan_id FROM ${scanFrom} WHERE ${keep(scanDemo)}) k ON k.scan_id = r.scan_id WHERE c.status = 'open') AS "toReview",
      (SELECT count(DISTINCT a.guard_id)::int FROM guard_assignments a JOIN users u ON u.id = a.guard_id WHERE ${onShift} AND ${keep(sql`u.is_demo`)}) AS "guardsOnShift"`, 'Figures'),
    byCategory: await rows(db, sql`SELECT p.category, count(*)::int AS count ${scans} AND s.accepted GROUP BY 1 ORDER BY 2 DESC, 1`),
    refusals: await rows(db, sql`SELECT s.reason, count(*)::int AS count ${scans} AND NOT s.accepted GROUP BY 1 ORDER BY 2 DESC, 1`),
    footfall: await chart(sql`SELECT s.scanned_at AS t, 1 AS v FROM ${scanFrom} WHERE s.accepted AND ${keep(scanDemo)}`),
    gates: list,
  };
}

async function events({ db, within, keep }: Scope) {
  const columns = sql`e.id, e.title, e.kind, coalesce(c.name, d.name) AS organiser, s.name AS venue, e.starts_at AS "from", e.ends_at AS "to", e.is_demo AS "isDemo"`;
  const from = sql`events e LEFT JOIN clubs c ON c.id = e.club_id LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN spaces s ON s.id = e.space_id`;
  const list = (when: Sql) => rows(db, sql`SELECT ${columns}, (SELECT i.id FROM workflow_instances i WHERE i.subject_type = 'event' AND i.subject_id = e.id ORDER BY i.created_at DESC LIMIT 1) AS "workflowId"
    FROM ${from} WHERE e.status = 'published' AND ${keep(sql`e.is_demo`)} AND ${when} ORDER BY e.starts_at LIMIT 20`);
  return {
    ...await found(db, sql`SELECT count(*)::int AS demo FROM events e WHERE e.is_demo AND ${keep(sql`e.is_demo`)}`, 'Figures'),
    active: await list(sql`e.starts_at <= now() AND e.ends_at > now()`),
    upcoming: await list(sql`e.starts_at > now()`),
    byStatus: await rows(db, sql`SELECT kind, status, count(*)::int AS count FROM events e WHERE ${keep(sql`e.is_demo`)} GROUP BY 1, 2 ORDER BY 1, 2`),
    attendance: await rows(db, sql`SELECT e.id, e.title, e.starts_at AS "from", e.is_demo AS "isDemo",
        (SELECT count(*)::int FROM personal_schedule_items p JOIN users u ON u.id = p.user_id WHERE p.event_id = e.id AND ${keep(sql`u.is_demo`)}) AS saved,
        CASE WHEN e.kind = 'proshow' THEN (SELECT count(DISTINCT coalesce(p.owner_id, p.group_member_id))::int FROM ${scanFrom} WHERE p.event_id = e.id AND s.accepted AND ${keep(scanDemo)}) END AS admitted
      FROM events e WHERE e.status IN ('published','completed') AND ${keep(sql`e.is_demo`)} AND (e.starts_at > now() OR ${within(sql`e.starts_at`)} OR e.ends_at > now()) ORDER BY e.starts_at LIMIT 30`),
  };
}

async function rooms({ db, keep, chart }: Scope) {
  const bookingFrom = sql`reservations r JOIN users u ON u.id = r.requested_by JOIN spaces s ON s.id = r.space_id`;
  const demo = sql`(u.is_demo OR s.is_demo)`;
  const list = await rows(db, sql`SELECT s.id, s.name, s.kind, s.is_demo AS "isDemo", n.team AS "usedBy", n.until,
      (SELECT min(lower(r.during)) FROM reservations r JOIN users u ON u.id = r.requested_by WHERE r.space_id = s.id AND r.status IN ('held','confirmed') AND lower(r.during) > now() AND ${keep(sql`u.is_demo`)}) AS next
    FROM spaces s LEFT JOIN LATERAL (SELECT coalesce(e.title, c.name, d.name, 'Personal booking') AS team, upper(r.during) AS until FROM reservations r JOIN users u ON u.id = r.requested_by
      LEFT JOIN events e ON e.id = r.event_id LEFT JOIN clubs c ON c.id = r.club_id LEFT JOIN departments d ON d.id = r.department_id
      WHERE r.space_id = s.id AND r.status = 'confirmed' AND r.during @> now() AND ${keep(sql`u.is_demo`)} LIMIT 1) n ON true
    WHERE s.active AND ${keep(sql`s.is_demo`)} ORDER BY n.team IS NULL, s.kind, s.name`);
  const counts = await found(db, sql`SELECT count(*) FILTER (WHERE r.status = 'requested' AND upper(r.during) > now())::int AS requested, count(*) FILTER (WHERE ${demo})::int AS "demoBookings",
    count(DISTINCT r.space_id) FILTER (WHERE r.status = 'requested' AND upper(r.during) > now() AND EXISTS (SELECT 1 FROM reservations b WHERE b.space_id = r.space_id AND b.id <> r.id
      AND b.status IN ('requested','held','confirmed') AND b.during && r.during))::int AS clashes FROM ${bookingFrom} WHERE ${keep(demo)}`, 'Figures');
  return {
    demo: counts.demoBookings + list.filter((s) => s.isDemo).length, requested: counts.requested, clashes: counts.clashes,
    total: list.length, inUse: list.filter((s) => s.usedBy).length, rooms: list,
    bookings: await chart(sql`SELECT r.created_at AS t, 1 AS v FROM ${bookingFrom} WHERE ${keep(demo)}`),
  };
}

async function equipment({ db, keep }: Scope) {
  const list = await rows(db, sql`SELECT r.id, r.name, r.is_demo AS "isDemo", r.total_quantity AS total, r.unusable_quantity AS unusable, r.low_stock_threshold AS threshold, coalesce(o.n, 0)::int AS out,
      (r.total_quantity - r.unusable_quantity - coalesce(o.n, 0))::int AS available
    FROM resources r LEFT JOIN LATERAL (SELECT sum(quantity) AS n FROM resource_allocations a WHERE a.resource_id = r.id AND a.status IN ('reserved','issued') AND allocation_period(a.during, a.status) @> now()) o ON true
    WHERE ${keep(sql`r.is_demo`)} ORDER BY r.name`);
  const add = (key: string) => list.reduce((n, r) => n + r[key], 0) as number;
  return {
    demo: list.filter((r) => r.isDemo).length, items: list.length, units: add('total'), available: add('available'), out: add('out'), unusable: add('unusable'),
    ...await found(db, sql`SELECT
      (SELECT count(*)::int FROM resource_allocations a JOIN resources r ON r.id = a.resource_id WHERE a.status = 'issued' AND upper(a.during) < now() AND ${keep(sql`r.is_demo`)}) AS overdue,
      (SELECT count(*)::int FROM resource_requests q JOIN resources r ON r.id = q.resource_id WHERE q.status = 'requested' AND ${keep(sql`r.is_demo`)}) AS requested`, 'Figures'),
    low: list.filter((r) => r.available <= r.threshold).map(({ id, name, available, total, threshold, isDemo }) => ({ id, name, available, total, threshold, isDemo })),
  };
}

async function work({ db, within, keep }: Scope) {
  const open = sql`i.status = 'running' AND t.status IN ('ready','in_progress') AND t.owner <> 'requester'`;
  // A delegate is a person, so the area stands in for their name.
  const teams = await rows(db, sql`SELECT coalesce(c.name, d.name, CASE WHEN a.delegated_user_id IS NOT NULL THEN a.name || ' (delegated)' END, 'Super Admin') AS team, CASE WHEN c.id IS NULL THEN d.key END AS department,
      count(*) FILTER (WHERE ${open})::int AS open, count(*) FILTER (WHERE ${open} AND t.kind = 'approval')::int AS approvals, count(*) FILTER (WHERE ${open} AND t.due_at < now())::int AS overdue,
      count(*) FILTER (WHERE ${open} AND t.escalation_level > 0)::int AS escalated, count(*) FILTER (WHERE t.status = 'completed' AND t.kind <> 'information' AND ${within(sql`t.decided_at`)})::int AS done
    FROM workflow_tasks t JOIN workflow_instances i ON i.id = t.instance_id JOIN users u ON u.id = i.started_by LEFT JOIN operational_areas a ON a.id = t.area_id
      LEFT JOIN departments d ON d.id = a.delegated_department_id LEFT JOIN clubs c ON c.id = t.club_id
    WHERE t.owner <> 'requester' AND ${keep(sql`u.is_demo`)} GROUP BY 1, 2 ORDER BY overdue DESC, open DESC, team`);
  const add = (key: string) => teams.reduce((n, t) => n + t[key], 0) as number;
  return {
    ...await found(db, sql`SELECT count(*) FILTER (WHERE i.status = 'running')::int AS running, count(*) FILTER (WHERE i.status = 'completed' AND ${within(sql`i.finished_at`)})::int AS "finishedInPeriod",
      count(*) FILTER (WHERE u.is_demo)::int AS demo FROM workflow_instances i JOIN users u ON u.id = i.started_by WHERE ${keep(sql`u.is_demo`)}`, 'Figures'),
    approvals: add('approvals'), overdue: add('overdue'), teams: teams.filter((t) => t.open || t.done),
  };
}

async function help({ db, within, keep }: Scope) {
  const from = sql`helpdesk_tickets t JOIN users u ON u.id = t.created_by JOIN operational_areas a ON a.id = t.area_id WHERE ${keep(sql`u.is_demo`)}`;
  const open = sql`t.status IN ('open','in_progress','waiting')`;
  return {
    ...await found(db, sql`SELECT count(*) FILTER (WHERE ${open})::int AS unresolved, count(*) FILTER (WHERE ${open} AND t.priority = 'urgent')::int AS urgent,
      count(*) FILTER (WHERE ${open} AND t.assignee_id IS NULL)::int AS unassigned, count(*) FILTER (WHERE ${within(sql`t.created_at`)})::int AS opened,
      count(*) FILTER (WHERE NOT ${open} AND ${within(sql`t.resolved_at`)})::int AS resolved, count(*) FILTER (WHERE u.is_demo)::int AS demo,
      round(extract(epoch FROM avg(t.resolved_at - t.created_at) FILTER (WHERE NOT ${open} AND ${within(sql`t.resolved_at`)})) / 3600, 1)::float8 AS "averageHours" FROM ${from}`, 'Figures'),
    byStatus: await rows(db, sql`SELECT t.status, count(*)::int AS count FROM ${from} GROUP BY 1 ORDER BY array_position(ARRAY['open','in_progress','waiting','resolved','closed'], t.status)`),
    byArea: await rows(db, sql`SELECT a.name AS area, count(*)::int AS count, count(*) FILTER (WHERE t.priority = 'urgent')::int AS urgent FROM ${from} AND ${open} GROUP BY 1 ORDER BY 2 DESC, 1`),
    // The subject is written by the person asking and may name someone, so it is left to the ticket itself.
    oldest: await rows(db, sql`SELECT t.id, t.number::int AS number, t.category, a.name AS area, t.priority, t.status, t.created_at AS at, u.is_demo AS "isDemo" FROM ${from} AND ${open}
      ORDER BY array_position(ARRAY['urgent','high','normal','low'], t.priority), t.created_at LIMIT 15`),
  };
}

async function stay({ db, keep }: Scope) {
  const buildings = await rows(db, sql`SELECT b.name, count(*)::int AS rooms, sum(u.capacity)::int AS places, bool_and(u.is_demo) AS "isDemo", count(*) FILTER (WHERE u.is_demo)::int AS demo,
      sum((SELECT count(*) FROM accommodation_allocations a JOIN users g ON g.id = a.guest_id WHERE a.unit_id = u.id AND a.cancelled_at IS NULL AND a.during @> now() AND ${keep(sql`g.is_demo`)}))::int AS occupied
    FROM accommodation_units u JOIN buildings b ON b.id = u.building_id WHERE ${keep(sql`u.is_demo`)} GROUP BY b.id ORDER BY b.name`);
  const add = (key: string) => buildings.reduce((n, b) => n + b[key], 0) as number;
  return {
    demo: add('demo'), places: add('places'), occupied: add('occupied'), buildings: buildings.map(({ demo: _, ...b }) => b),
    ...await found(db, sql`SELECT
      (SELECT count(*)::int FROM accommodation_allocations a JOIN accommodation_units n ON n.id = a.unit_id JOIN users g ON g.id = a.guest_id
        WHERE a.cancelled_at IS NULL AND lower(a.during) > now() AND ${keep(sql`(g.is_demo OR n.is_demo)`)}) AS arriving,
      (SELECT count(*)::int FROM users u WHERE u.role_key = 'guest' AND u.status = 'active' AND ${keep(sql`u.is_demo`)}
        AND EXISTS (SELECT 1 FROM guest_invitations i WHERE i.accepted_by = u.id AND i.revoked_at IS NULL AND i.needs_accommodation)
        AND NOT EXISTS (SELECT 1 FROM accommodation_allocations a WHERE a.guest_id = u.id AND a.cancelled_at IS NULL AND upper(a.during) > now())) AS waiting`, 'Figures'),
  };
}

async function emergency({ db, keep }: Scope) {
  const notices = await rows(db, sql`SELECT b.id, b.title, b.body, b.emergency_kind AS kind, coalesce(g.name, s.name) AS place, b.published_at AS at, b.is_demo AS "isDemo"
    FROM bulletins b LEFT JOIN gates g ON g.id = b.gate_id LEFT JOIN spaces s ON s.id = b.space_id
    WHERE b.category = 'emergency' AND b.withdrawn_at IS NULL AND b.published_at > now() - interval '24 hours' AND ${keep(sql`b.is_demo`)} ORDER BY b.published_at DESC LIMIT 10`);
  return { demo: notices.filter((n) => n.isDemo).length, notices };
}

/** Seeing the Command Centre is not enough: each part also needs the permission that guards its own records. */
const sections = {
  people: ['users.manage', people], tickets: ['tickets.manage', tickets], proshows: ['proshows.manage', proshows], wallet: ['finance.read', wallet],
  sales: ['finance.read', sales], stalls: ['vendors.manage', stalls], gates: ['gates.read', gates], events: ['events.manage', events], rooms: ['rooms.manage', rooms],
  equipment: ['resources.manage', equipment], work: ['command_centre.read', work], help: ['helpdesk.manage', help], stay: ['accommodation.manage', stay],
  emergency: ['emergency.publish', emergency],
} as const satisfies Record<string, readonly [Permission, (s: Scope) => Promise<object>]>;

const starts: Record<Period, Sql> = {
  today: sql`date_trunc('day', now(), ${zone})`, '24h': sql`date_trunc('hour', now(), ${zone}) - interval '23 hours'`,
  '7d': sql`date_trunc('day', now(), ${zone}) - interval '6 days'`,
  // Everything recorded belongs to an account, so nothing is older than the first one.
  all: sql`(SELECT date_trunc(CASE WHEN min(created_at) > now() - interval '60 days' THEN 'day' ELSE 'week' END, min(created_at), ${zone}) FROM users)`,
};

export async function readSnapshot(root: Database, p: Principal, { period, demo }: { period: Period; demo: 'include' | 'exclude' }): Promise<Snapshot> {
  // One view of the database, so figures in different sections always agree with each other.
  return root.transaction().setIsolationLevel('repeatable read').setAccessMode('read only').execute(async (db) => {
    const { at, from } = await found<{ at: Date; from: Date }>(db, sql`SELECT now() AS at, ${starts[period]} AS from`, 'Time');
    const unit = period === 'today' || period === '24h' ? 'hour' : +at - +from > 61 * 86_400_000 ? 'week' : 'day';
    const within = (time: Sql) => sql`(${time} >= ${from} AND ${time} <= now())`;
    const step = sql.lit(unit);
    const chart = (source: Sql) => rows<Point>(db, sql`SELECT to_char(b, 'YYYY-MM-DD"T"HH24:MI') AS at, coalesce(sum(x.v), 0)::float8 AS value, count(x.t)::int AS count
      FROM generate_series(date_trunc(${step}, ${from}::timestamptz AT TIME ZONE ${zone}), now() AT TIME ZONE ${zone}, ${sql.lit(`1 ${unit}`)}::interval) b
      LEFT JOIN (SELECT date_trunc(${step}, t AT TIME ZONE ${zone}) AS slot, t, v FROM (${source}) y WHERE ${within(sql`t`)}) x ON x.slot = b GROUP BY b ORDER BY b`);
    const scope: Scope = { db, from, unit, within, chart, keep: (isDemo) => (demo === 'include' ? sql`true` : sql`NOT ${isDemo}`) };

    const parts: Record<string, object> = {};
    for (const [name, [permission, read]] of Object.entries(sections)) if (holds(p, permission)) parts[name] = await read(scope);
    const day = await first(db, sql`SELECT label FROM fest_days WHERE now() >= starts_at AND now() < ends_at AND ${scope.keep(sql`is_demo`)}`);
    const alerts = (await rows(db, sql`SELECT id, kind, severity, message, created_at AS at, entity_type AS "entityType", entity_id AS "entityId" FROM alerts
      WHERE resolved_at IS NULL ORDER BY array_position(ARRAY['critical','warning','info'], severity), created_at DESC LIMIT 200`)).filter((a) => holds(p, alertPermission[a.kind] ?? 'command_centre.read'));
    return { at, from, unit, period, demo, festDay: day?.label ?? null, alerts, ...parts } as unknown as Snapshot;
  });
}
