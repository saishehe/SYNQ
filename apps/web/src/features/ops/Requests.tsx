import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Range, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { span, times, when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { Track } from '../work/shared.tsx';

export interface Space { id: string; place: string | null; name: string; kind: string; capacity: number; active: boolean; occupied: boolean; usedBy: string | null; until: string | null }
export interface Reservation { id: string; space: string; kind: string; purpose: string; headcount: number; equipment: string | null; status: string; from: string; to: string; note: string | null; team: string; workflowId?: string | null }
export interface Team { kind: 'self' | 'department' | 'club'; id?: string }

export function Messages({ id, onClose }: { id: string; onClose: () => void }) {
  const list = useGet<{ id: string; body: string; author: string; at: string }[]>(`/reservations/${id}/messages`);
  const change = useChange();
  return (
    <Block title="Messages">
      <ul className="mb-4 space-y-2 text-sm">
        {list.data?.map((m) => <li key={m.id}><span className="text-muted">{m.author}, {when(m.at)}:</span> {m.body}</li>)}
        {list.data && !list.data.length && <li className="text-muted">No messages yet.</li>}
      </ul>
      <Form submit="Send message" reset onSubmit={(v) => change.run('POST', `/reservations/${id}/messages`, { body: v.body ?? '' })}>
        <Field label="Message" name="body" />
      </Form>
      <Button className="mt-3" onClick={onClose}>Close messages</Button>
    </Block>
  );
}

/** Asking for a room or equipment, and following the answers. Used by students, departments and clubs. */
export function Requests({ team, rooms = true, equipment = false }: { team: Team; rooms?: boolean; equipment?: boolean }) {
  const spaces = useGet<Space[]>('/spaces');
  const mine = useGet<Reservation[]>('/reservations/mine');
  const change = useChange();
  const [open, setOpen] = useState<string | null>(null);
  const forTeam = { teamKind: team.kind, ...(team.id && { teamId: team.id }) };
  return (
    <>
      <Problem message={change.error} />
      {rooms && (
        <>
          <Block title="Request a room">
            <Form submit="Send request" reset onSubmit={(v) => change.run('POST', '/reservations', {
              spaceId: v.spaceId, purpose: v.purpose ?? '', headcount: Number(v.headcount), equipment: v.equipment, ...times(v), ...forTeam,
            })}>
              <Select label="Room" name="spaceId" options={(spaces.data ?? []).filter((s) => s.active).map((s) => [s.id, `${s.name} (${s.capacity})`] as const)} />
              <Field label="Purpose" name="purpose" />
              <Field label="People" name="headcount" type="number" min={1} />
              <Field label="Equipment needed (optional)" name="equipment" />
              <Range />
            </Form>
          </Block>
          <Block title="Our room requests">
            <Table query={mine} rowKey={(r) => r.id} empty="No requests yet." columns={[
              { head: 'Room', cell: (r) => r.space }, { head: 'Purpose', cell: (r) => r.purpose }, { head: 'When', cell: (r) => span(r.from, r.to) },
              { head: 'Status', cell: (r) => `${words(r.status)}${r.note ? `: ${r.note}` : ''}` },
              { head: '', cell: (r) => (
                <span className="flex flex-wrap gap-2">
                  <Track id={r.workflowId} />
                  <Button onClick={() => setOpen(r.id)}>Messages</Button>
                  {['requested', 'confirmed'].includes(r.status) && <Button onClick={() => void change.act('POST', `/reservations/${r.id}/release`)}>Cancel</Button>}
                </span>
              ) },
            ]} />
          </Block>
          {open && <Messages id={open} onClose={() => setOpen(null)} />}
        </>
      )}
      {equipment && <EquipmentRequest team={forTeam} />}
    </>
  );
}

function EquipmentRequest({ team }: { team: { teamKind: string; teamId?: string } }) {
  const items = useGet<{ id: string; name: string; available: number }[]>('/resources');
  const mine = useGet<{ id: string; resource: string; quantity: number; status: string; note: string | null; from: string; to: string; workflowId: string | null }[]>('/resource-requests/mine');
  const events = useGet<{ id: string; title: string; clubId: string | null; departmentId: string | null }[]>('/resource-requests/events');
  const ours = (events.data ?? []).filter((e) => (team.teamKind === 'club' ? e.clubId : e.departmentId) === team.teamId);
  const change = useChange();
  return (
    <>
      <Block title="Request equipment">
        <Form submit="Request equipment" reset onSubmit={(v) => change.run('POST', '/resource-requests', {
          resourceId: v.resourceId, quantity: Number(v.quantity), eventId: v.eventId, ...times(v), ...team,
        })}>
          <Select label="Item" name="resourceId" options={(items.data ?? []).map((i) => [i.id, `${i.name} (${i.available} free now)`] as const)} />
          <Field label="Quantity" name="quantity" type="number" min={1} />
          <Select label="For an event (optional)" name="eventId" options={[['', 'No event'], ...ours.map((e) => [e.id, e.title] as const)]} />
          <Range />
        </Form>
      </Block>
      <Block title="Our equipment requests">
        <Table query={mine} rowKey={(r) => r.id} empty="No requests yet." columns={[
          { head: 'Item', cell: (r) => `${r.quantity} × ${r.resource}` }, { head: 'When', cell: (r) => span(r.from, r.to) },
          { head: 'Status', cell: (r) => `${r.status}${r.note ? `: ${r.note}` : ''}` }, { head: '', cell: (r) => <Track id={r.workflowId} /> },
        ]} />
      </Block>
    </>
  );
}
