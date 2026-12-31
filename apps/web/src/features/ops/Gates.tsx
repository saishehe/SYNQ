import { useState } from 'react';
import { categories } from '@atmos/contracts';
import { Table } from '../../design/Data.tsx';
import { Button, Check, Field, Form, Range, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { span, times, when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { PlaceMenu, PlaceSelect } from '../campus/PlaceSelect.tsx';
import { categoryNames } from '../passes/shared.ts';

interface Gate { id: string; name: string; place: string | null; status: string; categories: string[]; groups: { id: string; name: string }[]; crowd: string | null; congestionPerMinute: number | null }
interface Activity {
  footfall: { gate: string; hour: string; entries: number }[];
  scans: { id: string; gate: string; accepted: boolean; reason: string | null; at: string; offline: boolean }[];
}

export function Gates() {
  const { me } = useAuth();
  const has = (p: string) => (me?.permissions as string[] | undefined)?.includes(p) || me?.departments.some((d) => (d.permissions as string[]).includes(p));
  const manage = has('gates.manage');
  const gates = useGet<Gate[]>('/gates');
  const days = useGet<{ id: string; label: string; from: string; to: string }[]>('/fest-days');
  const windows = useGet<{ id: string; gate: string; day: string; event: string | null; from: string; to: string }[]>('/entry-windows');
  const rules = useGet<{ id: string; name: string; maxEntries: number; reentryAllowed: boolean; minGapMinutes: number }[]>('/entry-policies');
  const shifts = useGet<{ id: string; guard: string; gate: string; group: string; from: string; to: string }[]>('/guard-assignments');
  const activity = useGet<Activity>('/gate-activity');
  const change = useChange();
  const gateOptions = (gates.data ?? []).map((g) => [g.id, g.name] as const);
  return (
    <>
      <Problem message={change.error} />
      {has('scan_conflicts.manage') && <Conflicts />}
      <Block title="Gates">
        <Table query={gates} rowKey={(g) => g.id} empty="No gates configured. Use the official gate names once confirmed." columns={[
          { head: 'Gate', cell: (g) => g.name }, { head: 'Admits', cell: (g) => g.categories.join(', ') },
          { head: 'Scanner groups', cell: (g) => g.groups.map((s) => s.name).join(', ') || 'None' },
          { head: 'Crowd (last hour)', cell: (g) => g.crowd ?? 'No report' }, { head: 'Crowded above', cell: (g) => (g.congestionPerMinute ? `${g.congestionPerMinute} scans a minute` : 'Not set') }, { head: 'Status', cell: (g) => g.status },
          { head: 'On the map', cell: (g) => manage && <PlaceMenu of={g.name} value={g.place} onChange={(place) => void change.act('PATCH', `/gates/${g.id}`, { place })} /> },
          { head: '', cell: (g) => manage && (
            <span className="flex flex-wrap gap-2">
              <Button onClick={() => void change.act('PATCH', `/gates/${g.id}`, { status: g.status === 'open' ? 'closed' : 'open' })}>{g.status === 'open' ? 'Close' : 'Open'}</Button>
              <Button onClick={() => {
                const limit = window.prompt(`Above how many scans a minute is ${g.name} crowded? Leave empty for no limit.`, String(g.congestionPerMinute ?? ''));
                if (limit !== null) void change.act('PATCH', `/gates/${g.id}`, { congestionPerMinute: limit.trim() ? Number(limit) : null });
              }}>Set crowd limit</Button>
              {(['low', 'moderate', 'high'] as const).map((level) => (
                <Button key={level} onClick={() => void change.act('POST', '/crowd-reports', { gateId: g.id, level })}>Crowd {level}</Button>
              ))}
            </span>
          ) },
        ]} />
      </Block>
      {manage && <GateForms gates={gateOptions} days={days.data ?? []} />}
      <Block title="Entry windows">
        <Table query={windows} rowKey={(w) => w.id} empty="No entry windows yet." columns={[
          { head: 'Gate', cell: (w) => w.gate }, { head: 'Day', cell: (w) => w.day }, { head: 'For', cell: (w) => w.event ?? 'Campus entry' },
          { head: 'Open', cell: (w) => span(w.from, w.to) },
          { head: '', cell: (w) => manage && <Button onClick={() => void change.act('DELETE', `/entry-windows/${w.id}`)}>Remove</Button> },
        ]} />
      </Block>
      <Block title="Security schedule">
        <Table query={shifts} rowKey={(s) => s.id} empty="No guards are assigned." columns={[
          { head: 'Guard', cell: (s) => s.guard }, { head: 'Gate', cell: (s) => `${s.gate}, ${s.group}` }, { head: 'Shift', cell: (s) => span(s.from, s.to) },
          { head: '', cell: (s) => has('guards.assign') && <Button onClick={() => void change.act('DELETE', `/guard-assignments/${s.id}`)}>Remove</Button> },
        ]} />
        {has('guards.assign') && <AssignGuard gates={gates.data ?? []} />}
      </Block>
      <Block title="Entry policies">
        <Table query={rules} rowKey={(r) => r.id} empty="No policies." columns={[
          { head: 'Policy', cell: (r) => r.name }, { head: 'Entries', cell: (r) => r.maxEntries }, { head: 'Re-entry', cell: (r) => (r.reentryAllowed ? `After ${r.minGapMinutes} min` : 'No') },
        ]} />
        {has('entry_policies.manage') && (
          <div className="mt-4">
            <Form submit="Add policy" reset onSubmit={(v) => change.run('POST', '/entry-policies', {
              name: v.name ?? '', maxEntries: Number(v.maxEntries), reentryAllowed: v.reentry === 'on', minGapMinutes: Number(v.minGapMinutes ?? 0),
            })}>
              <Field label="Policy name" name="name" />
              <Field label="Entries allowed" name="maxEntries" type="number" min={1} defaultValue={1} />
              <Check label="Allow re-entry" name="reentry" />
              <Field label="Minutes between entries" name="minGapMinutes" type="number" min={0} defaultValue={0} />
            </Form>
          </div>
        )}
      </Block>
      <EntryRules policies={rules.data ?? []} edit={!!has('entry_policies.manage')} />
      {has('guards.assign') && <Scanners />}
      <Block title="Footfall and scans">
        {!activity.data?.scans.length
          ? <p className="border-y border-line py-5 text-muted">No scans recorded. They appear here as guards scan.</p>
          : (
            <ul className="space-y-1 text-sm">
              {activity.data.footfall.map((f) => <li key={`${f.gate}${f.hour}`}>{f.gate}: {f.entries} entries in the hour from {when(f.hour)}</li>)}
              {activity.data.scans.map((s) => <li key={s.id} className={s.accepted ? '' : 'text-bad'}>{s.gate}, {when(s.at)}: {s.accepted ? 'accepted' : `refused (${words(s.reason)})`}{s.offline && ', offline'}</li>)}
            </ul>
          )}
      </Block>
    </>
  );
}

function GateForms({ gates, days }: { gates: (readonly [string, string])[]; days: { id: string; label: string; from: string; to: string }[] }) {
  const events = useGet<{ id: string; title: string }[]>('/entry-windows/events');
  const change = useChange();
  const picked = (form: FormData) => form.getAll('categories') as string[];
  return (
    <>
      <Block title="Add a gate">
        <Form submit="Add gate" reset onSubmit={(v, form) => change.run('POST', '/gates', { name: v.name ?? '', categories: picked(form), place: v.place, ...(v.limit && { congestionPerMinute: Number(v.limit) }) })}>
          <Field label="Gate name" name="name" />
          <Field label="Crowded above this many scans a minute (optional)" name="limit" type="number" min={1} hint="The Command Centre is alerted when scans reach this" />
          <PlaceSelect />
          <fieldset className="flex flex-wrap gap-4">
            <legend className="mb-1 text-sm text-muted">Who may use it</legend>
            {categories.map((c) => <Check key={c} label={c} name="categories" value={c} />)}
          </fieldset>
        </Form>
      </Block>
      <Block title="Add a scanner group">
        <Form submit="Add group" reset onSubmit={(v) => change.run('POST', `/gates/${v.gateId}/scanner-groups`, { name: v.name ?? '' })}>
          <Select label="Gate" name="gateId" options={gates} />
          <Field label="Group name" name="name" />
        </Form>
      </Block>
      <Block title="Add a fest day">
        <p className="mb-2 text-sm text-muted">{days.length ? days.map((d) => `${d.label}: ${span(d.from, d.to)}`).join('. ') : 'No fest days yet.'}</p>
        <Form submit="Add day" reset onSubmit={(v) => change.run('POST', '/fest-days', { label: v.label ?? '', ...times(v) })}>
          <Field label="Label" name="label" />
          <Range />
        </Form>
      </Block>
      <Block title="Add an entry window">
        <Form submit="Add window" reset onSubmit={(v) => change.run('POST', '/entry-windows', { gateId: v.gateId, festDayId: v.festDayId, eventId: v.eventId, ...times(v) })}>
          <Select label="Gate" name="gateId" options={gates} />
          <Select label="Fest day" name="festDayId" options={days.map((d) => [d.id, d.label] as const)} />
          <Select label="For" name="eventId" options={[['', 'Campus entry'], ...(events.data ?? []).map((e) => [e.id, e.title] as const)]} />
          <Range />
        </Form>
      </Block>
    </>
  );
}

/** Which policy applies to which passes. Only DOSH can change it. */
function EntryRules({ policies, edit }: { policies: { id: string; name: string }[]; edit: boolean }) {
  const rules = useGet<{ id: string; eventId: string | null; event: string | null; category: string | null; policy: string; maxEntries: number; minGapMinutes: number }[]>('/entry-rules');
  const change = useChange();
  return (
    <Block title="Who may re-enter">
      <p className="mb-3 max-w-2xl text-sm text-muted">Every pass admits once unless a rule here says otherwise. A rule for one category wins over a rule for everyone. Changes apply at once to passes already issued.</p>
      <Problem message={change.error} />
      <Table query={rules} rowKey={(r) => r.id} empty="No exceptions. Every pass admits once." columns={[
        { head: 'For', cell: (r) => r.event ?? 'Campus entry' }, { head: 'Pass', cell: (r) => (r.category ? categoryNames[r.category] : 'Everyone') },
        { head: 'Policy', cell: (r) => `${r.policy}: ${r.maxEntries} ${r.maxEntries === 1 ? 'entry' : 'entries'}${r.minGapMinutes ? `, ${r.minGapMinutes} min apart` : ''}` },
        { head: '', cell: (r) => edit && <Button onClick={() => void change.act('PUT', '/entry-rules', { eventId: r.eventId, category: r.category, policyId: null })}>Back to one entry</Button> },
      ]} />
      {edit && <EntryRuleForm policies={policies} />}
    </Block>
  );
}

function EntryRuleForm({ policies }: { policies: { id: string; name: string }[] }) {
  const events = useGet<{ id: string; title: string }[]>('/entry-windows/events');
  const change = useChange();
  return (
    <div className="mt-4">
      <Form submit="Apply policy" reset onSubmit={(v) => change.run('PUT', '/entry-rules', { eventId: v.eventId ?? null, category: v.category ?? null, policyId: v.policyId })}>
        <Select label="For" name="eventId" options={[['', 'Campus entry'], ...(events.data ?? []).map((e) => [e.id, e.title] as const)]} />
        <Select label="Pass" name="category" options={[['', 'Everyone'], ...categories.map((c) => [c, categoryNames[c]!] as const)]} />
        <Select label="Policy" name="policyId" options={policies.map((p) => [p.id, p.name] as const)} />
      </Form>
    </div>
  );
}

interface Entry { gate: string; at: string; phone: string; guard: string; offline: boolean }
interface Conflict { id: string; kind: 'duplicate' | 'withdrawn' | 'overruled'; status: string; resolution: string | null; resolvedBy: string | null; category: string; initials: string; event: string | null; day: string; maxEntries: number; first: Entry | null; second: Entry }
const conflictText = { duplicate: 'Admitted more often than the pass allows', withdrawn: 'Admitted offline after the pass was withdrawn', overruled: 'Admitted by a phone although the server had refused' };
const entry = (e: Entry) => `${e.gate}, ${when(e.at)}. ${e.guard} on ${e.phone}${e.offline ? ', offline' : ''}`;

/** Found when an offline phone reconnects. Nothing is decided automatically: both entries stay on record. */
function Conflicts() {
  const conflicts = useGet<Conflict[]>('/scan-conflicts');
  const change = useChange();
  return (
    <Block title="Entries to review">
      <p className="mb-3 max-w-2xl text-sm text-muted">Phones without a connection cannot see each other's scans, so one pass can get in twice. Clashes appear here once those phones reconnect.</p>
      <Problem message={change.error} />
      <Table query={conflicts} rowKey={(c) => c.id} empty="Nothing to review." columns={[
        { head: 'Pass', cell: (c) => `${categoryNames[c.category]}, ${c.initials}. ${c.event ?? 'Campus entry'}, ${c.day}` },
        { head: 'What happened', cell: (c) => conflictText[c.kind] },
        { head: 'Entries', cell: (c) => <span className="block space-y-1">{c.first && <span className="block">{entry(c.first)}</span>}<span className="block">{entry(c.second)}</span></span> },
        { head: 'Review', cell: (c) => (c.status === 'resolved' ? `${c.resolution} (${c.resolvedBy})` : (
          <Button className="whitespace-nowrap" onClick={() => { const reason = window.prompt('What did you find or do about it?'); if (reason) void change.act('POST', `/scan-conflicts/${c.id}/resolve`, { reason }); }}>Mark reviewed</Button>
        )) },
      ]} />
    </Block>
  );
}

function Scanners() {
  const devices = useGet<{ id: string; name: string; guard: string; expiresAt: string; lastUsed: string | null }[]>('/scanner-devices');
  const change = useChange();
  return (
    <Block title="Guards' phones">
      <Problem message={change.error} />
      <Table query={devices} rowKey={(d) => d.id} empty="No phone is set up to scan now." columns={[
        { head: 'Phone', cell: (d) => d.name }, { head: 'Guard', cell: (d) => d.guard }, { head: 'Last scan', cell: (d) => (d.lastUsed ? when(d.lastUsed) : 'None yet') }, { head: 'Works until', cell: (d) => when(d.expiresAt) },
        { head: '', cell: (d) => <Button onClick={() => { if (window.confirm(`Switch off ${d.name}? It stops scanning at once.`)) void change.act('POST', `/scanner-devices/${d.id}/revoke`); }}>Switch off</Button> },
      ]} />
    </Block>
  );
}

function AssignGuard({ gates }: { gates: Gate[] }) {
  const guards = useGet<{ id: string; name: string }[]>('/guards');
  const change = useChange();
  const [open, setOpen] = useState(false);
  if (!open) return <Button className="mt-3" onClick={() => setOpen(true)}>Assign a guard</Button>;
  return (
    <div className="mt-4">
      <Form submit="Assign" reset onSubmit={(v) => change.run('POST', '/guard-assignments', { guardId: v.guardId, scannerGroupId: v.scannerGroupId, ...times(v) })}>
        <Select label="Guard" name="guardId" options={(guards.data ?? []).map((g) => [g.id, g.name] as const)} />
        <Select label="Gate and group" name="scannerGroupId" options={gates.flatMap((g) => g.groups.map((s) => [s.id, `${g.name}, ${s.name}`] as const))} />
        <Range />
      </Form>
    </div>
  );
}
