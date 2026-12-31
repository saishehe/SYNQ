import type { WorkflowCondition, WorkflowStep } from '@atmos/contracts';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Check, control, Field, Form, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';

type Step = WorkflowStep & { owner?: string; record?: string | null; locked?: boolean };
interface Template { id: string; key: string; version: number; name: string; subject: string; conditions: WorkflowCondition[]; steps: Step[] }
interface Level { departmentId: string | null; afterMinutes: number }
interface Area { id: string; key: string; name: string; owner: string; levels: Level[] }
interface Settings { templates: Template[]; areas: Area[]; departments: { id: string; name: string }[]; conditions: Record<WorkflowCondition, string> }

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 36);
const blank = (key: string, areaKey: string): Step => ({
  key, name: '', kind: 'action', areaKey, condition: null, priority: 'normal', dueMinutes: 1440, dueFrom: 'ready', blocking: true, onReject: null, dependsOn: [],
});

export function WorkflowSettingsPage() {
  const query = useGet<Settings>('/workflow/templates');
  const [key, setKey] = useState('');
  const [fresh, setFresh] = useState<Template | null>(null);
  const data = query.data;
  if (query.error) return <Page title="Workflows"><Problem message={query.error.message} /></Page>;
  if (!data) return <p className="py-12 text-muted">Loading</p>;
  const chosen = fresh ?? data.templates.find((t) => t.key === key) ?? data.templates[0]!;
  const manual = data.templates.filter((t) => t.subject === 'manual');
  return (
    <Page title="Workflows" intro="Saving makes a new version. Work already running keeps the steps it started with.">
      <Block title="Steps">
        <div className="mb-5 flex flex-wrap items-end gap-3">
          <label className="text-sm text-muted">Workflow
            <select className={`${control} mt-1 text-ink`} value={fresh ? '' : chosen.key} onChange={(e) => { setFresh(null); setKey(e.target.value); }}>
              {fresh && <option value="">New workflow</option>}
              {data.templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </select>
          </label>
          <Button className="min-h-11" onClick={() => setFresh({ id: 'new', key: '', version: 0, name: '', subject: 'manual', conditions: [], steps: [blank('step_1', data.areas[0]!.key)] })}>New workflow</Button>
        </div>
        <Editor key={`${chosen.id}`} template={chosen} data={data} saved={(k) => { setFresh(null); setKey(k); }} />
      </Block>
      <StartForm templates={manual} />
      <Escalation data={data} />
    </Page>
  );
}

function Editor({ template, data, saved }: { template: Template; data: Settings; saved: (key: string) => void }) {
  const [name, setName] = useState(template.name);
  const [steps, setSteps] = useState(template.steps);
  const change = useChange();
  const isNew = template.version === 0;
  const patch = (key: string, value: Partial<Step>) => setSteps(steps.map((s) => (s.key === key ? { ...s, ...value } : s)));
  const remove = (key: string) => setSteps(steps.filter((s) => s.key !== key)
    .map((s) => ({ ...s, dependsOn: s.dependsOn.filter((d) => d !== key), onReject: s.onReject === key ? null : s.onReject })));
  const add = () => {
    let n = steps.length + 1;
    while (steps.some((s) => s.key === `step_${n}`)) n++;
    setSteps([...steps, blank(`step_${n}`, data.areas[0]!.key)]);
  };
  async function save() {
    const key = isNew ? slug(name) : template.key;
    if (isNew && data.templates.some((t) => t.key === key)) throw new Error('A workflow with that name already exists');
    await change.run('POST', '/workflow/templates', { key, name, steps: steps.map(({ owner: _, record: __, locked: ___, ...s }) => s) });
    saved(key);
  }
  return (
    <Form submit={isNew ? 'Create workflow' : 'Save as new version'} onSubmit={save}>
      <Field label="Workflow name" name="name" value={name} onChange={(e) => setName(e.target.value)} />
      {!isNew && <p className="text-sm text-muted">Version {template.version}. Steps marked required belong to the approval rules, so they cannot be removed or given to someone else.</p>}
      <ol className="border-t border-line">
        {steps.map((s, i) => (
          <li key={s.key} className="border-b border-line">
            <details open={isNew}>
              <summary className="cursor-pointer py-3">{i + 1}. {s.name || 'New step'} <span className="text-sm text-muted">
                {s.areaKey ? data.areas.find((a) => a.key === s.areaKey)?.owner : 'Whoever handles it'}{s.locked && ', required'}</span></summary>
              <div className="space-y-3 pb-5">
                <Field label="Step name" name={`name-${s.key}`} value={s.name} onChange={(e) => patch(s.key, { name: e.target.value })} />
                <Select label="Type" name={`kind-${s.key}`} value={s.kind} disabled={!!s.locked} onChange={(e) => patch(s.key, { kind: e.target.value as Step['kind'], onReject: null })}
                  options={[['action', 'Something to do'], ['approval', 'Approval'], ['information', 'Notice only']]} />
                {s.areaKey && <Select label="Done by" name={`area-${s.key}`} value={s.areaKey} disabled={!!s.locked} onChange={(e) => patch(s.key, { areaKey: e.target.value })}
                  options={data.areas.map((a) => [a.key, `${a.name} (${a.owner})`] as const)} />}
                {template.conditions.length > 0 && <Select label="Needed" name={`when-${s.key}`} value={s.condition ?? ''} disabled={!!s.locked}
                  onChange={(e) => patch(s.key, { condition: (e.target.value || null) as WorkflowCondition | null })}
                  options={[['', 'Always'], ...template.conditions.map((c) => [c, `Only if: ${data.conditions[c]}`] as const)]} />}
                {steps.length > 1 && (
                  <fieldset>
                    <legend className="mb-1 text-sm text-muted">Starts after</legend>
                    {steps.filter((o) => o.key !== s.key).map((o) => (
                      <Check key={o.key} name={`after-${s.key}`} label={o.name || 'New step'} checked={s.dependsOn.includes(o.key)}
                        onChange={(e) => patch(s.key, { dependsOn: e.target.checked ? [...s.dependsOn, o.key] : s.dependsOn.filter((d) => d !== o.key) })} />
                    ))}
                  </fieldset>
                )}
                <Field label="Hours allowed (empty for no deadline)" name={`due-${s.key}`} type="number" min={0.5} step={0.5} value={s.dueMinutes === null ? '' : s.dueMinutes / 60}
                  onChange={(e) => patch(s.key, { dueMinutes: e.target.value ? Math.round(Number(e.target.value) * 60) : null })} />
                {!['manual', 'ticket'].includes(template.subject) && <Select label="Counted" name={`from-${s.key}`} value={s.dueFrom} onChange={(e) => patch(s.key, { dueFrom: e.target.value as Step['dueFrom'] })}
                  options={[['ready', 'From when the step can start'], ['start', 'Back from the start time'], ['end', 'From the end time']]} />}
                <Select label="Priority" name={`priority-${s.key}`} value={s.priority} onChange={(e) => patch(s.key, { priority: e.target.value as Step['priority'] })}
                  options={['low', 'normal', 'high', 'urgent'].map((p) => [p, words(p)] as const)} />
                {s.kind === 'approval' && <Select label="If refused" name={`reject-${s.key}`} value={s.onReject ?? ''} disabled={!!s.locked} onChange={(e) => patch(s.key, { onReject: e.target.value || null })}
                  options={[['', 'The workflow ends'], ...steps.filter((o) => o.key !== s.key).map((o) => [o.key, `Go back to: ${o.name || 'New step'}`] as const)]} />}
                {!s.locked && steps.length > 1 && <Button onClick={() => remove(s.key)}>Remove step</Button>}
              </div>
            </details>
          </li>
        ))}
      </ol>
      <div><Button onClick={add}>Add a step</Button></div>
    </Form>
  );
}

function StartForm({ templates }: { templates: Template[] }) {
  const change = useChange();
  const navigate = useNavigate();
  return (
    <Block title="Start a workflow">
      {templates.length ? (
        <Form submit="Start" onSubmit={async (v) => {
          const made = await change.run<{ id: string }>('POST', '/workflow/instances', { templateKey: v.templateKey, title: v.title ?? '' });
          await navigate(`/work/${made.id}`);
        }}>
          <Select label="Workflow to start" name="templateKey" options={templates.map((t) => [t.key, t.name] as const)} />
          <Field label="What it is for" name="title" />
        </Form>
      ) : <p className="text-muted">Events, requests and help tickets start their own workflows. Create a workflow above to run anything else.</p>}
    </Block>
  );
}

function Escalation({ data }: { data: Settings }) {
  const [id, setId] = useState(data.areas[0]!.id);
  const area = data.areas.find((a) => a.id === id)!;
  return (
    <Block title="Overdue work">
      <p className="mb-3 max-w-2xl text-sm text-muted">The team is told as soon as a task is overdue. Then each level is told in turn. Nothing is ever approved automatically.</p>
      <label className="mb-4 block max-w-md text-sm text-muted">Area
        <select className={`${control} mt-1 text-ink`} value={id} onChange={(e) => setId(e.target.value)}>
          {data.areas.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.owner})</option>)}
        </select>
      </label>
      <Levels key={`${id}${JSON.stringify(area.levels)}`} area={area} departments={data.departments} />
    </Block>
  );
}

function Levels({ area, departments }: { area: Area; departments: { id: string; name: string }[] }) {
  // The last level is always Super Admin, so overdue work never runs out of people.
  const [levels, setLevels] = useState<Level[]>(area.levels.length ? area.levels : [{ departmentId: null, afterMinutes: 60 }]);
  const change = useChange();
  const patch = (i: number, value: Partial<Level>) => setLevels(levels.map((l, n) => (n === i ? { ...l, ...value } : l)));
  return (
    <Form submit="Save escalation" onSubmit={() => change.run('PUT', `/workflow/areas/${area.id}/escalation`, { levels })}>
      {levels.map((l, i) => {
        const last = i === levels.length - 1;
        return (
          <div key={i} className="grid grid-cols-2 items-start gap-3">
            <Select label={`Level ${i + 1}`} name={`who-${i}`} value={l.departmentId ?? ''} disabled={last} onChange={(e) => patch(i, { departmentId: e.target.value || null })}
              options={[['', 'Super Admin'], ...departments.map((d) => [d.id, d.name] as const)]} />
            <Field label="Minutes overdue" name={`after-${i}`} type="number" min={0} value={l.afterMinutes} onChange={(e) => patch(i, { afterMinutes: Number(e.target.value) })} />
            {!last && <Button className="col-span-2 justify-self-start" onClick={() => setLevels(levels.filter((_, n) => n !== i))}>Remove level {i + 1}</Button>}
          </div>
        );
      })}
      {levels.length < 5 && departments[0] && (
        <div><Button onClick={() => setLevels([...levels.slice(0, -1), { departmentId: departments[0]!.id, afterMinutes: levels.at(-1)!.afterMinutes }, { departmentId: null, afterMinutes: levels.at(-1)!.afterMinutes + 60 }])}>
          Add a department before Super Admin
        </Button></div>
      )}
    </Form>
  );
}
