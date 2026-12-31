import type { Snapshot } from '@atmos/contracts';
import { Link } from 'react-router';
import { rupees, span, when, words } from '../../lib/format.ts';
import { roleNames } from '../admin/shared.ts';
import { categoryNames } from '../passes/shared.ts';
import { Chart, clock, Demo, during, n, Part, Rows, Tiles, type useFilters } from './parts.tsx';

type Props = { s: Snapshot; to: ReturnType<typeof useFilters>['to'] };
const tool = (name: string) => `/admin/tools/${name}`;
const count = (value: number) => value.toLocaleString('en-IN');
const Bad = ({ when: bad, children }: { when: boolean; children: React.ReactNode }) => <span className={bad ? 'text-bad' : ''}>{children}</span>;
const crowds: Record<string, string> = { low: 'Low', moderate: 'Moderate', high: 'High' };

/** One line for each part of the fest. Parts this person may not see are not sent, so they do not appear. */
export function OverviewView({ s, to }: Props) {
  const { people, tickets, proshows, wallet, sales, gates, events, rooms, equipment, work, help, stay } = s;
  const time = during[s.period];
  const claims = proshows?.shows.reduce((t, x) => t + x.claimed, 0) ?? 0;
  const demo = ([[people, 'accounts'], [tickets, 'tickets'], [proshows, 'pro-show places'], [wallet, 'wallets'], [sales, 'stall orders'], [gates, 'scans'], [events, 'events'], [rooms, 'rooms and bookings'],
    [equipment, 'equipment'], [work, 'workflows'], [help, 'help tickets'], [stay, 'guest rooms']] as const).filter(([p]) => p?.demo).map(([p, name]) => `${name} (${p!.demo})`);
  return (
    <>
      <section aria-label="Key figures">
        {demo.length > 0 && <p className="mb-3 text-sm text-warn">These figures include demo records: {demo.join(', ')}.</p>}
        <Tiles items={[
          people && { label: 'Students registered', value: count(people.students), detail: `${count(people.newStudents)} ${time}`, to: to('registration') },
          people && { label: 'External guests', value: count(people.guests), detail: `${count(people.newGuests)} ${time}`, to: to('registration') },
          ...(tickets?.types ?? []).map((t) => ({ label: `${t.name} tickets sold`, value: count(t.sold), detail: t.remaining === null ? 'Quantity not set yet' : `${count(t.remaining)} left`, to: to('dope') })),
          proshows && { label: 'Pro-show passes claimed', value: count(claims), detail: `by students, across ${n(proshows.shows.length, 'show')}`, to: to('dope') },
          wallet && { label: 'Held in wallets', value: rupees(wallet.circulationPaise), detail: `${rupees(wallet.cashPaise + wallet.swdPaise)} added ${time}`, to: to('dosm') },
          sales && { label: 'Stall sales', value: rupees(sales.revenuePaise), detail: `${n(sales.orders, 'order')} ${time}`, to: to('vendors') },
          gates && { label: 'Entries', value: count(gates.entries), detail: `${time}, ${count(gates.refused)} refused`, to: to('dosh') },
          events && { label: 'Events on now', value: count(events.active.length), detail: `${events.upcoming.length === 20 ? 'At least 20' : events.upcoming.length} coming up`, to: to('dora') },
          rooms && { label: 'Rooms in use', value: `${rooms.inUse} of ${rooms.total}`, detail: `${n(rooms.requested, 'request')} waiting`, to: to('controlz') },
          equipment && { label: 'Equipment available', value: `${count(equipment.available)} of ${count(equipment.units)}`, detail: `${n(equipment.low.length, 'item')} low`, to: to('controlz') },
          work && { label: 'Waiting for approval', value: count(work.approvals), detail: <Bad when={work.overdue > 0}>{n(work.overdue, 'task')} overdue</Bad>, to: '/work' },
          help && { label: 'Unresolved help tickets', value: count(help.unresolved), detail: <Bad when={help.urgent > 0}>{help.urgent} urgent</Bad>, to: to('helpdesk') },
          stay && { label: 'Guest beds taken', value: `${stay.occupied} of ${stay.places}`, detail: `${n(stay.waiting, 'guest')} without a room`, to: to('accommodation') },
        ]} />
      </section>
      <CampusNow s={s} to={to} />
      <div className="grid gap-10 lg:grid-cols-2">
        {gates && <Footfall s={s} />}
        {sales && <SalesChart s={s} />}
      </div>
      {events && <Upcoming s={s} />}
      <TeamActivity s={s} />
    </>
  );
}

function CampusNow({ s, to }: Props) {
  const busy = s.rooms?.rooms.filter((r) => r.usedBy) ?? [];
  return (
    <Part title="Campus now" note="Places are listed by the names entered in ATMOS.">
      <p><Link to="/map" className="underline underline-offset-4">See them on the campus map</Link></p>
      {s.gates && <div><Head text="Gates" to={to('dosh')} /><GateTable s={s} /></div>}
      {s.stalls && <div><Head text="Stalls" to={to('vendors')} /><StallTable s={s} /></div>}
      {s.rooms && (
        <div><Head text="Rooms and venues in use" to={to('controlz')} />
          <Rows of={busy} id={(r) => r.id} empty={s.rooms.total ? `None of the ${n(s.rooms.total, 'room')} is in use.` : 'No rooms have been added yet.'} columns={[
            { head: 'Place', cell: (r) => <span>{r.name}<Demo is={r.isDemo} /></span> }, { head: 'Used by', cell: (r) => r.usedBy }, { head: 'Until', cell: (r) => when(r.until) },
          ]} />
        </div>
      )}
      {s.events && (
        <div><Head text="Events on now" to={to('dora')} />
          <Rows of={s.events.active} id={(e) => e.id} empty="No event is on right now." columns={[
            { head: 'Event', cell: (e) => <EventLink e={e} /> }, { head: 'Venue', cell: (e) => e.venue ?? 'Not set' }, { head: 'Ends', cell: (e) => when(e.to) },
          ]} />
        </div>
      )}
    </Part>
  );
}
const Head = ({ text, to }: { text: string; to: string }) => <h3 className="mb-2"><Link to={to} className="underline underline-offset-4">{text}</Link></h3>;
const EventLink = ({ e }: { e: { id: string; title: string; isDemo: boolean } }) => <span><Link to={`/events/${e.id}`} className="underline underline-offset-4">{e.title}</Link><Demo is={e.isDemo} /></span>;

const GateTable = ({ s }: { s: Snapshot }) => (
  <Rows of={s.gates?.gates ?? []} id={(g) => g.id} empty="No gates have been added yet." columns={[
    { head: 'Gate', cell: (g) => <span>{g.name}<Demo is={g.isDemo} /></span> },
    { head: 'Status', cell: (g) => (g.status === 'open' ? 'Open' : 'Closed') },
    { head: 'Entries', cell: (g) => `${count(g.entries)} ${during[s.period]}` },
    { head: 'Last hour', cell: (g) => count(g.lastHour) },
    { head: 'Scans a minute', cell: (g) => <Bad when={g.limit !== null && g.perMinute >= g.limit}>{g.perMinute}{g.limit !== null && ` (limit ${g.limit})`}</Bad> },
    { head: 'Crowd', cell: (g) => (g.crowd ? <Bad when={g.crowd === 'high'}>{crowds[g.crowd]}, {clock(g.crowdAt!)}</Bad> : 'No report') },
    { head: 'Guards now', cell: (g) => <Bad when={g.status === 'open' && g.guards === 0}>{g.guards}</Bad> },
  ]} />
);
const StallTable = ({ s }: { s: Snapshot }) => (
  <Rows of={s.stalls?.stalls ?? []} id={(v) => v.id} empty="No stalls have been added yet." columns={[
    { head: 'Stall', cell: (v) => <span>{v.name}<Demo is={v.isDemo} /></span> }, { head: 'Status', cell: (v) => (v.status === 'active' ? 'Open for payments' : 'Paused') },
    { head: 'Queue', cell: (v) => (v.queue ? <Bad when={v.queue === 'high'}>{crowds[v.queue]}, {clock(v.queueAt!)}</Bad> : 'No report') },
    { head: 'Orders to prepare', cell: (v) => v.toPrepare }, { head: 'Items running low', cell: (v) => <Bad when={v.lowItems > 0}>{v.lowItems}</Bad> },
  ]} />
);
const Footfall = ({ s }: { s: Snapshot }) => <Part title="Footfall" demo={s.gates!.demo}><Chart title="Entries at every gate" points={s.gates!.footfall} snap={s} format={(v) => n(v, 'entry', 'entries')} empty="No entries in this period." /></Part>;
const SalesChart = ({ s }: { s: Snapshot }) => <Part title="Stall sales" demo={s.sales!.demo}><Chart title="Sales at every stall" points={s.sales!.byTime} snap={s} format={rupees} counted={['order', 'orders']} empty="No sales in this period." /></Part>;

function Upcoming({ s, kinds }: { s: Snapshot; kinds?: string[] }) {
  const list = s.events!.upcoming.filter((e) => !kinds || kinds.includes(e.kind));
  return (
    <Part title="Coming up" demo={list.filter((e) => e.isDemo).length}>
      <Rows of={list} id={(e) => e.id} empty="No published events are coming up." columns={[
        { head: 'Event', cell: (e) => <EventLink e={e} /> }, { head: 'By', cell: (e) => e.organiser }, { head: 'Venue', cell: (e) => e.venue ?? 'Not set' }, { head: 'When', cell: (e) => span(e.from, e.to) },
      ]} />
    </Part>
  );
}

export function TeamActivity({ s, department }: { s: Snapshot; department?: string }) {
  if (!s.work) return null;
  return (
    <Part title={department ? 'Work' : 'Work by department'} demo={s.work.demo} link={['/work', 'All tasks']}>
      <Rows of={s.work.teams.filter((t) => !department || t.department === department)} id={(t) => t.team} empty="No open tasks, and none finished in this period." columns={[
        { head: 'Team', cell: (t) => t.team }, { head: 'Open', cell: (t) => t.open }, { head: 'Approvals', cell: (t) => t.approvals },
        { head: 'Overdue', cell: (t) => <Bad when={t.overdue > 0}>{t.overdue}</Bad> }, { head: 'Escalated', cell: (t) => <Bad when={t.escalated > 0}>{t.escalated}</Bad> },
        { head: `Finished ${during[s.period]}`, cell: (t) => t.done },
      ]} />
    </Part>
  );
}

export function RegistrationView({ s }: Props) {
  const p = s.people;
  if (!p) return null;
  const time = during[s.period];
  return (
    <Part title="Registrations and guests" demo={p.demo} link={['/admin/people', 'All accounts']}>
      <Tiles items={[
        { label: 'Students registered', value: count(p.students), detail: `${count(p.newStudents)} ${time}`, to: '/admin/people?role=student' },
        { label: 'External guests', value: count(p.guests), detail: `${count(p.newGuests)} ${time}`, to: '/admin/people?role=guest' },
        { label: 'Invitations not yet accepted', value: count(p.invitationsWaiting), to: '/admin/invitations' },
        { label: 'Suspended accounts', value: count(p.suspended), detail: 'students and guests', to: '/admin/people' },
      ]} />
      <Chart title="New accounts" points={p.registrations} snap={s} format={(v) => n(v, 'account')} empty="Nobody registered in this period." />
      <Rows of={p.guestKinds} id={(k) => k.category} empty="No guests yet." columns={[{ head: 'Kind of guest', cell: (k) => categoryNames[k.category] ?? k.category }, { head: roleNames.guest + 's', cell: (k) => count(k.count) }]} />
      <p className="text-sm text-muted">{n(p.openGroups, 'group or school booking is', 'group or school bookings are')} still open.</p>
    </Part>
  );
}

export function ControlzView({ s }: Props) {
  const { rooms: r, equipment: e } = s;
  return (
    <>
      {r && (
        <Part title="Rooms and venues" demo={r.demo} link={[tool('rooms'), 'Manage rooms']}>
          <Tiles items={[
            { label: 'In use now', value: `${r.inUse} of ${r.total}`, to: tool('rooms') }, { label: 'Requests waiting', value: r.requested, to: tool('rooms') },
            { label: 'Rooms with clashing requests', value: <Bad when={r.clashes > 0}>{r.clashes}</Bad>, to: tool('rooms') },
          ]} />
          <Rows of={r.rooms} id={(x) => x.id} empty="No rooms have been added yet." columns={[
            { head: 'Place', cell: (x) => <span>{x.name}<Demo is={x.isDemo} /></span> }, { head: 'Now', cell: (x) => (x.usedBy ? `${x.usedBy}, until ${when(x.until)}` : 'Free') }, { head: 'Next booking', cell: (x) => (x.next ? when(x.next) : 'None') },
          ]} />
          <Chart title="Booking requests made" points={r.bookings} snap={s} format={(v) => n(v, 'request')} empty="No room was requested in this period." />
        </Part>
      )}
      {e && (
        <Part title="Equipment" demo={e.demo} link={[tool('equipment'), 'Manage equipment']}>
          <Tiles items={[
            { label: 'Available now', value: `${count(e.available)} of ${count(e.units)}`, detail: n(e.items, 'kind of item', 'kinds of item'), to: tool('equipment') },
            { label: 'Reserved or out now', value: count(e.out), detail: <Bad when={e.overdue > 0}>{e.overdue} overdue</Bad>, to: tool('equipment') },
            { label: 'Requests waiting', value: e.requested, to: tool('equipment') }, { label: 'Damaged or missing', value: e.unusable, to: tool('equipment') },
          ]} />
          <Rows of={e.low} id={(x) => x.id} empty="Nothing is running low." columns={[
            { head: 'Running low', cell: (x) => <span>{x.name}<Demo is={x.isDemo} /></span> }, { head: 'Available', cell: (x) => `${x.available} of ${x.total}` }, { head: 'Warn at', cell: (x) => x.threshold },
          ]} />
        </Part>
      )}
    </>
  );
}

export function DoshView({ s }: Props) {
  const g = s.gates;
  if (!g) return null;
  const time = during[s.period];
  return (
    <Part title="Gates and entry" demo={g.demo} link={[tool('gates'), 'Manage gates']}
      note="Entries are counted as they are scanned. ATMOS does not record people leaving, so it cannot say how many are on campus now.">
      <Tiles items={[
        { label: 'Entries', value: count(g.entries), detail: `${n(g.people, 'different person', 'different people')} ${time}`, to: tool('gates') },
        { label: 'Refused', value: count(g.refused), detail: time, to: tool('gates') },
        { label: 'Entries to review', value: <Bad when={g.toReview > 0}>{g.toReview}</Bad>, detail: `${count(g.offline)} admitted offline ${time}`, to: tool('gates') },
        { label: 'Guards on shift', value: g.guardsOnShift, detail: 'now', to: tool('gates') },
      ]} />
      <GateTable s={s} />
      <Chart title="Footfall" points={g.footfall} snap={s} format={(v) => n(v, 'entry', 'entries')} empty="No entries in this period." />
      <div className="grid gap-8 lg:grid-cols-2">
        <Rows of={g.byCategory} id={(c) => c.category} empty="No entries in this period." columns={[{ head: 'Pass', cell: (c) => categoryNames[c.category] ?? c.category }, { head: 'Entries', cell: (c) => count(c.count) }]} />
        <Rows of={g.refusals} id={(r) => r.reason} empty="Nobody was refused in this period." columns={[{ head: 'Refused because', cell: (r) => <span className="inline-block first-letter:uppercase">{words(r.reason)}</span> }, { head: 'Scans', cell: (r) => count(r.count) }]} />
      </div>
    </Part>
  );
}

export function DosmView({ s }: Props) {
  const w = s.wallet;
  if (!w) return null;
  const time = during[s.period];
  return (
    <Part title="Wallets" demo={w.demo} link={[tool('finance'), 'Payments and ledger']} note="Payments and SWD deductions are simulated. No real money moves.">
      <Tiles items={[
        { label: 'Held in wallets', value: rupees(w.circulationPaise), detail: `${count(w.funded)} of ${n(w.wallets, 'wallet')} with money`, to: tool('finance') },
        { label: 'Cash refills', value: rupees(w.cashPaise), detail: time, to: tool('finance') }, { label: 'SWD refills', value: rupees(w.swdPaise), detail: time, to: tool('finance') },
        { label: 'Spent at stalls', value: rupees(w.spentPaise), detail: time, to: tool('finance') }, { label: 'Refunded to wallets', value: rupees(w.refundedPaise), detail: time, to: tool('finance') },
        { label: 'Wallet transactions', value: count(w.transactions), detail: w.correctedPaise ? `${rupees(w.correctedPaise)} of refills taken back` : time, to: tool('finance') },
        { label: 'Cash not credited', value: <Bad when={w.uncredited > 0}>{rupees(w.uncreditedPaise)}</Bad>, detail: n(w.uncredited, 'refill'), to: tool('finance') },
        { label: 'Refunds to decide', value: w.refundsWaiting, detail: `${n(w.openShifts, 'cash shift')} open`, to: tool('finance') },
      ]} />
      <div className="grid gap-10 lg:grid-cols-2">
        <Chart title="Refills" points={w.refills} snap={s} format={rupees} counted={['refill', 'refills']} empty="No refills in this period." />
        <Chart title="Spending" points={w.spending} snap={s} format={rupees} counted={['payment', 'payments']} empty="No spending in this period." />
      </div>
    </Part>
  );
}

function Statuses({ s, kinds }: { s: Snapshot; kinds: string[] }) {
  const list = s.events!.byStatus.filter((x) => kinds.includes(x.kind));
  return <Rows of={list} id={(x) => x.kind + x.status} empty="No events yet." columns={[
    { head: 'Kind', cell: (x) => <span className="inline-block first-letter:uppercase">{x.kind === 'proshow' ? 'Pro-show' : x.kind}</span> }, { head: 'Status', cell: (x) => <span className="inline-block first-letter:uppercase">{words(x.status)}</span> }, { head: 'Events', cell: (x) => x.count },
  ]} />;
}
function Attendance({ s }: { s: Snapshot }) {
  return (
    <Part title="Interest and attendance" demo={s.events!.attendance.filter((e) => e.isDemo).length} note="Only pro-show passes are scanned for a particular event. For other events, ATMOS knows who saved them but not who came.">
      <Rows of={s.events!.attendance} id={(e) => e.id} empty="No events in this period." columns={[
        { head: 'Event', cell: (e) => <EventLink e={e} /> }, { head: 'Starts', cell: (e) => when(e.from) }, { head: 'Saved by', cell: (e) => count(e.saved) }, { head: 'Admitted', cell: (e) => (e.admitted === null ? 'Not measured' : count(e.admitted)) },
      ]} />
    </Part>
  );
}
export function DoraView({ s }: Props) {
  if (!s.events) return null;
  return (
    <>
      <Part title="Events" demo={s.events.demo} link={[tool('review'), 'Review cultural events']}>
        <Rows of={s.events.active} id={(e) => e.id} empty="No event is on right now." columns={[
          { head: 'On now', cell: (e) => <EventLink e={e} /> }, { head: 'By', cell: (e) => e.organiser }, { head: 'Venue', cell: (e) => e.venue ?? 'Not set' }, { head: 'Ends', cell: (e) => when(e.to) },
        ]} />
        <Statuses s={s} kinds={['general', 'cultural']} />
      </Part>
      <Upcoming s={s} kinds={['general', 'cultural']} />
      <Attendance s={s} />
    </>
  );
}

export function DopeView({ s }: Props) {
  const { tickets: t, proshows: p } = s;
  return (
    <>
      {t && (
        <Part title="Tickets" demo={t.demo} link={[tool('tickets'), 'Prices, quantities and sales']} note="Ticket payments are simulated.">
          <Rows of={t.types} id={(x) => x.key} empty="No ticket types." columns={[
            { head: 'Ticket', cell: (x) => <span>{x.name}<span className="block text-muted">{x.onSale ? `On sale at ${rupees(x.pricePaise!)}` : 'Not on sale'}</span></span> },
            { head: 'Sold', cell: (x) => count(x.sold) }, { head: `Sold ${during[s.period]}`, cell: (x) => count(x.soldInPeriod) }, { head: 'Being paid for', cell: (x) => count(x.reserved) },
            { head: 'Left', cell: (x) => (x.remaining === null ? 'Quantity not set' : count(x.remaining)) }, { head: 'Refunded', cell: (x) => count(x.refunded) }, { head: 'Income', cell: (x) => rupees(x.revenuePaise) },
          ]} />
        </Part>
      )}
      {p && (
        <Part title="Pro-show places" demo={p.demo} link={[tool('proshows'), 'Manage pro-shows']}>
          <Rows of={p.shows} id={(x) => x.id} empty="No pro-show has places set yet." columns={[
            { head: 'Show', cell: (x) => <span>{x.title}<Demo is={x.isDemo} /><span className="block text-muted">{when(x.from)}</span></span> }, { head: 'Status', cell: (x) => <span className="inline-block first-letter:uppercase">{words(x.status)}</span> },
            { head: 'Claimed by students', cell: (x) => `${count(x.claimed)} of ${count(x.studentQuota)}` }, { head: `Claimed ${during[s.period]}`, cell: (x) => count(x.claimedInPeriod) }, { head: 'Held for Gold', cell: (x) => `${count(x.goldReserved)} of ${count(x.goldQuota)}` },
          ]} />
        </Part>
      )}
      {s.events && <><Upcoming s={s} kinds={['proshow']} /><Attendance s={{ ...s, events: { ...s.events, attendance: s.events.attendance.filter((e) => e.admitted !== null) } }} /></>}
    </>
  );
}

export function VendorsView({ s }: Props) {
  const { sales, stalls } = s;
  const time = during[s.period];
  return (
    <>
      {sales && (
        <Part title="Sales" demo={sales.demo} link={[tool('finance'), 'Payments and ledger']} note="Counted by when the order was paid. Orders refunded since are left out of sales.">
          <Tiles items={[
            { label: 'Sales', value: rupees(sales.revenuePaise), detail: time, to: tool('finance') }, { label: 'Orders', value: count(sales.orders), detail: time, to: tool('finance') },
            { label: 'Refunded', value: rupees(sales.refundedPaise), detail: n(sales.refunds, 'order'), to: tool('finance') },
          ]} />
          <Chart title="Sales over time" points={sales.byTime} snap={s} format={rupees} counted={['order', 'orders']} empty="No sales in this period." />
          <Rows of={sales.stalls} id={(v) => v.id} empty="No sales in this period." columns={[
            { head: 'Stall', cell: (v) => <span>{v.name}<Demo is={v.isDemo} /></span> }, { head: 'Orders', cell: (v) => count(v.orders) }, { head: 'Sales', cell: (v) => rupees(v.revenuePaise) }, { head: 'Refunded', cell: (v) => rupees(v.refundedPaise) },
          ]} />
        </Part>
      )}
      {stalls && <Part title="Stalls now" demo={stalls.demo} link={['/admin/vendors', 'Manage stalls']}><StallTable s={s} /></Part>}
    </>
  );
}

export function AccommodationView({ s }: Props) {
  const a = s.stay;
  if (!a) return null;
  const link = '/admin/accommodation';
  return (
    <Part title="Accommodation" demo={a.demo} link={[link, 'Manage accommodation']}>
      <Tiles items={[
        { label: 'Beds taken now', value: `${a.occupied} of ${a.places}`, to: link }, { label: 'Free now', value: a.places - a.occupied, to: link },
        { label: 'Stays still to begin', value: a.arriving, to: link }, { label: 'Guests who need a room', value: <Bad when={a.waiting > 0}>{a.waiting}</Bad>, detail: 'and have none yet', to: link },
      ]} />
      <Rows of={a.buildings} id={(b) => b.name} empty="No guest rooms have been added yet." columns={[
        { head: 'Building', cell: (b) => <span>{b.name}<Demo is={b.isDemo} /></span> }, { head: 'Rooms', cell: (b) => b.rooms }, { head: 'Beds taken', cell: (b) => `${b.occupied} of ${b.places}` },
      ]} />
    </Part>
  );
}

export function HelpdeskView({ s }: Props) {
  const h = s.help;
  if (!h) return null;
  const time = during[s.period];
  return (
    <Part title="Help tickets" demo={h.demo} link={['/help/queue', 'Help queue']}>
      <Tiles items={[
        { label: 'Unresolved', value: count(h.unresolved), detail: <Bad when={h.urgent > 0}>{h.urgent} urgent</Bad>, to: '/help/queue' }, { label: 'Nobody assigned', value: count(h.unassigned), to: '/help/queue' },
        { label: 'Raised', value: count(h.opened), detail: time, to: '/help/queue' },
        { label: 'Resolved', value: count(h.resolved), detail: h.averageHours === null ? time : `${time}, after ${n(h.averageHours, 'hour')} on average`, to: '/help/queue' },
      ]} />
      <Rows of={h.oldest} id={(t) => t.id} empty="No unresolved tickets." columns={[
        { head: 'Ticket', cell: (t) => <span><Link to={`/help/${t.id}`} className="underline underline-offset-4">#{t.number}</Link><Demo is={t.isDemo} /></span> }, { head: 'About', cell: (t) => <span className="inline-block first-letter:uppercase">{words(t.category)}</span> },
        { head: 'With', cell: (t) => t.area }, { head: 'Priority', cell: (t) => <span className={`inline-block first-letter:uppercase ${t.priority === 'urgent' ? 'text-bad' : ''}`}>{t.priority}</span> },
        { head: 'Status', cell: (t) => <span className="inline-block first-letter:uppercase">{words(t.status)}</span> }, { head: 'Raised', cell: (t) => when(t.at) },
      ]} />
      <Rows of={h.byArea} id={(x) => x.area} empty="No area has unresolved tickets." columns={[{ head: 'Area', cell: (x) => x.area }, { head: 'Unresolved', cell: (x) => x.count }, { head: 'Urgent', cell: (x) => <Bad when={x.urgent > 0}>{x.urgent}</Bad> }]} />
    </Part>
  );
}
