import type { Me } from '@atmos/contracts';
import { useState } from 'react';
import { Link } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Select, TextArea } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import type { Tone } from '../../design/StatusDot.tsx';
import { when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';

export interface Task {
  id: string; instanceId: string; stepKey: string; name: string; kind: 'approval' | 'action' | 'information'; status: string; priority: string;
  record: string | null; dueAt: string | null; overdue: boolean; escalationLevel: number; escalatedToMe: boolean; assigneeId: string | null; assignee: string | null;
  departmentId: string | null; department: string | null; delegate: string | null; club: string | null; owner: string; area: string | null; subjectType: string; title: string; mine: boolean; canAct: boolean; here: boolean;
}
export interface Instance {
  id: string; title: string; workflow: string; status: string; round: number; startedAt: string; finishedAt: string | null; startedBy: string;
  done: number; total: number; current: { name: string; owner: string; overdue: boolean }[];
}

export const ownerOf = (t: Task) => (t.owner === 'requester' ? 'The person who asked' : t.club ?? t.department ?? t.delegate ?? 'Super Admin');
export const statusText: Record<string, string> = {
  blocked: 'Waiting for earlier steps', ready: 'To do', in_progress: 'In progress', completed: 'Done', rejected: 'Refused', skipped: 'Not needed', cancelled: 'Stopped', running: 'Running',
};
export const tone = (t: Pick<Task, 'status' | 'overdue'>): Tone =>
  (t.overdue || t.status === 'rejected' ? 'bad' : t.status === 'completed' ? 'good' : ['ready', 'in_progress'].includes(t.status) ? 'warn' : 'idle');

const verbs: Record<string, string> = {
  event_publication: 'Publish', proshow_publication: 'Publish', proshow_plan: 'Send for approval', ticket_assigned: 'Take this ticket',
  allocation_issued: 'Handed over', allocation_returned: 'Returned', reservation_closed: 'Close booking', ticket_resolved: 'Resolve',
};
const screens: Record<string, [section: string, label: string]> = {
  entry_window: ['gates', 'Open gates'], proshow_quota: ['proshows', 'Open pro-shows'], resource_requests: ['equipment', 'Open equipment'],
};
/** Where a step is done when a button cannot do it. */
function ownScreen(task: Task, me: Me): [string, string] | null {
  const screen = screens[task.record ?? ''];
  if (!screen) return null;
  const department = me.departments.find((d) => d.id === task.departmentId);
  return [department ? `/dept/${department.key}/${screen[0]}` : `/admin/tools/${screen[0]}`, screen[1]];
}

export function AssignForm({ taskId, done }: { taskId: string; done?: () => void }) {
  const people = useGet<{ id: string; name: string }[]>(`/workflow/tasks/${taskId}/people`);
  const change = useChange();
  if (!people.data) return <Problem message={people.error?.message} />;
  return (
    <Form submit="Save person" onSubmit={async (v) => { await change.run('POST', `/workflow/tasks/${taskId}/assign`, { userId: v.userId }); done?.(); }}>
      <Select label="Person responsible" name="userId" options={people.data.map((p) => [p.id, p.name] as const)} />
    </Form>
  );
}

/** Everything this person may do to an open task. The server applies the same checks as the department's own screen. */
export function TaskActions({ task }: { task: Task }) {
  const { me } = useAuth();
  const change = useChange();
  const [asking, setAsking] = useState<'note' | 'reject' | 'assign' | 'deadline' | null>(null);
  if (!me || !['ready', 'in_progress'].includes(task.status)) return null;
  if (!task.canAct) return task.escalatedToMe ? <span className="text-muted">Escalated to you. {ownerOf(task)} still decides.</span> : null;

  const path = `/workflow/tasks/${task.id}`;
  const decide = (decision: string, note?: string) => change.run('POST', `${path}/decision`, { decision, note }).then(() => setAsking(null));
  const now = (decision: string) => void decide(decision).catch(() => {});
  const screen = ownScreen(task, me);
  const approval = task.kind === 'approval';
  const wantsNote = !approval && (!task.record || task.record === 'ticket_resolved');
  const verb = verbs[task.record ?? ''] ?? 'Mark done';
  const ticket = task.record?.startsWith('ticket_');
  const toggle = (what: typeof asking) => () => setAsking(asking === what ? null : what);
  return (
    <div className="space-y-3">
      <Problem message={asking ? undefined : change.error} />
      <span className="flex flex-wrap gap-2">
        {!task.here && screen && <Link to={screen[0]} className="inline-flex min-h-9 items-center rounded bg-ember px-4 text-sm font-semibold text-ground">{screen[1]}</Link>}
        {task.here && approval && <Button tone="main" disabled={change.busy} onClick={() => now('approve')}>Approve</Button>}
        {task.here && approval && <Button aria-expanded={asking === 'reject'} onClick={toggle('reject')}>Refuse</Button>}
        {task.here && !approval && (wantsNote
          ? <Button tone="main" aria-expanded={asking === 'note'} onClick={toggle('note')}>{verb}</Button>
          : <Button tone="main" disabled={change.busy} onClick={() => now('complete')}>{verb}</Button>)}
        {task.status === 'ready' && !ticket && <Button disabled={change.busy} onClick={() => void change.act('POST', `${path}/start`)}>Start</Button>}
        <Button aria-expanded={asking === 'assign'} onClick={toggle('assign')}>{task.assigneeId ? 'Reassign' : 'Assign'}</Button>
        {me.permissions.includes('workflow.configure') && <Button aria-expanded={asking === 'deadline'} onClick={toggle('deadline')}>Deadline</Button>}
      </span>
      {asking === 'reject' && <Form submit="Confirm refusal" onSubmit={(v) => decide('reject', v.note)}><TextArea label="Reason" name="note" autoFocus /></Form>}
      {asking === 'note' && (
        <Form submit="Save and finish" onSubmit={(v) => decide('complete', v.note)}>
          <TextArea label={ticket ? 'How was it resolved?' : 'Note (optional)'} name="note" autoFocus />
        </Form>
      )}
      {asking === 'assign' && <AssignForm taskId={task.id} done={() => setAsking(null)} />}
      {asking === 'deadline' && (
        <Form submit="Save" onSubmit={async (v) => {
          await change.run('PATCH', path, { priority: v.priority, dueAt: v.dueAt && new Date(v.dueAt).toISOString() });
          setAsking(null);
        }}>
          <Select label="Priority" name="priority" defaultValue={task.priority} options={['low', 'normal', 'high', 'urgent'].map((p) => [p, words(p)] as const)} />
          <Field label="New deadline (optional)" name="dueAt" type="datetime-local" />
        </Form>
      )}
    </div>
  );
}

export function Due({ task }: { task: Task }) {
  return (
    <>
      <span className={task.overdue ? 'text-bad' : ''}>{task.dueAt ? when(task.dueAt) : 'No deadline'}{task.overdue && ' (overdue)'}</span>
      {['high', 'urgent'].includes(task.priority) && <span className="block text-warn">{task.priority === 'urgent' ? 'Urgent' : 'High priority'}</span>}
      {task.escalationLevel > 0 && <span className="block text-bad">Escalated</span>}
    </>
  );
}

type TaskQuery = Parameters<typeof Table<Task>>[0]['query'];
export function TaskTable({ query, empty }: { query: TaskQuery; empty: string }) {
  return (
    <Table query={query} rowKey={(t) => t.id} empty={empty} columns={[
      { head: 'Task', cell: (t) => <span><Link to={`/work/${t.instanceId}`} className="underline underline-offset-4">{t.name}</Link><br /><span className="text-muted">{t.title}</span></span> },
      { head: 'With', cell: (t) => <span>{ownerOf(t)}{t.assignee && <span className="block text-muted">{t.mine ? 'You' : t.assignee}</span>}</span> },
      { head: 'Due', cell: (t) => <span><Due task={t} /></span> },
      { head: 'Status', cell: (t) => statusText[t.status] },
      { head: '', cell: (t) => <TaskActions task={t} /> },
    ]} />
  );
}

/** `names` is off on the Command Centre: who asked is shown on the work itself. */
export function InstanceTable({ status, names = true }: { status: 'running' | 'finished'; names?: boolean }) {
  const query = useGet<Instance[]>(`/workflow/instances?status=${status}`);
  return (
    <Table query={query} rowKey={(i) => i.id} empty={status === 'running' ? 'No workflows are running.' : 'Nothing has finished yet.'} columns={[
      { head: 'Work', cell: (i) => <span><Link to={`/work/${i.id}`} className="underline underline-offset-4">{i.title}</Link><br /><span className="text-muted">{i.workflow}{i.round > 1 && `, round ${i.round}`}</span></span> },
      { head: 'Started', cell: (i) => <span>{when(i.startedAt)}{names && <span className="block text-muted">{i.startedBy}</span>}</span> },
      { head: 'Steps', cell: (i) => `${i.done} of ${i.total}` },
      status === 'running'
        ? { head: 'Waiting on', cell: (i) => <span>{i.current.map((c) => <span key={c.name} className={`block ${c.overdue ? 'text-bad' : ''}`}>{c.owner}: {c.name}</span>)}</span> }
        : { head: 'Result', cell: (i) => statusText[i.status] },
    ]} />
  );
}

/** A link from any record to its workflow. Older records may not have one. */
export const Track = ({ id }: { id: string | null | undefined }) =>
  (id ? <Link to={`/work/${id}`} className="inline-flex min-h-9 items-center underline underline-offset-4">Track progress</Link> : null);
