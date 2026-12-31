import { sql } from 'kysely';
import { holds, type Principal } from '../../core/principal.ts';
import type { Row } from '../shared.ts';
import { bindingOf } from './subjects.ts';

/** Fields needed to decide who may do what; select them with `taskColumns`. */
export const taskColumns = sql`t.id, t.instance_id AS "instanceId", t.step_key AS "stepKey", t.name, t.kind, t.status, t.priority, t.owner,
  t.completes_with AS record, t.due_at AS "dueAt", t.status IN ('ready','in_progress') AND t.due_at < now() AS overdue,
  t.escalation_level AS "escalationLevel", t.assignee_id AS "assigneeId", w.full_name AS assignee, t.area_id AS "areaId", a.name AS area,
  a.delegated_department_id AS "departmentId", d.name AS department, a.delegated_user_id AS "delegateId", v.full_name AS delegate,
  t.club_id AS "clubId", c.name AS club, i.title, i.subject_type AS "subjectType", i.subject_id AS "subjectId"`;
export const taskFrom = sql`workflow_tasks t JOIN workflow_instances i ON i.id = t.instance_id LEFT JOIN operational_areas a ON a.id = t.area_id
  LEFT JOIN departments d ON d.id = a.delegated_department_id LEFT JOIN users v ON v.id = a.delegated_user_id
  LEFT JOIN clubs c ON c.id = t.club_id LEFT JOIN users w ON w.id = t.assignee_id`;

const teamPermissions = (p: Principal, task: Row): Set<string> | undefined => (task.clubId
  ? p.clubs.get(task.clubId)?.permissions
  : [...p.departments.values()].find((d) => d.id === task.departmentId)?.permissions);

/** The owning team, holding what the step needs. Super Admin may act on anything. */
export function canAct(p: Principal, task: Row): boolean {
  if (task.owner === 'requester') return false;
  if (p.role === 'super_admin') return true;
  const needed = bindingOf(task.record)?.permission ?? 'workflow.act';
  if (!task.clubId && task.delegateId === p.userId) return !task.record || String(task.record).startsWith('ticket_') || holds(p, needed);
  return !!teamPermissions(p, task)?.has(needed);
}
export const canSee = (p: Principal, task: Row): boolean =>
  canAct(p, task) || task.assigneeId === p.userId || !!teamPermissions(p, task)?.has('workflow.act') || !!task.escalatedToMe;

/** SQL for tasks that might concern this person; `canSee` makes the final decision. */
export function nearby(p: Principal) {
  if (p.role === 'super_admin') return sql`true`;
  const departments = [...p.departments.values()].map((d) => d.id);
  return sql`(t.assignee_id = ${p.userId} OR a.delegated_user_id = ${p.userId} OR t.club_id = ANY(${[...p.clubs.keys()]}::uuid[])
    OR a.delegated_department_id = ANY(${departments}::uuid[]) OR ${escalatedTo(p)})`;
}
export const escalatedTo = (p: Principal) => sql`EXISTS (SELECT 1 FROM operational_area_escalations e WHERE e.area_id = t.area_id
  AND e.level <= t.escalation_level AND e.department_id = ANY(${[...p.departments.values()].filter((d) => d.permissions.has('workflow.act')).map((d) => d.id)}::uuid[]))`;
/** Someone who takes part in running workflows, rather than only starting them. */
export const isWorker = (p: Principal) => p.role === 'super_admin' || p.departments.size + p.clubs.size + p.areas.size > 0;
