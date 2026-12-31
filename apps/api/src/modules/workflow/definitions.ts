import type { WorkflowCondition } from '@atmos/contracts';
import type { ClientBase } from 'pg';
import type { Binding, SubjectType } from './subjects.ts';

interface Step {
  key: string; name: string; kind: 'approval' | 'action' | 'information';
  /** An operational area, or whoever owns the ticket, or the person who started it. */
  owner: { area: string } | 'subject' | 'requester';
  after?: string[]; when?: WorkflowCondition;
  /** The step finishes only when this record does. Without it, a person completes the step. */
  record?: Binding;
  due?: number; dueFrom?: 'start' | 'end'; priority?: 'high'; onReject?: string; optional?: true; removable?: true;
}
interface Definition { name: string; subject: SubjectType; steps: Step[] }

const HOUR = 60;
const DAY = 24 * HOUR;
const area = (key: string) => ({ area: key });

/**
 * The built-in workflows. This is data, not behaviour: the engine knows nothing about any of them.
 * Loaded as version 1; Admin's later versions are never overwritten.
 */
export const definitions = {
  cultural_event: {
    name: 'Cultural event', subject: 'event', steps: [
      { key: 'review', name: 'Review the event', kind: 'approval', owner: area('cultural'), record: 'event_review', due: DAY },
      { key: 'room', name: 'Confirm the room', kind: 'approval', owner: area('rooms'), after: ['review'], when: 'needs_room', record: 'reservation', due: DAY },
      { key: 'equipment', name: 'Decide equipment requests', kind: 'action', owner: area('resources'), after: ['review'], when: 'needs_resources', record: 'resource_requests', due: DAY },
      { key: 'auditorium', name: 'Approve the auditorium', kind: 'approval', owner: area('auditorium'), after: ['review'], when: 'needs_auditorium', record: 'reservation', due: DAY, priority: 'high' },
      { key: 'coordination', name: 'Overlaps a pro-show', kind: 'information', owner: area('proshows'), after: ['review'], when: 'near_proshow', optional: true, removable: true },
      { key: 'security', name: 'Plan security and gates', kind: 'action', owner: area('security'), after: ['room', 'equipment', 'auditorium'], due: DAY, dueFrom: 'start', removable: true },
      { key: 'publish', name: 'Publish to attendees', kind: 'action', owner: area('cultural'), after: ['security'], record: 'event_publication', due: DAY / 2 },
    ],
  },
  pro_show: {
    name: 'Pro-show', subject: 'event', steps: [
      { key: 'plan', name: 'Finish the plan and send for approval', kind: 'action', owner: area('proshows'), record: 'proshow_plan', due: 3 * DAY },
      { key: 'approval', name: 'Approve the pro-show', kind: 'approval', owner: area('proshow_approval'), after: ['plan'], record: 'proshow_approval', due: DAY, priority: 'high', onReject: 'plan' },
      { key: 'room', name: 'Confirm the venue', kind: 'approval', owner: area('rooms'), after: ['approval'], when: 'needs_room', record: 'reservation', due: DAY, onReject: 'plan' },
      { key: 'auditorium', name: 'Approve the auditorium', kind: 'approval', owner: area('auditorium'), after: ['approval'], when: 'needs_auditorium', record: 'reservation', due: DAY, priority: 'high', onReject: 'plan' },
      { key: 'equipment', name: 'Decide equipment requests', kind: 'action', owner: area('resources'), after: ['approval'], when: 'needs_resources', record: 'resource_requests', due: DAY },
      { key: 'wallet', name: 'Wallet arrangements needed', kind: 'information', owner: area('wallet'), after: ['approval'], when: 'needs_wallet', optional: true, removable: true },
      { key: 'gates', name: 'Set the entry gates and times', kind: 'action', owner: area('security'), after: ['room', 'auditorium'], record: 'entry_window', due: 2 * DAY, dueFrom: 'start', priority: 'high' },
      { key: 'security', name: 'Confirm security arrangements', kind: 'action', owner: area('security'), after: ['room', 'auditorium'], due: 2 * DAY, dueFrom: 'start', priority: 'high', removable: true },
      { key: 'eligibility', name: 'Set attendee eligibility and places', kind: 'action', owner: area('proshows'), after: ['gates', 'security'], record: 'proshow_quota', due: DAY },
      { key: 'publish', name: 'Publish to attendees', kind: 'action', owner: area('proshows'), after: ['eligibility', 'equipment'], record: 'proshow_publication', due: DAY / 2 },
    ],
  },
  room_request: {
    name: 'Room request', subject: 'reservation', steps: [
      { key: 'review', name: 'Review the room request', kind: 'approval', owner: area('rooms'), when: 'needs_room', record: 'reservation', due: DAY },
      { key: 'auditorium', name: 'Approve the auditorium', kind: 'approval', owner: area('auditorium'), when: 'needs_auditorium', record: 'reservation', due: DAY, priority: 'high' },
      { key: 'close', name: 'Check the room and close', kind: 'action', owner: area('rooms'), after: ['review'], when: 'needs_room', record: 'reservation_closed', due: 2 * HOUR, dueFrom: 'end' },
      { key: 'close_auditorium', name: 'Check the auditorium and close', kind: 'action', owner: area('auditorium'), after: ['auditorium'], when: 'needs_auditorium', record: 'reservation_closed', due: 2 * HOUR, dueFrom: 'end' },
    ],
  },
  equipment_request: {
    name: 'Equipment request', subject: 'resource_request', steps: [
      { key: 'review', name: 'Review the equipment request', kind: 'approval', owner: area('resources'), record: 'resource_request', due: DAY },
      { key: 'issue', name: 'Hand over the equipment', kind: 'action', owner: area('resources'), after: ['review'], record: 'allocation_issued', due: HOUR, dueFrom: 'start' },
      { key: 'return', name: 'Take back and close', kind: 'action', owner: area('resources'), after: ['issue'], record: 'allocation_returned', due: HOUR, dueFrom: 'end' },
    ],
  },
  help_ticket: {
    name: 'Help ticket', subject: 'ticket', steps: [
      { key: 'assign', name: 'Assign the ticket', kind: 'action', owner: 'subject', record: 'ticket_assigned', due: HOUR },
      { key: 'resolve', name: 'Resolve the ticket', kind: 'action', owner: 'subject', after: ['assign'], record: 'ticket_resolved', due: DAY },
      { key: 'tell', name: 'Your help ticket was resolved', kind: 'information', owner: 'requester', after: ['resolve'] },
    ],
  },
} satisfies Record<string, Definition>;
export type DefinitionKey = keyof typeof definitions;

export async function seedWorkflows(client: ClientBase): Promise<void> {
  for (const [key, definition] of Object.entries(definitions) as [string, Definition][]) {
    const { rows: [template] } = await client.query(`INSERT INTO workflow_templates (key, version, name, subject, active)
      SELECT $1, 1, $2, $3, true WHERE NOT EXISTS (SELECT 1 FROM workflow_templates WHERE key = $1) RETURNING id`, [key, definition.name, definition.subject]);
    if (!template) continue;
    for (const [position, s] of definition.steps.entries()) {
      const owner = typeof s.owner === 'string' ? s.owner : 'area';
      await client.query(`INSERT INTO workflow_template_steps (template_id, key, name, kind, position, owner, area_id, condition,
          completes_with, blocking, priority, due_minutes, due_from, on_reject, locked)
        VALUES ($1,$2,$3,$4,$5,$6,(SELECT id FROM operational_areas WHERE key = $7),$8,$9,$10,$11,$12,$13,$14,$15)`,
      [template.id, s.key, s.name, s.kind, position, owner, typeof s.owner === 'string' ? null : s.owner.area, s.when ?? null,
        s.record ?? null, !s.optional, s.priority ?? 'normal', s.due ?? null, s.dueFrom ?? 'ready', s.onReject ?? null, !s.removable]);
    }
    for (const s of definition.steps) {
      for (const before of s.after ?? []) {
        await client.query('INSERT INTO workflow_template_dependencies VALUES ($1,$2,$3)', [template.id, s.key, before]);
      }
    }
  }
}
