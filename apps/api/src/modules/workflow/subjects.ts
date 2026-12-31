import type { Permission, WorkflowCondition } from '@atmos/contracts';
import { sql } from 'kysely';
import type { Database } from '../../db/client.ts';
import { first, rows, type Row } from '../shared.ts';

export type SubjectType = 'event' | 'reservation' | 'resource_request' | 'ticket' | 'manual';

/** What the engine needs to know about the record a workflow is about. */
export interface Facts {
  row: Row;
  start: Date | null; end: Date | null;
  cancelled: boolean;
  conditions: Partial<Record<WorkflowCondition, boolean>>;
  /** For steps owned by the record itself */
  areaId?: string; clubId?: string | null; assigneeId?: string | null; priority?: string;
}
const none: Facts = { row: {}, start: null, end: null, cancelled: false, conditions: {} };

export const subjectConditions: Record<SubjectType, WorkflowCondition[]> = {
  event: ['needs_auditorium', 'needs_room', 'needs_resources', 'needs_wallet', 'is_pro_show', 'near_proshow'],
  reservation: ['needs_auditorium', 'needs_room'], resource_request: [], ticket: [], manual: [],
};

const loaders: Record<Exclude<SubjectType, 'manual'>, (trx: Database, id: string) => Promise<Facts>> = {
  async event(trx, id) {
    const e = await first(trx, sql`SELECT e.*, s.kind AS space_kind,
      EXISTS (SELECT 1 FROM resource_requests q WHERE q.event_id = e.id AND q.status <> 'cancelled') AS equipment,
      EXISTS (SELECT 1 FROM events o WHERE o.kind = 'proshow' AND o.id <> e.id AND o.status IN ('submitted','approved','published')
        AND tstzrange(o.starts_at, o.ends_at) && tstzrange(e.starts_at, e.ends_at)) AS near_proshow
      FROM events e LEFT JOIN spaces s ON s.id = e.space_id WHERE e.id = ${id}`);
    if (!e) return { ...none, cancelled: true };
    return {
      row: e, start: e.starts_at, end: e.ends_at, cancelled: e.status === 'cancelled',
      conditions: {
        needs_auditorium: e.space_kind === 'auditorium', needs_room: !!e.space_kind && e.space_kind !== 'auditorium',
        needs_resources: e.equipment, needs_wallet: e.needs_wallet, is_pro_show: e.kind === 'proshow', near_proshow: e.near_proshow,
      },
    };
  },
  async reservation(trx, id) {
    const r = await first(trx, sql`SELECT r.*, lower(r.during) AS start, upper(r.during) AS "end", s.kind AS space_kind
      FROM reservations r JOIN spaces s ON s.id = r.space_id WHERE r.id = ${id}`);
    if (!r) return { ...none, cancelled: true };
    return {
      row: r, start: r.start, end: r.end, cancelled: r.status === 'cancelled',
      conditions: { needs_auditorium: r.space_kind === 'auditorium', needs_room: r.space_kind !== 'auditorium' },
    };
  },
  async resource_request(trx, id) {
    const q = await first(trx, sql`SELECT q.*, lower(q.during) AS start, upper(q.during) AS "end",
      a.status AS allocation_status FROM resource_requests q LEFT JOIN resource_allocations a ON a.request_id = q.id WHERE q.id = ${id}`);
    if (!q) return { ...none, cancelled: true };
    return { row: q, start: q.start, end: q.end, cancelled: q.status === 'cancelled' || q.allocation_status === 'cancelled', conditions: {} };
  },
  async ticket(trx, id) {
    const t = await first(trx, sql`SELECT * FROM helpdesk_tickets WHERE id = ${id}`);
    if (!t) return { ...none, cancelled: true };
    return {
      row: t, start: null, end: null, conditions: {},
      cancelled: t.status === 'closed' && !t.resolution, // withdrawn by the person who raised it
      areaId: t.area_id, clubId: t.club_id, assigneeId: t.assignee_id, priority: t.priority,
    };
  },
};
export const loadFacts = (trx: Database, type: SubjectType, id: string | null): Promise<Facts> =>
  type === 'manual' || !id ? Promise.resolve(none) : loaders[type](trx, id);

export type Verdict = { state: 'pending' } | { state: 'done' | 'rejected'; by?: string | null; note?: string | null };
const pending: Verdict = { state: 'pending' };

export interface BindingRule {
  /** What someone needs, in the owning team, to do this step. The record's own service checks it again. */
  permission: Permission;
  /** Checked again after completion: if the record is undone, the step reopens. */
  recheck?: true;
  verdict: (facts: Facts, trx: Database) => Verdict | Promise<Verdict>;
}

/** Who last did something, for records that do not store it themselves. */
const lastActor = async (trx: Database, action: string, field: 'entity' | 'eventId', id: string) =>
  (await first(trx, sql`SELECT actor_id FROM audit_logs WHERE action = ${action}
    AND ${field === 'entity' ? sql`entity_id = ${id}` : sql`details->>'eventId' = ${id}`} ORDER BY id DESC LIMIT 1`))?.actor_id as string | undefined;
const approved = (status: string) => ['approved', 'published', 'completed'].includes(status);
const publication = ({ row }: Facts): Verdict => (row.status === 'published' ? { state: 'done' } : pending);

/** The fixed vocabulary of records a step can wait for. */
export const bindings = {
  event_review: {
    permission: 'events.review',
    verdict: ({ row }) => (approved(row.status) ? { state: 'done', by: row.approved_by, note: row.review_note }
      // Refusing outright always leaves a reason; a club withdrawing its own event does not.
      : row.status === 'changes_requested' || (row.status === 'cancelled' && row.review_note) ? { state: 'rejected', note: row.review_note } : pending),
  },
  event_publication: { permission: 'events.review', verdict: publication },
  proshow_plan: { permission: 'proshows.manage', verdict: ({ row }) => (row.status === 'submitted' || approved(row.status) ? { state: 'done' } : pending) },
  proshow_approval: {
    permission: 'events.manage', // held by Super Admin alone
    verdict: ({ row }) => (approved(row.status) ? { state: 'done', by: row.approved_by }
      : row.status === 'changes_requested' ? { state: 'rejected', note: row.review_note } : pending),
  },
  proshow_quota: {
    permission: 'proshows.allocate',
    verdict: async ({ row }, trx) => (await first(trx, sql`SELECT 1 FROM proshow_allocations WHERE event_id = ${row.id}`)
      ? { state: 'done', by: await lastActor(trx, 'proshow.quota', 'entity', row.id) } : pending),
  },
  proshow_publication: { permission: 'proshows.manage', verdict: publication },
  reservation: {
    permission: 'rooms.manage', recheck: true,
    async verdict({ row }, trx) {
      const own = !('headcount' in row); // an event: look at its latest booking of the current venue
      const r = own ? await first(trx, sql`SELECT status, decided_by, decision_note FROM reservations
        WHERE event_id = ${row.id} AND space_id = ${row.space_id} ORDER BY created_at DESC, id DESC LIMIT 1`) : row;
      if (r?.status === 'confirmed' || (r?.status === 'released' && !own)) return { state: 'done', by: r.decided_by, note: r.decision_note };
      if (r?.status === 'rejected') return { state: 'rejected', by: r.decided_by, note: r.decision_note };
      if (r?.status === 'released' && own) return { state: 'rejected', note: 'The venue booking was released' };
      return pending;
    },
  },
  reservation_closed: {
    permission: 'rooms.manage',
    verdict: ({ row }) => (row.closed_at ? { state: 'done', by: row.closed_by } : row.status === 'released' ? { state: 'done' } : pending),
  },
  resource_requests: {
    permission: 'resources.manage', recheck: true,
    async verdict({ row }, trx) {
      const all = await rows(trx, sql`SELECT status, decided_by FROM resource_requests WHERE event_id = ${row.id} AND status <> 'cancelled' ORDER BY updated_at`);
      if (!all.length || all.some((q) => q.status === 'requested')) return pending;
      const refused = all.filter((q) => q.status === 'rejected').length;
      return { state: 'done', by: all.at(-1)!.decided_by, note: refused ? `${all.length - refused} allocated, ${refused} refused` : null };
    },
  },
  resource_request: {
    permission: 'resources.manage',
    verdict: ({ row }) => (row.status === 'approved' ? { state: 'done', by: row.decided_by, note: row.decision_note }
      : row.status === 'rejected' ? { state: 'rejected', by: row.decided_by, note: row.decision_note } : pending),
  },
  allocation_issued: { permission: 'resources.manage', verdict: ({ row }) => (['issued', 'returned'].includes(row.allocation_status) ? { state: 'done' } : pending) },
  allocation_returned: { permission: 'resources.manage', verdict: ({ row }) => (row.allocation_status === 'returned' ? { state: 'done' } : pending) },
  entry_window: {
    permission: 'gates.manage', recheck: true,
    verdict: async ({ row }, trx) => (await first(trx, sql`SELECT 1 FROM entry_windows WHERE event_id = ${row.id}`)
      ? { state: 'done', by: await lastActor(trx, 'gate.window', 'eventId', row.id) } : pending),
  },
  ticket_assigned: { permission: 'helpdesk.handle', verdict: ({ row }) => (row.assignee_id ? { state: 'done' } : pending) },
  ticket_resolved: {
    permission: 'helpdesk.handle',
    verdict: ({ row }) => (['resolved', 'closed'].includes(row.status) && row.resolution ? { state: 'done', note: row.resolution } : pending),
  },
} satisfies Record<string, BindingRule>;
export type Binding = keyof typeof bindings;
export const bindingOf = (key: string | null): BindingRule | null => (key ? bindings[key as Binding] ?? null : null);
