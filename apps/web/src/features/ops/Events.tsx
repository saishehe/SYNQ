import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { iso, span, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { Track } from '../work/shared.tsx';
import { EventForm, type OpsEvent } from './EventForm.tsx';

const venue = (e: OpsEvent) => (e.venue ? `${e.venue} (${e.venueStatus ?? 'not requested'})` : 'No venue');

export function ClubEvents({ clubId }: { clubId: string }) {
  const events = useGet<OpsEvent[]>(`/clubs/${clubId}/events`);
  const change = useChange();
  const [editing, setEditing] = useState<OpsEvent | null>(null);
  const base = `/clubs/${clubId}/events`;
  return (
    <>
      <Problem message={change.error} />
      <Block title="Our events">
        <Table query={events} rowKey={(e) => e.id} empty="No events yet." columns={[
          { head: 'Event', cell: (e) => e.title }, { head: 'When', cell: (e) => span(e.from, e.to) }, { head: 'Venue', cell: venue },
          { head: 'Status', cell: (e) => `${words(e.status)}${e.reviewNote ? `: ${e.reviewNote}` : ''}` },
          { head: '', cell: (e) => (e.status === 'cancelled' ? <Track id={e.workflowId} /> :
            <span className="flex flex-wrap gap-2">
              <Track id={e.workflowId} />
              <Button onClick={() => setEditing(e)}>Edit</Button>
              {['draft', 'changes_requested'].includes(e.status) && <Button tone="main" onClick={() => void change.act('POST', `${base}/${e.id}/submit`)}>Submit for approval</Button>}
              <Button onClick={() => { if (window.confirm(`Cancel ${e.title}?`)) void change.act('POST', `${base}/${e.id}/cancel`); }}>Cancel event</Button>
            </span>
          ) },
        ]} />
      </Block>
      <Block title={editing ? `Edit ${editing.title}` : 'New event'}>
        {editing && <p className="mb-3 text-sm text-muted">Editing an approved event sends it back to DoRA.</p>}
        <EventForm event={editing} done={() => setEditing(null)}
          save={(body) => change.run(editing ? 'PUT' : 'POST', editing ? `${base}/${editing.id}` : base, body)} />
        {editing && <Button className="mt-3" onClick={() => setEditing(null)}>Stop editing</Button>}
      </Block>
    </>
  );
}

export function Review() {
  const events = useGet<(OpsEvent & { clashes: string | null })[]>('/review/events');
  const schedule = useGet<{ id: string; club: string; kind: string; title: string; from: string; to: string }[]>('/review/schedule');
  const change = useChange();
  const [editing, setEditing] = useState<OpsEvent | null>(null);
  const decide = (id: string, decision: 'approve' | 'changes' | 'reject') => {
    const note = decision === 'approve' ? undefined : window.prompt('What should the club know?');
    if (note === null) return;
    void change.act('POST', `/review/events/${id}`, { decision, ...(note && { note }) });
  };
  return (
    <>
      <Problem message={change.error} />
      <Block title="Events">
        <Table query={events} rowKey={(e) => e.id} empty="No submissions yet." columns={[
          { head: 'Event', cell: (e) => <>{e.title}<br /><span className="text-muted">{e.club ?? 'DoRA'}</span></> },
          { head: 'When and where', cell: (e) => <>{span(e.from, e.to)}<br />{venue(e)}{e.clashes && <span className="block text-warn">Same venue and time as {e.clashes}</span>}</> },
          { head: 'Details', cell: (e) => e.description ?? '' }, { head: 'Status', cell: (e) => words(e.status) },
          { head: '', cell: (e) => (
            <span className="flex flex-wrap gap-2">
              <Track id={e.workflowId} />
              {e.status === 'submitted' && <><Button tone="main" onClick={() => decide(e.id, 'approve')}>Approve</Button>
                <Button onClick={() => decide(e.id, 'changes')}>Ask for changes</Button><Button onClick={() => decide(e.id, 'reject')}>Reject</Button></>}
              {e.status === 'approved' && <Button tone="main" onClick={() => void change.act('POST', `/review/events/${e.id}/publish`)}>Publish</Button>}
              {!e.club && e.status !== 'cancelled' && <><Button onClick={() => setEditing(e)}>Edit</Button>
                <Button onClick={() => { if (window.confirm(`Cancel ${e.title}?`)) void change.act('POST', `/review/events/${e.id}/cancel`); }}>Cancel event</Button></>}
            </span>
          ) },
        ]} />
      </Block>
      <Block title={editing ? `Edit ${editing.title}` : 'New DoRA event'}>
        <EventForm event={editing} done={() => setEditing(null)}
          save={(body) => change.run(editing ? 'PUT' : 'POST', editing ? `/review/events/${editing.id}` : '/review/events', body)} />
        {editing && <Button className="mt-3" onClick={() => setEditing(null)}>Stop editing</Button>}
      </Block>
      <Block title="Club schedules">
        <Table query={schedule} rowKey={(s) => s.id} empty="Clubs have added nothing to their schedules." columns={[
          { head: 'Club', cell: (s) => s.club }, { head: 'What', cell: (s) => `${s.kind}: ${s.title}` }, { head: 'When', cell: (s) => span(s.from, s.to) },
        ]} />
      </Block>
    </>
  );
}

interface Show extends OpsEvent {
  venueLimit: number | null; goldQuota: number | null; studentQuota: number | null; studentClaimed: number | null; gates: string[];
  performers: { id: string; name: string }[]; requirements: { id: string; kind: string; details: string; quantity: number | null }[];
}

export function ProShows() {
  const shows = useGet<Show[]>('/proshows');
  const change = useChange();
  const [selected, setSelected] = useState<string | null>(null);
  const admin = useAuth().me?.role === 'super_admin';
  const refuse = (s: Show) => {
    const note = window.prompt('What should DoPE change?');
    if (note) void change.act('POST', `/proshows/${s.id}/decision`, { decision: 'reject', note });
  };
  const show = shows.data?.find((s) => s.id === selected);
  return (
    <>
      <Problem message={change.error} />
      <Block title="Pro-shows">
        <Table query={shows} rowKey={(s) => s.id} empty="No pro-shows yet." columns={[
          { head: 'Show', cell: (s) => s.title }, { head: 'When', cell: (s) => span(s.from, s.to) }, { head: 'Venue', cell: venue },
          { head: 'Student passes', cell: (s) => (s.studentQuota === null ? 'Quota not set' : `${s.studentClaimed} of ${s.studentQuota}`) },
          { head: 'Gates', cell: (s) => s.gates.join('; ') || 'Awaiting DOSH' }, { head: 'Status', cell: (s) => `${words(s.status)}${s.reviewNote ? `: ${s.reviewNote}` : ''}` },
          { head: '', cell: (s) => (
            <span className="flex flex-wrap gap-2">
              <Track id={s.workflowId} />
              <Button onClick={() => setSelected(s.id)}>Manage</Button>
              {['draft', 'changes_requested'].includes(s.status) && <Button tone="main" onClick={() => void change.act('POST', `/proshows/${s.id}/submit`)}>Send for approval</Button>}
              {admin && s.status === 'submitted' && <><Button tone="main" onClick={() => void change.act('POST', `/proshows/${s.id}/decision`, { decision: 'approve' })}>Approve</Button>
                <Button onClick={() => refuse(s)}>Send back</Button></>}
              {s.status === 'approved' && <Button tone="main" onClick={() => void change.act('POST', `/proshows/${s.id}/publish`)}>Publish</Button>}
              {s.status !== 'cancelled' && <Button onClick={() => { if (window.confirm(`Cancel ${s.title}? Claimed passes are withdrawn.`)) void change.act('POST', `/proshows/${s.id}/cancel`); }}>Cancel show</Button>}
            </span>
          ) },
        ]} />
      </Block>
      {show ? (
        <>
          <Block title={`${show.title}: details`}>
            <EventForm event={show} proshow save={(body) => change.run('PUT', `/proshows/${show.id}`, body)} />
            <Button className="mt-3" onClick={() => setSelected(null)}>Done</Button>
          </Block>
          <Block title="Eligibility and places">
            <Form key={show.id} submit="Save places" onSubmit={(v) => change.run('PUT', `/proshows/${show.id}/quota`, {
              venueLimit: Number(v.venueLimit), goldQuota: Number(v.goldQuota ?? 0), studentQuota: Number(v.studentQuota ?? 0),
            })}>
              <Field label="Venue limit" name="venueLimit" type="number" min={1} defaultValue={show.venueLimit ?? ''} />
              <Field label="Gold ticket places" name="goldQuota" type="number" min={0} defaultValue={show.goldQuota ?? 0} />
              <Field label="Student places" name="studentQuota" type="number" min={0} defaultValue={show.studentQuota ?? 0} />
            </Form>
          </Block>
          <Block title="Performers">
            <ul className="mb-3 space-y-2 text-sm">
              {show.performers.map((p) => <li key={p.id} className="flex items-center gap-3">{p.name}
                <Button onClick={() => void change.act('DELETE', `/proshows/${show.id}/performers/${p.id}`)}>Remove</Button></li>)}
            </ul>
            <Form submit="Add performer" reset onSubmit={(v) => change.run('POST', `/proshows/${show.id}/performers`, { name: v.name ?? '', arrivesAt: iso(v.arrivesAt) })}>
              <Field label="Performer name" name="name" />
              <Field label="Arrives (optional)" name="arrivesAt" type="datetime-local" />
            </Form>
          </Block>
          <Block title="Operational requirements">
            <ul className="mb-3 space-y-2 text-sm">
              {show.requirements.map((r) => <li key={r.id} className="flex items-center gap-3">{r.kind}: {r.details}{r.quantity && ` (${r.quantity})`}
                <Button onClick={() => void change.act('DELETE', `/proshows/${show.id}/requirements/${r.id}`)}>Remove</Button></li>)}
            </ul>
            <Form submit="Add requirement" reset onSubmit={(v) => change.run('POST', `/proshows/${show.id}/requirements`, {
              kind: v.kind, details: v.details ?? '', ...(v.quantity && { quantity: Number(v.quantity) }),
            })}>
              <Select label="Type" name="kind" options={['venue', 'equipment', 'security', 'gate', 'eligibility', 'other'].map((k) => [k, k] as const)} />
              <Field label="Details" name="details" />
              <Field label="Quantity (optional)" name="quantity" type="number" min={1} />
            </Form>
          </Block>
        </>
      ) : (
        <Block title="New pro-show">
          <EventForm proshow save={(body) => change.run('POST', '/proshows', body)} />
        </Block>
      )}
    </>
  );
}
