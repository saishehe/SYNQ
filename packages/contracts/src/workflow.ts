import { z } from 'zod';
import { priorities } from './ops.ts';

export const workflowConditions = {
  needs_auditorium: 'The venue is an auditorium',
  needs_room: 'There is a venue that is not an auditorium',
  needs_resources: 'Equipment has been requested',
  needs_wallet: 'Wallet arrangements are needed',
  is_pro_show: 'It is a pro-show',
  near_proshow: 'It overlaps a pro-show',
} as const;
export type WorkflowCondition = keyof typeof workflowConditions;

export const taskDecisionBody = z.strictObject({ decision: z.enum(['approve', 'reject', 'complete']), note: z.string().trim().max(2000).optional() });
export const taskAssignBody = z.strictObject({ userId: z.uuid() });
export const taskPatch = z.strictObject({ priority: z.enum(priorities).optional(), dueAt: z.iso.datetime({ offset: true }).optional() });

const stepKey = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use lower-case letters, digits and underscores');
export const workflowStep = z.strictObject({
  key: stepKey,
  name: z.string().trim().min(1, 'Required').max(120),
  kind: z.enum(['approval', 'action', 'information']),
  /** Empty only for the built-in steps owned by a ticket's own area or by the requester. */
  areaKey: z.string().max(40).nullable(),
  condition: z.enum(Object.keys(workflowConditions) as [WorkflowCondition, ...WorkflowCondition[]]).nullable(),
  priority: z.enum(priorities),
  dueMinutes: z.number().int().positive().max(525_600).nullable(),
  /** Counted after the step is ready, before the start, or after the end. */
  dueFrom: z.enum(['ready', 'start', 'end']),
  blocking: z.boolean(),
  /** Where work resumes if this approval is refused. Empty: the workflow ends. */
  onReject: stepKey.nullable(),
  dependsOn: z.array(stepKey).max(20),
});
export type WorkflowStep = z.infer<typeof workflowStep>;
export const workflowTemplateBody = z.strictObject({
  key: stepKey, name: z.string().trim().min(1, 'Required').max(120), steps: z.array(workflowStep).min(1, 'Add at least one step').max(30),
});
export const workflowStartBody = z.strictObject({ templateKey: stepKey, title: z.string().trim().min(1, 'Required').max(140) });
export const escalationBody = z.strictObject({
  levels: z.array(z.strictObject({ departmentId: z.uuid().nullable(), afterMinutes: z.number().int().min(0).max(43_200) })).min(1, 'Keep at least one level').max(5),
});
