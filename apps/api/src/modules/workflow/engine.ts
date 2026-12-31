import { sql } from 'kysely';
import type { Database } from '../../db/client.ts';
import { broadcast, first, found, notify, rows, rule, type Row, tx } from '../shared.ts';
import type { DefinitionKey } from './definitions.ts';
import { bindingOf, type Binding, type Facts, loadFacts, type SubjectType } from './subjects.ts';

/**
 * Runs any definition over any record. It knows steps, order, owners and deadlines,
 * and nothing about particular departments or workflows.
 *
 * Callers lock the record they are changing first; the engine then locks the workflow.
 */
interface Task {
  id: string; instance_id: string; step_key: string; name: string; kind: 'approval' | 'action' | 'information';
  status: string; owner: string; area_id: string | null; club_id: string | null; assignee_id: string | null; blocking: boolean;
  condition: string | null; completes_with: Binding | null; priority: string;
  due_minutes: number | null; due_from: string; due_at: Date | null; on_reject: string | null;
}
interface Instance { id: string; title: string; subject_type: SubjectType; subject_id: string | null; started_by: string; status: string }

const OPEN = ['ready', 'in_progress'];
const FINISHED = ['completed', 'skipped'];

const record = (trx: Database, instanceId: string, taskId: string | null, actor: string | null, action: string,
  change: { from?: string; to?: string; note?: string | null } = {}) =>
  sql`INSERT INTO workflow_history (instance_id, task_id, actor_id, action, from_status, to_status, note)
    VALUES (${instanceId}, ${taskId}, ${actor}, ${action}, ${change.from ?? null}, ${change.to ?? null}, ${change.note ?? null})`.execute(trx);

/** Refreshes every screen that shows this workflow. */
async function announce(trx: Database, instance: Instance) {
  const teams = await rows<{ key: string | null; user: string | null; club_id: string | null }>(trx, sql`SELECT DISTINCT d.key, a.delegated_user_id AS "user", t.club_id
    FROM workflow_tasks t LEFT JOIN operational_areas a ON a.id = t.area_id LEFT JOIN departments d ON d.id = a.delegated_department_id
    WHERE t.instance_id = ${instance.id}`);
  await broadcast(trx, 'workflow', ['admin', `user:${instance.started_by}`,
    ...teams.flatMap((t) => [t.key && `dept:${t.key}`, t.user && `user:${t.user}`, t.club_id && `club:${t.club_id}`]).filter((r): r is string => !!r)]);
}

const admins = async (trx: Database) =>
  (await rows<{ id: string }>(trx, sql`SELECT id FROM users WHERE role_key = 'super_admin' AND status = 'active'`)).map((u) => u.id);

/** The people who can do a task: its club, or its area's delegate, or its department; otherwise Super Admin. */
export async function teamOf(trx: Database, task: Pick<Task, 'area_id' | 'club_id' | 'completes_with'>): Promise<string[]> {
  const needed = bindingOf(task.completes_with)?.permission ?? 'workflow.act';
  const people = await rows<{ id: string }>(trx, task.club_id
    ? sql`SELECT u.id FROM club_memberships m JOIN club_membership_permissions p ON p.membership_id = m.id JOIN users u ON u.id = m.user_id
        WHERE m.club_id = ${task.club_id} AND m.revoked_at IS NULL AND p.permission_key = ${needed} AND u.status = 'active'`
    : sql`SELECT u.id FROM operational_areas a JOIN department_memberships m ON m.department_id = a.delegated_department_id
          JOIN membership_permissions p ON p.membership_id = m.id JOIN users u ON u.id = m.user_id
          WHERE a.id = ${task.area_id} AND m.revoked_at IS NULL AND p.permission_key = ${needed} AND u.status = 'active'
        UNION SELECT u.id FROM operational_areas a JOIN users u ON u.id = a.delegated_user_id WHERE a.id = ${task.area_id} AND u.status = 'active'`);
  return people.length ? people.map((p) => p.id) : admins(trx);
}

const urgency: Record<string, number> = { urgent: 0.25, high: 0.5, normal: 1, low: 2 };
function deadline(task: Task, facts: Facts): Date | null {
  if (!task.due_minutes) return null;
  const minutes = task.due_minutes * 60_000;
  const now = Date.now();
  if (task.due_from === 'end' && facts.end) return new Date(Math.max(+facts.end + minutes, now + 30 * 60_000));
  // Work that starts late still gets half an hour before it counts as overdue.
  if (task.due_from === 'start' && facts.start) return new Date(Math.max(+facts.start - minutes, now + 30 * 60_000));
  return new Date(now + minutes * (urgency[task.priority] ?? 1));
}

const closeAlert = (trx: Database, taskId: string) =>
  sql`UPDATE alerts SET resolved_at = now() WHERE dedupe_key = ${`task:${taskId}`} AND resolved_at IS NULL`.execute(trx);

/** The only place a task's status changes, so nothing is missing from its history. */
async function move(trx: Database, instance: Instance, task: Task, to: string,
  by: { actor: string | null; action: string; note?: string | null }, facts?: Facts) {
  const decided = to === 'completed' || to === 'rejected';
  const due = to === 'ready' && facts ? deadline(task, facts) : null;
  await sql`UPDATE workflow_tasks SET status = ${to},
    ready_at = CASE WHEN ${to} = 'ready' THEN now() WHEN ${to} = 'blocked' THEN NULL ELSE ready_at END,
    due_at = CASE WHEN ${to} = 'ready' THEN ${due}::timestamptz WHEN ${to} = 'blocked' THEN NULL ELSE due_at END,
    escalation_level = CASE WHEN ${to} IN ('ready','blocked') THEN 0 ELSE escalation_level END,
    decided_by = ${decided ? by.actor : null}, decided_at = ${decided ? sql`now()` : null}, decision_note = ${decided ? by.note ?? null : null}
    WHERE id = ${task.id}`.execute(trx);
  await record(trx, instance.id, task.id, by.actor, by.action, { from: task.status, to, note: by.note ?? null });
  if (OPEN.includes(task.status) && !OPEN.includes(to)) await closeAlert(trx, task.id);
}

const loadTasks = (trx: Database, instanceId: string) =>
  rows<Task>(trx, sql`SELECT * FROM workflow_tasks WHERE instance_id = ${instanceId} ORDER BY position, step_key`);

async function finish(trx: Database, instance: Instance, status: 'completed' | 'rejected' | 'cancelled', actor: string | null, note?: string | null) {
  for (const task of await loadTasks(trx, instance.id)) {
    if (task.status === 'blocked' || OPEN.includes(task.status)) await move(trx, instance, task, 'cancelled', { actor, action: 'cancelled' });
  }
  await sql`UPDATE workflow_instances SET status = ${status}, finished_at = now() WHERE id = ${instance.id}`.execute(trx);
  await record(trx, instance.id, null, actor, status, { note: note ?? null });
}

async function onReady(trx: Database, instance: Instance, task: Task) {
  const information = task.kind === 'information';
  const people = task.owner === 'requester' ? [instance.started_by] : task.assignee_id ? [task.assignee_id] : await teamOf(trx, task);
  await notify(trx, people, {
    kind: 'workflow', title: information ? task.name : `To do: ${task.name}`, body: instance.title,
    link: task.owner === 'requester' && instance.subject_type === 'ticket' ? `/help/${instance.subject_id}` : `/work/${instance.id}`,
  });
}

/** Puts a step and everything after it back in the queue. */
async function reopenFrom(trx: Database, instance: Instance, stepKey: string, actor: string | null, note: string | null) {
  const affected = await rows<Task>(trx, sql`WITH RECURSIVE later AS (
      SELECT id FROM workflow_tasks WHERE instance_id = ${instance.id} AND step_key = ${stepKey}
      UNION SELECT d.task_id FROM workflow_task_dependencies d JOIN later ON d.depends_on_id = later.id)
    SELECT t.* FROM workflow_tasks t JOIN later USING (id) WHERE t.status NOT IN ('blocked','skipped') ORDER BY t.position`);
  for (const task of affected) await move(trx, instance, task, 'blocked', { actor, action: 'reopened', note });
}

/** Makes one change the rules call for. Returns false when there is nothing left to do. */
async function step(trx: Database, instance: Instance, facts: Facts, actor: string): Promise<'again' | 'done' | 'ended'> {
  const tasks = await loadTasks(trx, instance.id);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const waits = await rows<{ task_id: string; depends_on_id: string }>(trx,
    sql`SELECT task_id, depends_on_id FROM workflow_task_dependencies WHERE instance_id = ${instance.id}`);

  for (const task of tasks) {
    const applies = !task.condition || !!facts.conditions[task.condition as keyof Facts['conditions']];
    const clear = waits.every((w) => {
      const before = byId.get(w.depends_on_id)!;
      return w.task_id !== task.id || !before.blocking || FINISHED.includes(before.status);
    });
    const open = OPEN.includes(task.status);

    if (!applies && (open || task.status === 'blocked')) {
      await move(trx, instance, task, 'skipped', { actor: null, action: 'skipped' });
      return 'again';
    }
    if (applies && task.status === 'skipped') {
      await move(trx, instance, task, 'blocked', { actor: null, action: 'reopened' });
      return 'again';
    }
    if (open && !clear) {
      await move(trx, instance, task, 'blocked', { actor: null, action: 'waiting again' });
      return 'again';
    }
    if (task.status === 'blocked' && clear) {
      if (task.owner === 'subject') {
        await sql`UPDATE workflow_tasks SET assignee_id = ${facts.assigneeId ?? null} WHERE id = ${task.id}`.execute(trx);
        task.assignee_id = facts.assigneeId ?? null;
      }
      await move(trx, instance, task, 'ready', { actor: null, action: 'ready' }, facts);
      const already = bindingOf(task.completes_with);
      if (!already || (await already.verdict(facts, trx)).state === 'pending') await onReady(trx, instance, task);
      return 'again';
    }
    if (open && task.kind === 'information') {
      await move(trx, instance, task, 'completed', { actor: null, action: 'informed' });
      return 'again';
    }
    const binding = bindingOf(task.completes_with);
    if (!binding || !(open || (task.status === 'completed' && binding.recheck))) continue;
    const verdict = await binding.verdict(facts, trx);
    if (task.status === 'completed') {
      if (verdict.state === 'done') continue;
      await move(trx, instance, task, 'blocked', { actor, action: 'reopened', note: 'The record changed' });
      return 'again';
    }
    if (verdict.state === 'done') {
      await move(trx, instance, task, 'completed', { actor: verdict.by ?? actor, action: task.kind === 'approval' ? 'approved' : 'completed', note: verdict.note ?? null });
      return 'again';
    }
    if (verdict.state === 'rejected') return refuse(trx, instance, task, verdict.by ?? actor, verdict.note ?? null);
  }
  if (tasks.every((t) => FINISHED.includes(t.status))) {
    await finish(trx, instance, 'completed', null);
    return 'ended';
  }
  return 'done';
}

async function refuse(trx: Database, instance: Instance, task: Task, actor: string, note: string | null): Promise<'again' | 'ended'> {
  await move(trx, instance, task, 'rejected', { actor, action: 'rejected', note });
  if (task.on_reject) {
    await reopenFrom(trx, instance, task.on_reject, actor, `${task.name}: refused`);
    return 'again';
  }
  await finish(trx, instance, 'rejected', actor, note);
  return 'ended';
}

async function advance(trx: Database, instance: Instance, actor: string) {
  const facts = await loadFacts(trx, instance.subject_type, instance.subject_id);
  let outcome: 'again' | 'done' | 'ended' = 'again';
  for (let i = 0; outcome === 'again'; i++) {
    if (i > 500) throw new Error(`Workflow ${instance.id} does not settle`);
    // A refusal recorded on the record is noticed before its cancellation is.
    outcome = await step(trx, instance, facts, actor);
    if (outcome === 'done' && facts.cancelled) {
      await finish(trx, instance, 'cancelled', actor);
      outcome = 'ended';
    }
  }
  await announce(trx, instance);
}

const lockRunning = (trx: Database, type: SubjectType, id: string) => first<Instance>(trx, sql`SELECT * FROM workflow_instances
  WHERE subject_type = ${type} AND subject_id = ${id} AND status = 'running' FOR UPDATE`);

/** Starts the active version of a definition. Work already running on the record is replaced by a new round. */
export async function startWorkflow(trx: Database, actor: string, key: DefinitionKey | (string & {}), title: string,
  subject: { type: Exclude<SubjectType, 'manual'>; id: string } | null = null): Promise<string> {
  const template = await found(trx, sql`SELECT id, subject FROM workflow_templates WHERE key = ${key} AND active`, 'Workflow');
  if (template.subject !== (subject?.type ?? 'manual')) throw rule('That workflow starts by itself from its own record');
  if (subject) {
    const old = await lockRunning(trx, subject.type, subject.id);
    if (old) await finish(trx, old, 'cancelled', actor, 'Replaced by a new round');
  }
  const facts = await loadFacts(trx, template.subject, subject?.id ?? null);
  const instance = await found<Instance>(trx, sql`INSERT INTO workflow_instances (template_id, title, subject_type, subject_id, started_by, round)
    VALUES (${template.id}, ${title}, ${template.subject}, ${subject?.id ?? null}, ${actor},
      1 + (SELECT count(*) FROM workflow_instances WHERE subject_type = ${template.subject} AND subject_id = ${subject?.id ?? null})) RETURNING *`, 'Workflow');
  // Copied, so later edits to the definition never change work in progress.
  await sql`INSERT INTO workflow_tasks (instance_id, step_key, name, kind, position, owner, area_id, club_id, blocking, priority,
      condition, completes_with, due_minutes, due_from, on_reject)
    SELECT ${instance.id}, key, name, kind, position, owner,
      CASE WHEN owner = 'subject' THEN ${facts.areaId ?? null}::uuid ELSE area_id END,
      CASE WHEN owner = 'subject' THEN ${facts.clubId ?? null}::uuid END, blocking, ${facts.priority ? sql`${facts.priority}` : sql`priority`},
      condition, completes_with, due_minutes, due_from, on_reject
    FROM workflow_template_steps WHERE template_id = ${template.id}`.execute(trx);
  await sql`INSERT INTO workflow_task_dependencies (instance_id, task_id, depends_on_id)
    SELECT ${instance.id}, t.id, b.id FROM workflow_template_dependencies d
    JOIN workflow_tasks t ON t.instance_id = ${instance.id} AND t.step_key = d.step_key
    JOIN workflow_tasks b ON b.instance_id = ${instance.id} AND b.step_key = d.depends_on_key WHERE d.template_id = ${template.id}`.execute(trx);
  await record(trx, instance.id, null, actor, 'started');
  await advance(trx, instance, actor);
  return instance.id;
}

/** Call after changing a record: finishes, refuses, reopens or skips steps to match it. False if no workflow is running. */
export async function syncWorkflow(trx: Database, actor: string, type: Exclude<SubjectType, 'manual'>, id: string): Promise<boolean> {
  const instance = await lockRunning(trx, type, id);
  if (instance) await advance(trx, instance, actor);
  return !!instance;
}

/** Stops an action whose turn has not come, naming what it waits for. */
export async function requireTurn(trx: Database, type: Exclude<SubjectType, 'manual'>, id: string, binding: Binding) {
  const waiting = await rows<{ name: string }>(trx, sql`SELECT DISTINCT b.name FROM workflow_instances i
    JOIN workflow_tasks t ON t.instance_id = i.id AND t.completes_with = ${binding} AND t.status = 'blocked'
    JOIN workflow_tasks b ON b.instance_id = i.id AND b.id <> t.id AND b.blocking AND b.position < t.position AND b.status NOT IN ('completed','skipped')
    WHERE i.subject_type = ${type} AND i.subject_id = ${id} AND i.status = 'running'`);
  if (waiting.length) throw rule(`Not ready. Still waiting for: ${waiting.map((w) => w.name).join(', ')}`);
}

/** Decides a step that has no record of its own. */
export async function decideManual(trx: Database, actor: string, taskId: string, decision: 'approve' | 'reject' | 'complete', note: string | null) {
  const instance = await found<Instance>(trx, sql`SELECT i.* FROM workflow_instances i JOIN workflow_tasks t ON t.instance_id = i.id
    WHERE t.id = ${taskId} FOR UPDATE OF i`, 'Task');
  const task = await found<Task>(trx, sql`SELECT * FROM workflow_tasks WHERE id = ${taskId}`, 'Task');
  if (task.status === 'blocked') throw rule('Earlier steps are not finished');
  if (!OPEN.includes(task.status)) throw rule('This task is already finished');
  if ((task.kind === 'approval') === (decision === 'complete')) throw rule(task.kind === 'approval' ? 'Approve or reject this' : 'Only approvals can be approved or rejected');
  if (decision === 'reject') {
    if (!note) throw rule('Say why, so it can be put right');
    const outcome = await refuse(trx, instance, task, actor, note);
    await notify(trx, [instance.started_by], { kind: 'workflow', title: `Refused: ${task.name}`, body: note, link: `/work/${instance.id}` });
    if (outcome === 'ended') return announce(trx, instance);
  } else {
    await move(trx, instance, task, 'completed', { actor, action: decision === 'approve' ? 'approved' : 'completed', note });
  }
  await advance(trx, instance, actor);
}

export async function cancelWorkflow(trx: Database, actor: string, id: string) {
  const instance = await found<Instance>(trx, sql`SELECT * FROM workflow_instances WHERE id = ${id} FOR UPDATE`, 'Workflow');
  if (instance.status !== 'running') throw rule('This workflow has already finished');
  if (instance.subject_type !== 'manual') throw rule('Cancel the event, request or ticket itself; its workflow follows');
  await finish(trx, instance, 'cancelled', actor);
  await announce(trx, instance);
}

/** Records who is responsible. Everyone able to act still may, so work never stalls on one person. */
export async function assignTask(trx: Database, actor: string, taskId: string, userId: string, start = false) {
  const instance = await found<Instance>(trx, sql`SELECT i.* FROM workflow_instances i JOIN workflow_tasks t ON t.instance_id = i.id
    WHERE t.id = ${taskId} FOR UPDATE OF i`, 'Task');
  const task = await found<Task>(trx, sql`SELECT * FROM workflow_tasks WHERE id = ${taskId}`, 'Task');
  if (!OPEN.includes(task.status)) throw rule('Only an open task can be assigned');
  const person = await found(trx, sql`SELECT full_name FROM users WHERE id = ${userId}`, 'Person');
  if (task.assignee_id !== userId) {
    await sql`UPDATE workflow_tasks SET assignee_id = ${userId} WHERE id = ${taskId}`.execute(trx);
    await record(trx, instance.id, taskId, actor, task.assignee_id ? 'reassigned' : 'assigned', { note: person.full_name });
    if (userId !== actor) await notify(trx, [userId], { kind: 'workflow', title: `Assigned to you: ${task.name}`, body: instance.title, link: `/work/${instance.id}` });
    if (task.assignee_id && task.assignee_id !== actor) {
      await notify(trx, [task.assignee_id], { kind: 'workflow', title: `No longer yours: ${task.name}`, body: instance.title, link: `/work/${instance.id}` });
    }
  }
  if (start && task.status === 'ready') await move(trx, instance, task, 'in_progress', { actor, action: 'started' });
  await announce(trx, instance);
}

export async function rescheduleTask(trx: Database, actor: string, taskId: string, change: { priority?: string | undefined; dueAt?: string | undefined }) {
  const instance = await found<Instance>(trx, sql`SELECT i.* FROM workflow_instances i JOIN workflow_tasks t ON t.instance_id = i.id
    WHERE t.id = ${taskId} FOR UPDATE OF i`, 'Task');
  const task = await found<Task>(trx, sql`SELECT * FROM workflow_tasks WHERE id = ${taskId}`, 'Task');
  if (!OPEN.includes(task.status) && !(task.status === 'blocked' && !change.dueAt)) throw rule('A deadline can be set once the task is open');
  await sql`UPDATE workflow_tasks SET priority = coalesce(${change.priority ?? null}, priority), due_at = coalesce(${change.dueAt ?? null}::timestamptz, due_at),
    escalation_level = CASE WHEN ${change.dueAt ?? null}::timestamptz > now() THEN 0 ELSE escalation_level END WHERE id = ${taskId}`.execute(trx);
  if (change.dueAt && Date.parse(change.dueAt) > Date.now()) await closeAlert(trx, taskId);
  await record(trx, instance.id, taskId, actor, 'rescheduled', {
    note: [change.priority && `Priority ${change.priority}`, change.dueAt && `Due ${change.dueAt}`].filter(Boolean).join('. '),
  });
  await announce(trx, instance);
}

/**
 * Overdue work: first its own team is told and an alert opens, then each level of the area's escalation path in turn.
 * It never approves, completes or skips anything.
 */
export async function escalateOverdue(db: Database) {
  await tx(db, async (trx) => {
    const late = await rows<Task & { title: string; escalation_level: number }>(trx, sql`SELECT t.*, i.title FROM workflow_tasks t
      JOIN workflow_instances i ON i.id = t.instance_id AND i.status = 'running'
      WHERE t.status IN ('ready','in_progress') AND t.due_at < now() ORDER BY t.due_at LIMIT 200 FOR UPDATE OF i, t SKIP LOCKED`);
    const touched = new Set<string>();
    for (const task of late) {
      const link = `/work/${task.instance_id}`;
      const opened = await first(trx, sql`INSERT INTO alerts (kind, severity, area_id, dedupe_key, message, entity_type, entity_id)
        VALUES ('overdue_task', 'warning', ${task.area_id}, ${`task:${task.id}`}, ${`Overdue: ${task.name} (${task.title})`}, 'workflow_instance', ${task.instance_id})
        ON CONFLICT (dedupe_key) WHERE resolved_at IS NULL DO NOTHING RETURNING id`);
      if (opened) {
        await record(trx, task.instance_id, task.id, null, 'overdue');
        const people = task.assignee_id ? [task.assignee_id] : await teamOf(trx, task);
        await notify(trx, people, { kind: 'workflow', title: `Overdue: ${task.name}`, body: task.title, link });
        touched.add(task.instance_id);
      }
      const next = await first<Row>(trx, sql`SELECT e.level, e.department_id, e.role_key, coalesce(d.name, r.name) AS name
        FROM operational_area_escalations e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN roles r ON r.key = e.role_key
        WHERE e.area_id = ${task.area_id} AND e.level > ${task.escalation_level}
          AND ${task.due_at}::timestamptz + make_interval(mins => e.after_minutes) <= now() ORDER BY e.level LIMIT 1`);
      if (!next) continue;
      await sql`UPDATE workflow_tasks SET escalation_level = ${next.level} WHERE id = ${task.id}`.execute(trx);
      await sql`UPDATE alerts SET severity = 'critical' WHERE dedupe_key = ${`task:${task.id}`} AND resolved_at IS NULL`.execute(trx);
      await record(trx, task.instance_id, task.id, null, 'escalated', { note: `To ${next.name}` });
      const people = next.department_id ? (await rows<{ user_id: string }>(trx, sql`SELECT DISTINCT m.user_id FROM department_memberships m
        JOIN membership_permissions p ON p.membership_id = m.id AND p.permission_key = 'workflow.act'
        WHERE m.department_id = ${next.department_id} AND m.revoked_at IS NULL`)).map((m) => m.user_id) : [];
      await notify(trx, people.length ? people : await admins(trx), { kind: 'workflow', title: `Escalated: ${task.name}`, body: task.title, link });
      touched.add(task.instance_id);
    }
    for (const id of touched) await announce(trx, await found<Instance>(trx, sql`SELECT * FROM workflow_instances WHERE id = ${id}`, 'Workflow'));
  });
}
