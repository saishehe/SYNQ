import { Link, useParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, control, Field, Form } from '../../design/Form.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { rupees, when } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { useState } from 'react';
import { Announce } from '../ops/Announce.tsx';
import { Counter } from '../ops/Counter.tsx';
import { Finance } from '../finance/Finance.tsx';
import { Equipment } from '../ops/Equipment.tsx';
import { ClubEvents, ProShows, Review } from '../ops/Events.tsx';
import { Gates } from '../ops/Gates.tsx';
import { Requests } from '../ops/Requests.tsx';
import { Rooms } from '../ops/Rooms.tsx';
import { Schedule } from '../ops/Schedule.tsx';
import { TicketSales } from '../tickets/Sales.tsx';
import { type Task, TaskTable } from '../work/shared.tsx';
import { type Section, sectionNames, sectionsFor } from './sections.ts';

function Tasks({ path }: { path: string }) {
  const tasks = useGet<Task[]>(path);
  const part = (kind: 'approval' | 'action') => ({ ...tasks, data: tasks.data?.filter((t) => (t.kind === 'approval') === (kind === 'approval')) }) as typeof tasks;
  return (
    <>
      <Block title="Pending approvals"><TaskTable query={part('approval')} empty="Nothing is waiting for approval." /></Block>
      <Block title="Tasks"><TaskTable query={part('action')} empty="Nothing is waiting on this department." /></Block>
    </>
  );
}

/** One page for each thing a team does. Which appear depends on the member's permissions. */
export function DepartmentPage() {
  const { key = '', section } = useParams();
  const { me } = useAuth();
  const membership = me?.departments.find((d) => d.key === key);
  if (!membership) return null;
  const allowed = sectionsFor(membership.permissions);
  const current = section as Section | undefined;
  if (current && !allowed.includes(current)) return <Page title="No access">Your permissions do not include this.</Page>;
  const can = (p: string) => (membership.permissions as string[]).includes(p);
  return (
    <Page title={current ? `${membership.name}: ${sectionNames[current]}` : membership.name}>
      {!current && (
        <>
          {!membership.permissions.length && <p className="text-warn">You are a member but have no permissions yet. Ask Super Admin.</p>}
          {can('workflow.act') && <Tasks path={`/departments/${key}/tasks`} />}
          {can('helpdesk.handle') && <p><Link to="/help/queue" className="underline underline-offset-4">Open the help queue</Link></p>}
        </>
      )}
      {current === 'rooms' && <Rooms />}
      {current === 'equipment' && <Equipment />}
      {current === 'gates' && <Gates />}
      {current === 'counter' && <Counter />}
      {current === 'finance' && <Finance read={can('finance.read')} approve={can('refunds.approve')} />}
      {current === 'review' && <Review />}
      {current === 'proshows' && <ProShows />}
      {current === 'tickets' && <TicketSales />}
      {current === 'announce' && <Announce departmentId={membership.id} emergency={can('emergency.publish')} />}
      {current === 'schedule' && <Schedule path={`/departments/${key}/schedule`} />}
      {current === 'requests' && <Requests team={{ kind: 'department', id: membership.id }} rooms={can('rooms.request')} equipment={can('resources.request')} />}
    </Page>
  );
}

export function ClubPage() {
  const { id = '', section } = useParams();
  const { me } = useAuth();
  const club = me?.clubs.find((c) => c.id === id);
  if (!club) return null;
  const can = (p: string) => (club.permissions as string[]).includes(p);
  return (
    <Page title={club.name}>
      {!club.permissions.length && <p className="text-warn">You are a member but have no permissions yet. Ask Super Admin.</p>}
      {!section && can('events.propose') && <ClubEvents clubId={id} />}
      {section === 'schedule' && can('schedule.edit') && <Schedule path={`/clubs/${id}/schedule`} />}
      {section === 'requests' && <Requests team={{ kind: 'club', id }} rooms={can('rooms.request')} equipment={can('resources.request')} />}
    </Page>
  );
}

/** Super Admin reaches the same tools without belonging to a department. */
export function AdminToolPage() {
  const { section = '' } = useParams();
  const names: Record<string, string> = { rooms: 'Rooms and auditorium', equipment: 'Equipment', gates: 'Gates', review: 'Cultural events', finance: 'Wallets and payments', proshows: 'Pro-shows', tickets: 'Tickets', announce: 'Announcements' };
  return (
    <Page title={names[section] ?? 'Not found'}>
      {section === 'rooms' && <Rooms />}
      {section === 'equipment' && <Equipment />}
      {section === 'gates' && <Gates />}
      {section === 'finance' && <Finance read approve />}
      {section === 'review' && <Review />}
      {section === 'proshows' && <ProShows />}
      {section === 'tickets' && <TicketSales />}
      {section === 'announce' && <Announce emergency />}
    </Page>
  );
}

export function AreaPage() {
  const { key = '' } = useParams();
  const { me } = useAuth();
  return (
    <Page title={me?.areas.find((a) => a.key === key)?.name ?? 'Area'} intro="This area has been delegated to you.">
      <p><Link to="/work" className="underline underline-offset-4">Open my tasks</Link></p>
      <p><Link to="/help/queue" className="underline underline-offset-4">Open the help queue</Link></p>
      {key === 'accommodation' && <p><Link to="/admin/accommodation" className="underline underline-offset-4">Manage accommodation</Link></p>}
    </Page>
  );
}

export function AttendeePage() {
  const { me } = useAuth();
  const latest = useGet<{ id: string; title: string; at: string; urgent: boolean }[]>('/bulletins');
  const saved = useGet<{ id: string; title: string; from: string; to: string; status: string }[]>('/me/schedule');
  const next = saved.data?.filter((e) => e.status === 'published' && new Date(e.to) > new Date()).slice(0, 3);
  return (
    <Page title={`Hello, ${me?.fullName.split(' ')[0] ?? ''}`}>
      <p className="flex flex-wrap gap-3">
        <Link to="/passes" className="inline-flex min-h-11 items-center rounded bg-ember px-4 text-sm font-semibold text-ground">Show my pass</Link>
        <Link to="/pay" className="inline-flex min-h-11 items-center rounded border border-line px-4 text-sm hover:border-muted">Pay a stall</Link>
      </p>
      <Block title="Coming up for you">
        {next?.length
          ? <ul>{next.map((e) => <li key={e.id}><Link to={`/events/${e.id}`} className="underline underline-offset-4">{e.title}</Link>, {when(e.from)}</li>)}</ul>
          : <p className="text-muted">Nothing saved. <Link to="/events" className="underline">Browse events</Link>.</p>}
      </Block>
      <Block title="Latest announcements">
        {latest.data?.length
          ? <ul>{latest.data.slice(0, 3).map((b) => <li key={b.id} className={b.urgent ? 'text-warn' : ''}><Link to="/bulletin">{b.title}</Link>, {when(b.at)}</li>)}</ul>
          : <p className="text-muted">No announcements yet.</p>}
      </Block>
    </Page>
  );
}

interface Item { id: string; name: string; pricePaise: string; available: boolean; stock: number | null; lowStockThreshold: number | null }

export function VendorMenuPage() {
  const { me } = useAuth();
  const menu = useGet<Item[]>('/vendor/menu');
  const change = useChange();
  const [editing, setEditing] = useState<{ id: string; rupees: string } | null>(null);
  const save = (id: string, body: object) => change.run('PATCH', `/vendor/menu/${id}`, body).then(() => setEditing(null)).catch(() => {});
  return (
    <Page title={me?.vendor?.name ?? 'Stall'} intro={`Stall code ${me?.vendor?.stallCode ?? ''}`}>
      {change.error && <p role="alert" className="text-bad">{change.error}</p>}
      <Table query={menu} rowKey={(i) => i.id} empty="Add your first menu item below." columns={[
        { head: 'Item', cell: (i) => i.name },
        { head: 'Price', cell: (i) => (editing?.id === i.id ? (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void save(i.id, { pricePaise: Math.round(Number(editing.rupees) * 100) }); }}>
            <input autoFocus aria-label={`New price of ${i.name} in rupees`} inputMode="decimal" value={editing.rupees}
              onChange={(e) => setEditing({ id: i.id, rupees: e.target.value })} className={`${control} max-w-24`} />
            <Button type="submit">Save</Button>
          </form>
        ) : <Button onClick={() => setEditing({ id: i.id, rupees: String(Number(i.pricePaise) / 100) })}>{rupees(i.pricePaise)}</Button>) },
        { head: 'Stock', cell: (i) => (
          <Button onClick={() => {
            const stock = window.prompt(`Stock of ${i.name}. Leave empty to stop counting.`, String(i.stock ?? ''));
            if (stock !== null) void save(i.id, { stock: stock.trim() === '' ? null : Number(stock) });
          }}>
            {i.stock === null ? 'Not counted' : `${i.stock}${i.stock <= (i.lowStockThreshold ?? 0) ? ' (low)' : ''}`}
          </Button>
        ) },
        { head: 'Availability', cell: (i) => (
          <Button disabled={change.busy} onClick={() => void save(i.id, { available: !i.available })}>
            {i.available ? 'Available. Mark sold out' : 'Sold out. Restore'}
          </Button>
        ) },
        { head: '', cell: (i) => <Button onClick={() => { if (window.confirm(`Remove ${i.name} from the menu?`)) void change.act('DELETE', `/vendor/menu/${i.id}`); }}>Remove</Button> },
      ]} />
      <Block title="Add an item">
        <Form submit="Add item" reset onSubmit={(v) => change.run('POST', '/vendor/menu', {
          name: v.name ?? '', pricePaise: Math.round(Number(v.price) * 100), ...(v.stock && { stock: Number(v.stock) }),
        })}>
          <Field label="Name" name="name" />
          <Field label="Price in rupees" name="price" inputMode="decimal" />
          <Field label="Stock (optional)" name="stock" type="number" min={0} />
        </Form>
      </Block>
    </Page>
  );
}
