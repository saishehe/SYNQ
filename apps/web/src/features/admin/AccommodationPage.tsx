import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Range, Select, TextArea } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { span, times } from '../../lib/format.ts';
import { hostels } from '../campus/PlaceSelect.tsx';
import { categoryNames } from '../passes/shared.ts';
import { useChange, useGet } from './shared.ts';

interface Unit { id: string; building: string; room: string; capacity: number; occupiedNow: number; bookings: number }

export function AccommodationPage() {
  const units = useGet<Unit[]>('/accommodation/units');
  const guests = useGet<{ id: string; name: string; email: string; needsRoom: boolean; hasRoom: boolean; note: string | null; category: string | null }[]>('/accommodation/guests');
  const stays = useGet<{ id: string; guest: string; building: string; room: string; from: string; to: string }[]>('/accommodation/allocations');
  const change = useChange();
  return (
    <Page title="Accommodation">
      <Problem message={change.error} />
      <Block title="Rooms">
        <Table query={units} rowKey={(u) => u.id} empty="Add the first room below." columns={[
          { head: 'Room', cell: (u) => `${u.building}, ${u.room}` }, { head: 'Occupied now', cell: (u) => `${u.occupiedNow} of ${u.capacity}` },
          { head: 'Current and upcoming bookings', cell: (u) => u.bookings },
        ]} />
      </Block>
      <Block title="Allocations">
        <Table query={stays} rowKey={(s) => s.id} empty="No guests allocated." columns={[
          { head: 'Guest', cell: (s) => s.guest }, { head: 'Room', cell: (s) => `${s.building}, ${s.room}` }, { head: 'Stay', cell: (s) => span(s.from, s.to) },
          { head: '', cell: (s) => <Button onClick={() => void change.act('DELETE', `/accommodation/allocations/${s.id}`)}>Cancel</Button> },
        ]} />
      </Block>
      <Block title="Invited guests who need a room">
        <Table query={{ ...guests, data: guests.data?.filter((g) => g.needsRoom && !g.hasRoom) } as typeof guests} rowKey={(g) => g.id} empty="Everyone who needs a room has one." columns={[
          { head: 'Guest', cell: (g) => g.name }, { head: 'Invited as', cell: (g) => categoryNames[g.category ?? ''] }, { head: 'Note', cell: (g) => g.note ?? '' },
        ]} />
      </Block>
      <Block title="Allocate a guest">
        <Form submit="Allocate" reset onSubmit={(v) => change.run('POST', '/accommodation/allocations', { unitId: v.unitId, guestId: v.guestId, ...times(v) })}>
          <Select label="Guest" name="guestId" options={(guests.data ?? []).map((g) => [g.id, `${g.name} (${g.email})`] as const)} />
          <Select label="Room" name="unitId" options={(units.data ?? []).map((u) => [u.id, `${u.building}, ${u.room}`] as const)} />
          <Range />
        </Form>
      </Block>
      <Block title="Add a room">
        <Form submit="Add room" reset onSubmit={(v) => change.run('POST', '/accommodation/units', {
          buildingName: v.buildingName ?? '', roomLabel: v.roomLabel ?? '', capacity: Number(v.capacity), instructions: v.instructions,
        })}>
          <Field label="Building name" name="buildingName" list="hostels" hint="Choose a hostel from the list so guests get directions. Other names have no map place." />
          <datalist id="hostels">{hostels.map((h) => <option key={h} value={h} />)}</datalist>
          <Field label="Room" name="roomLabel" />
          <Field label="Beds" name="capacity" type="number" min={1} />
          <TextArea label="Arrival instructions for the guest (optional)" name="instructions" />
        </Form>
      </Block>
    </Page>
  );
}
