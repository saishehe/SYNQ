import {
  escalationBody, taskAssignBody, taskDecisionBody, taskPatch, workflowConditions, workflowStartBody, workflowTemplateBody,
} from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import { assignTicket } from '../comms/tickets.ts';
import type { ModuleDeps } from '../deps.ts';
import { first, forbidden, found, idParam, log, rows, rule, tx, type Row } from '../shared.ts';
import { canAct, canSee, escalatedTo, isWorker, nearby, taskColumns, taskFrom } from './access.ts';
import { performers } from './actions.ts';
import { assignTask, cancelWorkflow, decideManual, rescheduleTask, startWorkflow, teamOf } from './engine.ts';
import { type Binding, subjectConditions, type SubjectType } from './subjects.ts';

const openFirst = sql`t.due_at < now() DESC NULLS LAST, array_position(ARRAY['urgent','high','normal','low'], t.priority), t.due_at NULLS LAST`;
const instanceColumns = sql`i.id, i.title, i.status, i.round, i.subject_type AS "subjectType", i.subject_id AS "subjectId", i.created_at AS "startedAt",
  i.finished_at AS "finishedAt", w.name AS workflow, u.full_name AS "startedBy",
  (SELECT count(*)::int FROM workflow_tasks t WHERE t.instance_id = i.id AND t.status IN ('completed','skipped')) AS done,
  (SELECT count(*)::int FROM workflow_tasks t WHERE t.instance_id = i.id) AS total,
  coalesce((SELECT json_agg(json_build_object('name', t.name, 'owner', coalesce(c.name, d.name, v.full_name, 'Super Admin'), 'overdue', coalesce(t.due_at < now(), false)) ORDER BY t.position)
    FROM workflow_tasks t LEFT JOIN operational_areas a ON a.id = t.area_id LEFT JOIN departments d ON d.id = a.delegated_department_id
    LEFT JOIN users v ON v.id = a.delegated_user_id LEFT JOIN clubs c ON c.id = t.club_id
    WHERE t.instance_id = i.id AND t.status IN ('ready','in_progress')), '[]') AS current`;
const instanceFrom = sql`workflow_instances i JOIN workflow_templates w ON w.id = i.template_id JOIN users u ON u.id = i.started_by`;

/** Adds what this person may do, and whether a button can do it or it is done on the record's own screen. */
export const present = (p: Principal, task: Row) => {
  const { escalatedToMe, delegateId: _, ...rest } = task;
  return { ...rest, escalatedToMe: !!escalatedToMe, mine: task.assigneeId === p.userId, canAct: canAct(p, task), here: !task.record || !!performers[task.record as Binding] };
};

export function workflowRoutes({ db }: ModuleDeps): Route[] {
  const self = { kind: 'self' } as const;
  const configure = { kind: 'permission', permission: 'workflow.configure' } as const;
  const oversee = { kind: 'permission', permission: 'command_centre.read' } as const;

  const inbox = async (p: Principal, where = sql`true`) =>
    (await rows(db, sql`SELECT ${taskColumns}, ${escalatedTo(p)} AS "escalatedToMe" FROM ${taskFrom}
      WHERE i.status = 'running' AND t.status IN ('ready','in_progress') AND t.owner <> 'requester' AND ${nearby(p)} AND ${where}
      ORDER BY ${openFirst} LIMIT 300`)).filter((t) => canSee(p, t)).map((t) => present(p, t));

  /** The task, if this person may act on it. One they cannot see does not exist for them. */
  async function mine(trx: Database, p: Principal, id: string): Promise<Row> {
    const task = await found(trx, sql`SELECT ${taskColumns}, ${escalatedTo(p)} AS "escalatedToMe" FROM ${taskFrom} WHERE t.id = ${id}`, 'Task');
    if (canAct(p, task)) return task;
    if (canSee(p, task)) throw forbidden();
    return found(trx, sql`SELECT 1 WHERE false`, 'Task');
  }

  return [
    route({
      method: 'get', path: '/workflow/tasks', policy: self,
      handler: async ({ principal }) => {
        if (!isWorker(principal)) throw forbidden();
        return inbox(principal);
      },
    }),
    route({
      method: 'get', path: '/departments/:key/tasks', policy: { kind: 'department', permission: 'workflow.act' }, params: z.object({ key: z.string().regex(/^[a-z_]{2,30}$/) }),
      handler: ({ params, principal }) => inbox(principal, sql`t.club_id IS NULL AND d.key = ${params.key}`),
    }),
    route({
      method: 'get', path: '/workflow/tasks/:id/people', policy: self, params: idParam,
      handler: async ({ params, principal }) => {
        const task = await mine(db, principal, params.id);
        const ids = await teamOf(db, { area_id: task.areaId, club_id: task.clubId, completes_with: task.record });
        return rows(db, sql`SELECT id, full_name AS name FROM users WHERE id = ANY(${[...new Set([...ids, principal.userId])]}::uuid[]) ORDER BY full_name`);
      },
    }),
    route({
      method: 'post', path: '/workflow/tasks/:id/assign', policy: self, params: idParam, body: taskAssignBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const task = await mine(trx, principal, params.id);
        if (String(task.record).startsWith('ticket_')) return assignTicket(trx, req, principal, task.subjectId, body.userId);
        const team = await teamOf(trx, { area_id: task.areaId, club_id: task.clubId, completes_with: task.record });
        if (!team.includes(body.userId) && body.userId !== principal.userId) throw rule('That person cannot do this task');
        await assignTask(trx, principal.userId, params.id, body.userId);
        await log(trx, req, principal, 'workflow.assign', 'workflow_task', params.id, body);
      }),
    }),
    route({
      method: 'post', path: '/workflow/tasks/:id/start', policy: self, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const task = await mine(trx, principal, params.id);
        if (String(task.record).startsWith('ticket_')) return assignTicket(trx, req, principal, task.subjectId, principal.userId);
        await assignTask(trx, principal.userId, params.id, principal.userId, true);
        await log(trx, req, principal, 'workflow.start_task', 'workflow_task', params.id);
      }),
    }),
    route({
      method: 'post', path: '/workflow/tasks/:id/decision', policy: self, params: idParam, body: taskDecisionBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const task = await mine(trx, principal, params.id);
        if (task.record) {
          if (task.status === 'blocked') throw rule('Earlier steps are not finished');
          if (!['ready', 'in_progress'].includes(task.status)) throw rule('This task is already finished');
          if ((task.kind === 'approval') === (body.decision === 'complete')) throw rule(task.kind === 'approval' ? 'Approve or reject this' : 'Only approvals can be approved or rejected');
          const perform = performers[task.record as Binding];
          if (!perform) throw rule('Do this on its own screen; the task then finishes by itself');
          await perform(trx, req, principal, task, body.decision !== 'reject', body.note);
        } else {
          await decideManual(trx, principal.userId, params.id, body.decision, body.note ?? null);
        }
        await log(trx, req, principal, `workflow.${body.decision}`, 'workflow_task', params.id, { step: task.stepKey, ...(body.note && { note: body.note }) });
      }),
    }),
    // Deadlines are Super Admin's, so a team cannot make its own overdue work disappear.
    route({
      method: 'patch', path: '/workflow/tasks/:id', policy: configure, params: idParam, body: taskPatch,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        await rescheduleTask(trx, principal.userId, params.id, body);
        await log(trx, req, principal, 'workflow.reschedule', 'workflow_task', params.id, body);
      }),
    }),

    route({
      method: 'get', path: '/workflow/instances', policy: self, query: z.object({ status: z.enum(['running', 'finished']).default('running') }),
      handler: ({ query, principal }) => rows(db, sql`SELECT ${instanceColumns} FROM ${instanceFrom}
        WHERE ${query.status === 'running' ? sql`i.status = 'running'` : sql`i.status <> 'running'`}
          AND (i.started_by = ${principal.userId} OR ${isWorker(principal) ? sql`EXISTS (SELECT 1 FROM workflow_tasks t
            LEFT JOIN operational_areas a ON a.id = t.area_id WHERE t.instance_id = i.id AND ${visibleTeams(principal)})` : sql`false`})
        ORDER BY i.created_at DESC LIMIT 200`),
    }),
    route({
      method: 'get', path: '/workflow/instances/:id', policy: self, params: idParam,
      handler: async ({ params, principal }) => {
        const instance = await found(db, sql`SELECT ${instanceColumns}, i.started_by FROM ${instanceFrom} WHERE i.id = ${params.id}`, 'Workflow');
        const tasks = await rows(db, sql`SELECT ${taskColumns}, ${escalatedTo(principal)} AS "escalatedToMe", t.decision_note AS note, t.decided_at AS "decidedAt",
          x.full_name AS "decidedBy", ARRAY(SELECT b.step_key FROM workflow_task_dependencies w JOIN workflow_tasks b ON b.id = w.depends_on_id WHERE w.task_id = t.id) AS after
          FROM ${taskFrom} LEFT JOIN users x ON x.id = t.decided_by WHERE t.instance_id = ${params.id} ORDER BY t.position, t.step_key`);
        const working = isWorker(principal) && tasks.some((t) => canSee(principal, t));
        const { started_by, ...rest } = instance;
        if (!working && started_by !== principal.userId) return found(db, sql`SELECT 1 WHERE false`, 'Workflow');
        const history = await rows(db, sql`SELECT h.id, h.action, h.to_status AS "to", h.note, h.created_at AS at, t.name AS task, u.full_name AS actor
          FROM workflow_history h LEFT JOIN workflow_tasks t ON t.id = h.task_id LEFT JOIN users u ON u.id = h.actor_id WHERE h.instance_id = ${params.id} ORDER BY h.id`);
        // Someone who only raised a help ticket sees its progress, not which staff member did what.
        const anonymous = !working && instance.subjectType === 'ticket';
        return {
          ...rest,
          tasks: tasks.map((t) => present(principal, t)).map((t) => (anonymous ? { ...t, assignee: null, assigneeId: null, decidedBy: null } : t)),
          history: anonymous ? history.map((h) => ({ ...h, actor: null, note: null })) : history,
        };
      },
    }),
    route({
      method: 'post', path: '/workflow/instances', policy: configure, body: workflowStartBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const id = await startWorkflow(trx, principal.userId, body.templateKey, body.title);
        await log(trx, req, principal, 'workflow.start', 'workflow_instance', id, body);
        res.status(201);
        return { id };
      }),
    }),
    route({
      method: 'post', path: '/workflow/instances/:id/cancel', policy: configure, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await cancelWorkflow(trx, principal.userId, params.id);
        await log(trx, req, principal, 'workflow.cancel', 'workflow_instance', params.id);
      }),
    }),

    // ---- Definitions
    route({
      method: 'get', path: '/workflow/templates', policy: configure,
      handler: async () => ({
        templates: (await rows(db, sql`SELECT w.id, w.key, w.version, w.name, w.subject, w.created_at AS "createdAt",
          (SELECT json_agg(json_build_object('key', s.key, 'name', s.name, 'kind', s.kind, 'owner', s.owner, 'areaKey', a.key, 'condition', s.condition,
            'priority', s.priority, 'dueMinutes', s.due_minutes, 'dueFrom', s.due_from, 'blocking', s.blocking, 'onReject', s.on_reject,
            'record', s.completes_with, 'locked', s.locked,
            'dependsOn', ARRAY(SELECT depends_on_key FROM workflow_template_dependencies d WHERE d.template_id = w.id AND d.step_key = s.key)) ORDER BY s.position)
            FROM workflow_template_steps s LEFT JOIN operational_areas a ON a.id = s.area_id WHERE s.template_id = w.id) AS steps
          FROM workflow_templates w WHERE w.active ORDER BY w.subject = 'manual', w.name`))
          .map((t) => ({ ...t, conditions: subjectConditions[t.subject as SubjectType] })),
        areas: await rows(db, sql`SELECT a.id, a.key, a.name, coalesce(d.name, u.full_name, 'Super Admin') AS owner,
          coalesce((SELECT json_agg(json_build_object('departmentId', e.department_id, 'afterMinutes', e.after_minutes) ORDER BY e.level)
            FROM operational_area_escalations e WHERE e.area_id = a.id), '[]') AS levels
          FROM operational_areas a LEFT JOIN departments d ON d.id = a.delegated_department_id LEFT JOIN users u ON u.id = a.delegated_user_id ORDER BY a.name`),
        departments: await rows(db, sql`SELECT id, name FROM departments ORDER BY name`),
        conditions: workflowConditions,
      }),
    }),
    route({
      method: 'post', path: '/workflow/templates', policy: configure, body: workflowTemplateBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const id = await saveTemplate(trx, principal.userId, body);
        await log(trx, req, principal, 'workflow.configure', 'workflow_template', id, { key: body.key });
        res.status(201);
        return { id };
      }),
    }),
    route({
      method: 'put', path: '/workflow/areas/:id/escalation', policy: configure, params: idParam, body: escalationBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM operational_areas WHERE id = ${params.id} FOR UPDATE`, 'Area');
        if (body.levels.some((l, i) => i > 0 && l.afterMinutes <= body.levels[i - 1]!.afterMinutes)) throw rule('Each level must come later than the one before');
        if (body.levels.at(-1)!.departmentId) throw rule('The last level must be Super Admin');
        await sql`DELETE FROM operational_area_escalations WHERE area_id = ${params.id}`.execute(trx);
        for (const [i, l] of body.levels.entries()) {
          await sql`INSERT INTO operational_area_escalations (area_id, level, department_id, role_key, after_minutes)
            VALUES (${params.id}, ${i + 1}, ${l.departmentId}, ${l.departmentId ? null : 'super_admin'}, ${l.afterMinutes})`.execute(trx);
        }
        await log(trx, req, principal, 'workflow.escalation', 'operational_area', params.id, body);
      }),
    }),

    // ---- Command Centre: work in progress across every department
    route({
      method: 'get', path: '/command-centre/work', policy: oversee,
      handler: async ({ principal }) => {
        const tasks = await inbox(principal);
        return {
          approvals: tasks.filter((t) => (t as Row).kind === 'approval'),
          overdue: tasks.filter((t) => (t as Row).overdue),
        };
      },
    }),
  ];
}

function visibleTeams(p: Principal) {
  if (p.role === 'super_admin') return sql`true`;
  const departments = [...p.departments.values()].filter((d) => d.permissions.has('workflow.act')).map((d) => d.id);
  const clubs = [...p.clubs].filter(([, c]) => c.permissions.has('workflow.act')).map(([id]) => id);
  return sql`(t.assignee_id = ${p.userId} OR a.delegated_user_id = ${p.userId} OR t.club_id = ANY(${clubs}::uuid[])
    OR (t.club_id IS NULL AND a.delegated_department_id = ANY(${departments}::uuid[])))`;
}

/** Saves a new version. Work already running keeps the version it started with. */
async function saveTemplate(trx: Database, actor: string, body: z.infer<typeof workflowTemplateBody>): Promise<string> {
  const current = await first(trx, sql`SELECT id, subject, version FROM workflow_templates WHERE key = ${body.key} AND active FOR UPDATE`);
  const subject = (current?.subject ?? 'manual') as SubjectType;
  const before = new Map((current ? await rows(trx, sql`SELECT s.*, a.key AS area_key FROM workflow_template_steps s
    LEFT JOIN operational_areas a ON a.id = s.area_id WHERE s.template_id = ${current.id}`) : []).map((s) => [s.key as string, s]));
  const steps = new Map(body.steps.map((s) => [s.key, s]));
  if (steps.size !== body.steps.length) throw rule('Two steps have the same key');

  const areas = new Map((await rows(trx, sql`SELECT id, key FROM operational_areas`)).map((a) => [a.key as string, a.id as string]));
  for (const s of body.steps) {
    const old = before.get(s.key);
    if (old?.locked && (old.kind !== s.kind || old.area_key !== s.areaKey || old.condition !== s.condition || old.blocking !== s.blocking || old.on_reject !== s.onReject)) {
      throw rule(`"${old.name}" is a required step: only its name, order, deadline and priority can change`);
    }
    if (s.areaKey ? !areas.has(s.areaKey) : !old || old.owner === 'area') throw rule(`Choose who does "${s.name}"`);
    if (s.condition && !subjectConditions[subject].includes(s.condition)) throw rule(`That condition does not apply to "${s.name}"`);
    if (s.onReject && (s.kind !== 'approval' || !steps.has(s.onReject))) throw rule(`"${s.name}" cannot return to that step`);
    if (s.dueFrom !== 'ready' && ['manual', 'ticket'].includes(subject)) throw rule('This workflow has no start or end time to count from');
    for (const d of s.dependsOn) if (!steps.has(d)) throw rule(`"${s.name}" waits for a step that does not exist`);
  }
  for (const old of before.values()) if (old.locked && !steps.has(old.key)) throw rule(`"${old.name}" is a required step`);

  // Order the steps so that each follows everything it waits for. Failing to means they wait in a circle.
  const order: string[] = [];
  while (order.length < steps.size) {
    const next = body.steps.find((s) => !order.includes(s.key) && s.dependsOn.every((d) => order.includes(d)));
    if (!next) throw rule('These steps wait for each other in a circle');
    order.push(next.key);
  }
  const earlier = (key: string, target: string): boolean => key === target || steps.get(key)!.dependsOn.some((d) => earlier(d, target));
  for (const s of body.steps) if (s.onReject && (s.onReject === s.key || !earlier(s.key, s.onReject))) throw rule(`"${s.name}" can only return to an earlier step`);
  // Moving a required step ahead of the approvals it followed would let it happen without them.
  for (const s of body.steps) {
    if (!before.get(s.key)?.locked || !current) continue;
    const needed = await rows<{ key: string }>(trx, sql`WITH RECURSIVE up AS (
        SELECT depends_on_key AS key FROM workflow_template_dependencies WHERE template_id = ${current.id} AND step_key = ${s.key}
        UNION SELECT d.depends_on_key FROM workflow_template_dependencies d JOIN up ON d.step_key = up.key AND d.template_id = ${current.id})
      SELECT up.key FROM up JOIN workflow_template_steps t ON t.template_id = ${current.id} AND t.key = up.key WHERE t.locked`);
    const missing = needed.find((n) => !earlier(s.key, n.key));
    if (missing) throw rule(`"${s.name}" must still come after "${before.get(missing.key)!.name}"`);
  }

  if (current) await sql`UPDATE workflow_templates SET active = false WHERE id = ${current.id}`.execute(trx);
  const template = await found(trx, sql`INSERT INTO workflow_templates (key, version, name, subject, active, created_by)
    VALUES (${body.key}, 1 + coalesce((SELECT max(version) FROM workflow_templates WHERE key = ${body.key}), 0), ${body.name}, ${subject}, true, ${actor}) RETURNING id`, 'Workflow');
  for (const [position, key] of order.entries()) {
    const s = steps.get(key)!;
    const old = before.get(key);
    await sql`INSERT INTO workflow_template_steps (template_id, key, name, kind, position, owner, area_id, condition, completes_with, blocking,
        priority, due_minutes, due_from, on_reject, locked)
      VALUES (${template.id}, ${s.key}, ${s.name}, ${s.kind}, ${position}, ${s.areaKey ? 'area' : old!.owner}, ${s.areaKey ? areas.get(s.areaKey)! : null},
        ${s.condition}, ${old?.completes_with ?? null}, ${s.blocking}, ${s.priority}, ${s.dueMinutes}, ${s.dueFrom}, ${s.onReject}, ${old?.locked ?? false})`.execute(trx);
  }
  for (const s of body.steps) {
    for (const d of new Set(s.dependsOn)) await sql`INSERT INTO workflow_template_dependencies VALUES (${template.id}, ${s.key}, ${d})`.execute(trx);
  }
  return template.id;
}
