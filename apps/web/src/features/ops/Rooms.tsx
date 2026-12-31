import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Range, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { span, times, when } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { PlaceMenu, PlaceSelect } from '../campus/PlaceSelect.tsx';
import { Track } from '../work/shared.tsx';
import { Messages, type Reservation, type Space } from './Requests.tsx';

export function Rooms() {
  const { me } = useAuth();
  const admin = me?.role === 'super_admin';
  const spaces = useGet<Space[]>('/spaces');
  const bookings = useGet<Reservation[]>('/reservations');
  const change = useChange();
  const [open, setOpen] = useState<string | null>(null);
  const [day, setDay] = useState(() => new Date().toLocaleDateString('en-CA'));
  const start = new Date(`${day || new Date().toLocaleDateString('en-CA')}T00:00`);
  const calendar = useGet<Reservation[]>(`/spaces/calendar?from=${start.toISOString()}&to=${new Date(+start + 86_400_000).toISOString()}`);
  const mayDecide = (r: { kind: string }) => admin || r.kind !== 'auditorium';
  const decide = (id: string, decision: 'approve' | 'reject') => {
    const note = decision === 'reject' ? window.prompt('Reason for rejecting') ?? undefined : undefined;
    void change.act('POST', `/reservations/${id}/decision`, { decision, ...(note && { note }) });
  };
  const assignable = (spaces.data ?? []).filter((s) => s.active && mayDecide(s));
  return (
    <>
      <Problem message={change.error} />
      <Block title="Booking requests and bookings">
        <Table query={bookings} rowKey={(r) => r.id} empty="No current requests or bookings." columns={[
          { head: 'Room', cell: (r) => r.space }, { head: 'Who', cell: (r) => r.team },
          { head: 'Purpose', cell: (r) => `${r.purpose}, ${r.headcount} people${r.equipment ? `, needs ${r.equipment}` : ''}` },
          { head: 'When', cell: (r) => span(r.from, r.to) }, { head: 'Status', cell: (r) => r.status },
          { head: '', cell: (r) => (
            <span className="flex flex-wrap gap-2">
              {r.status === 'requested' && mayDecide(r) && (
                <><Button tone="main" onClick={() => decide(r.id, 'approve')}>Approve</Button><Button onClick={() => decide(r.id, 'reject')}>Reject</Button></>
              )}
              {r.status === 'requested' && !mayDecide(r) && <span className="text-muted">Super Admin decides</span>}
              {r.status === 'confirmed' && mayDecide(r) && <Button onClick={() => void change.act('POST', `/reservations/${r.id}/release`)}>Release</Button>}
              <Track id={r.workflowId} />
              <Button onClick={() => setOpen(r.id)}>Messages</Button>
            </span>
          ) },
        ]} />
      </Block>
      {open && <Messages id={open} onClose={() => setOpen(null)} />}
      <Block title="Rooms right now">
        <Table query={spaces} rowKey={(s) => s.id} empty="Add the first room below." columns={[
          { head: 'Room', cell: (s) => s.name }, { head: 'Type', cell: (s) => s.kind }, { head: 'Capacity', cell: (s) => s.capacity },
          { head: 'On the map', cell: (s) => mayDecide(s) && <PlaceMenu of={s.name} value={s.place} onChange={(place) => void change.act('PATCH', `/spaces/${s.id}`, { place })} /> },
          { head: 'Now', cell: (s) => (!s.active ? 'Not in use' : s.occupied ? `Occupied by ${s.usedBy} until ${when(s.until)}` : 'Free') },
          { head: '', cell: (s) => mayDecide(s) && (
            <Button onClick={() => void change.act('PATCH', `/spaces/${s.id}`, { active: !s.active })}>{s.active ? 'Take out of use' : 'Put back'}</Button>
          ) },
        ]} />
      </Block>
      <Block title="Calendar">
        <input type="date" aria-label="Calendar day" value={day} onChange={(e) => setDay(e.target.value)} className="mb-3 min-h-9 rounded border border-line bg-panel px-2" />
        <Table query={calendar} rowKey={(r) => `${r.id}${r.from}`} empty="Nothing booked that day." columns={[
          { head: 'Room', cell: (r) => r.space }, { head: 'Who', cell: (r) => r.team }, { head: 'When', cell: (r) => span(r.from, r.to) },
        ]} />
      </Block>
      <Block title="Assign a room directly">
        <Form submit="Assign room" reset onSubmit={(v) => change.run('POST', '/reservations/assign', {
          spaceId: v.spaceId, purpose: v.purpose ?? '', headcount: Number(v.headcount), teamKind: 'self', ...times(v),
        })}>
          <Select label="Room" name="spaceId" options={assignable.map((s) => [s.id, s.name] as const)} />
          <Field label="Purpose" name="purpose" />
          <Field label="People" name="headcount" type="number" min={1} />
          <Range />
        </Form>
      </Block>
      <Block title="Add a room">
        <Form submit="Add room" reset onSubmit={(v) => change.run('POST', '/spaces', { name: v.name ?? '', kind: v.kind, capacity: Number(v.capacity), place: v.place })}>
          <Field label="Name" name="name" />
          <Select label="Type" name="kind" options={[['room', 'Room'], ['ground', 'Ground'], ['other', 'Other'], ...(admin ? [['auditorium', 'Auditorium'] as const] : [])]} />
          <Field label="Capacity" name="capacity" type="number" min={1} />
          <PlaceSelect />
        </Form>
      </Block>
    </>
  );
}
