import { Link } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { span, when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { categoryNames } from '../passes/shared.ts';
import { Requests } from '../ops/Requests.tsx';

export function MySchedulePage() {
  const items = useGet<{ id: string; title: string; from: string; to: string; venue: string | null; status: string; overlaps: string[]; remindMinutes: number | null }[]>('/me/schedule');
  const change = useChange();
  return (
    <Page title="My schedule" intro="Saving an event does not give you entry. Check each event for that.">
      <Problem message={change.error} />
      <Table query={items} rowKey={(i) => i.id} empty="Nothing saved yet. Add events from the Events page." columns={[
        { head: 'Event', cell: (i) => (i.status === 'published' ? <Link to={`/events/${i.id}`} className="underline underline-offset-4">{i.title}</Link> : `${i.title} (${words(i.status)})`) },
        { head: 'When', cell: (i) => span(i.from, i.to) }, { head: 'Venue', cell: (i) => i.venue ?? 'To be announced' },
        { head: 'Clashes', cell: (i) => (i.overlaps.length ? <span className="text-warn">Overlaps {i.overlaps.join(', ')}</span> : 'None') },
        { head: 'Remind me', cell: (i) => i.status === 'published' && (
          <select aria-label={`Reminder for ${i.title}`} value={i.remindMinutes ?? 30} className="min-h-9 rounded border border-line bg-panel px-2"
            onChange={(e) => void change.act('PUT', `/me/schedule/${i.id}`, { remindMinutes: Number(e.target.value) })}>
            {[10, 15, 30, 60, 120].map((m) => <option key={m} value={m}>{m} min before</option>)}
          </select>
        ) },
        { head: '', cell: (i) => <Button onClick={() => void change.act('DELETE', `/me/schedule/${i.id}`)}>Remove</Button> },
      ]} />
    </Page>
  );
}

export function QueuesPage() {
  const stalls = useGet<{ id: string; name: string; level: string | null; peopleWaiting: number | null; reportedAt: string | null; estimatedMinutes: number | null; menu: string[] }[]>('/queues');
  return (
    <Page title="Food queues" intro="Queue levels are reported by each stall. Waiting times are estimates, not measurements.">
      <Table query={stalls} rowKey={(s) => s.id} empty="No stalls are open." columns={[
        { head: 'Stall', cell: (s) => s.name }, { head: 'Selling', cell: (s) => s.menu.join(', ') },
        { head: 'Queue (reported by stall)', cell: (s) => (s.level ? `${s.level}${s.peopleWaiting === null ? '' : `, ${s.peopleWaiting} waiting`}` : 'No recent report') },
        { head: 'Reported', cell: (s) => (s.reportedAt ? when(s.reportedAt) : '') },
        { head: 'Estimated wait', cell: (s) => (s.estimatedMinutes === null ? 'Not enough data' : `About ${s.estimatedMinutes} min (estimate)`) },
      ]} />
    </Page>
  );
}

export function StayPage() {
  const stays = useGet<{ id: string; building: string; room: string; instructions: string | null; from: string; to: string; locationVerified: boolean; latitude: number | null; longitude: number | null }[]>('/me/stay');
  const invitations = useGet<{ id: string; category: string; event: string | null; days: string[]; needsAccommodation: boolean }[]>('/me/invitations');
  return (
    <Page title="My stay">
      <Problem message={stays.error?.message} />
      {!!invitations.data?.length && (
        <Block title="My invitation">
          <ul>{invitations.data.map((i) => <li key={i.id}>{categoryNames[i.category]}: {i.days.join(', ')}{i.event && `, and ${i.event}`}. <Link to="/passes" className="underline underline-offset-4">Passes</Link></li>)}</ul>
        </Block>
      )}
      {stays.data && !stays.data.length && <p className="text-muted">{invitations.data?.some((i) => i.needsAccommodation) ? 'Your accommodation is being arranged. You will be notified here.' : 'No accommodation has been allocated to you. Raise a help ticket if you expected one.'}</p>}
      {stays.data?.map((s) => (
        <Block key={s.id} title={`${s.building}, room ${s.room}`}>
          <p>{span(s.from, s.to)}</p>
          {s.instructions && <p className="mt-2 whitespace-pre-wrap">{s.instructions}</p>}
          {s.locationVerified && s.latitude !== null
            ? <p className="mt-2"><a className="underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${s.latitude}&mlon=${s.longitude}#map=19/${s.latitude}/${s.longitude}`}>Show on map</a></p>
            : <p className="mt-2 text-sm text-muted">Map directions are not available: this location has not been verified yet. Ask at the help desk.</p>}
        </Block>
      ))}
    </Page>
  );
}

export function RoomsPage() {
  return <Page title="Rooms" intro="Request a space for practice or a team meeting."><Requests team={{ kind: 'self' }} /></Page>;
}

export function NotificationsPage() {
  const list = useGet<{ id: string; title: string; body: string | null; link: string | null; at: string; read: boolean }[]>('/notifications');
  const change = useChange();
  return (
    <Page title="Notifications">
      <Problem message={change.error ?? list.error?.message} />
      {list.data?.some((n) => !n.read) && <Button onClick={() => void change.act('POST', '/notifications/read')}>Mark all as read</Button>}
      {list.data && !list.data.length && <p className="text-muted">Nothing yet.</p>}
      <ul className="space-y-3">
        {list.data?.map((n) => (
          <li key={n.id} className={`border-l-2 pl-4 ${n.read ? 'border-line text-muted' : 'border-ember'}`}>
            <p>{n.link ? <Link to={n.link} className="underline underline-offset-4">{n.title}</Link> : n.title}</p>
            {n.body && <p className="text-sm">{n.body}</p>}
            <p className="text-sm text-muted">{when(n.at)}</p>
          </li>
        ))}
      </ul>
    </Page>
  );
}
