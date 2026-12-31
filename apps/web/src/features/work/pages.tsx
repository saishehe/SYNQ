import { useState } from 'react';
import { useParams } from 'react-router';
import { Button } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { StatusDot } from '../../design/StatusDot.tsx';
import { when } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { Due, type Instance, InstanceTable, ownerOf, statusText, type Task, TaskActions, TaskTable, tone } from './shared.tsx';

export function WorkPage() {
  const tasks = useGet<Task[]>('/workflow/tasks');
  const [mine, setMine] = useState(false);
  const [status, setStatus] = useState<'running' | 'finished'>('running');
  const shown = mine ? tasks.data?.filter((t) => t.mine) : tasks.data;
  return (
    <Page title="Tasks" intro="Everything waiting on the teams you belong to, most urgent first.">
      <Block title="To do">
        <label className="mb-3 flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="size-4" />Only tasks assigned to me</label>
        <TaskTable query={{ ...tasks, data: shown } as typeof tasks} empty="Nothing is waiting on you." />
      </Block>
      <Block title="Workflows">
        <Button className="mb-3" onClick={() => setStatus(status === 'running' ? 'finished' : 'running')}>{status === 'running' ? 'Show finished' : 'Show running'}</Button>
        <InstanceTable status={status} />
      </Block>
    </Page>
  );
}

interface Step extends Task { note: string | null; decidedAt: string | null; decidedBy: string | null; after: string[] }
interface Detail extends Instance {
  subjectType: string; tasks: Step[];
  history: { id: string; action: string; note: string | null; at: string; task: string | null; actor: string | null }[];
}

/** Groups steps that can happen at the same time. */
function stages(steps: Step[]): Step[][] {
  const byKey = new Map(steps.map((s) => [s.stepKey, s]));
  const depth = new Map<string, number>();
  const of = (key: string): number => {
    if (!depth.has(key)) depth.set(key, Math.max(-1, ...(byKey.get(key)?.after ?? []).map(of)) + 1);
    return depth.get(key)!;
  };
  const list: Step[][] = [];
  for (const s of steps) (list[of(s.stepKey)] ??= []).push(s);
  return list;
}

export function InstancePage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const query = useGet<Detail>(`/workflow/instances/${id}`);
  const change = useChange();
  const w = query.data;
  if (query.error) return <Page title="Workflow unavailable">{query.error.message}</Page>;
  if (!w) return <p className="py-12 text-muted">Loading</p>;
  const names = new Map(w.tasks.map((t) => [t.stepKey, t.name]));
  return (
    <Page title={w.title} intro={`${w.workflow}${w.round > 1 ? `, round ${w.round}` : ''}. ${statusText[w.status]}, ${w.done} of ${w.total} steps finished. Started by ${w.startedBy} on ${when(w.startedAt)}.`}>
      <Problem message={change.error} />
      <ol aria-label="Steps">
        {stages(w.tasks).map((stage, i) => (
          <li key={stage[0]!.id} className="grid grid-cols-[2rem_1fr] gap-x-3">
            <span aria-hidden className="flex flex-col items-center">
              <span className="flex size-8 items-center justify-center rounded-full border border-line text-sm tabular-nums">{i + 1}</span>
              <span className="w-px flex-1 bg-line in-[li:last-child]:hidden" />
            </span>
            <ul className="grid gap-x-8 gap-y-5 pb-8 sm:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]">
              {stage.map((t) => (
                <li key={t.id} className={`text-sm ${['skipped', 'cancelled', 'blocked'].includes(t.status) ? 'text-muted' : ''}`}>
                  <h2 className="pt-1 text-base font-semibold">{t.name}</h2>
                  <p className="mt-1 flex items-center gap-2"><StatusDot tone={tone(t)} />{statusText[t.status]}, {ownerOf(t)}{t.assignee && ` (${t.assignee})`}</p>
                  {['ready', 'in_progress'].includes(t.status) && <p className="mt-1">{t.dueAt && 'Due '}<Due task={t} /></p>}
                  {t.status === 'blocked' && <p className="mt-1">After: {t.after.map((k) => names.get(k)).join(', ')}</p>}
                  {t.decidedAt && <p className="mt-1 text-muted">{t.decidedBy && `${t.decidedBy}, `}{when(t.decidedAt)}</p>}
                  {t.note && <p className="mt-1 whitespace-pre-wrap">{t.note}</p>}
                  <div className="mt-3"><TaskActions task={t} /></div>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      {w.status === 'running' && w.subjectType === 'manual' && me?.permissions.includes('workflow.configure') && (
        <Button onClick={() => { if (window.confirm(`Stop ${w.title}?`)) void change.act('POST', `/workflow/instances/${id}/cancel`); }}>Stop this workflow</Button>
      )}
      <Block title="History">
        <ol className="space-y-1 text-sm">
          {w.history.map((h) => (
            <li key={h.id}><span className="text-muted">{when(h.at)}:</span> {h.task ? `${h.task}, ${h.action}` : `Workflow ${h.action}`}
              {h.actor && ` by ${h.actor}`}{h.note && `. ${h.note}`}</li>
          ))}
        </ol>
      </Block>
    </Page>
  );
}
