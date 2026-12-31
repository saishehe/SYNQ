import { periods, type AlertRow, type SearchHit, type Snapshot } from '@atmos/contracts';
import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { Button, control } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Page } from '../../design/Page.tsx';
import { StatusDot } from '../../design/StatusDot.tsx';
import { request } from '../../lib/api.ts';
import { when } from '../../lib/format.ts';
import { useLiveState } from '../../lib/realtime.ts';
import { useGet } from '../admin/shared.ts';
import { InstanceTable, type Task, TaskTable } from '../work/shared.tsx';
import { Demo, Part, Rows, useFilters, type View, viewNames } from './parts.tsx';
import { AccommodationView, ControlzView, DopeView, DoraView, DoshView, DosmView, HelpdeskView, OverviewView, RegistrationView, TeamActivity, VendorsView } from './views.tsx';

const views = {
  overview: OverviewView, registration: RegistrationView, controlz: ControlzView, dosh: DoshView, dosm: DosmView, dora: DoraView, dope: DopeView,
  vendors: VendorsView, accommodation: AccommodationView, helpdesk: HelpdeskView,
};
/** Which running tasks belong with each view */
const tasksOf: Record<View, (t: Task) => boolean> = {
  overview: () => true, registration: (t) => t.area === 'Registration', vendors: (t) => t.area === 'Vendors', accommodation: (t) => t.area === 'Accommodation', helpdesk: (t) => t.subjectType === 'ticket',
  controlz: (t) => t.department === 'Controlz', dosh: (t) => t.department === 'DOSH', dosm: (t) => t.department === 'DOSM', dora: (t) => t.department === 'DoRA', dope: (t) => t.department === 'DoPE',
};
const alertLinks: Record<string, string> = {
  gate_congestion: '/admin/tools/gates', scan_conflict: '/admin/tools/gates', room_conflict: '/admin/tools/rooms', resource_shortage: '/admin/tools/equipment',
  low_stock: '/admin/vendors', failed_transactions: '/admin/tools/finance', ledger_mismatch: '/admin/tools/finance',
};
const alertLink = (a: AlertRow) => (a.entityType === 'workflow_instance' ? `/work/${a.entityId}` : alertLinks[a.kind] ?? '/work');
const severity = { critical: ['bad', 'Critical'], warning: ['warn', 'Warning'], info: ['idle', 'For information'] } as const;

export function CommandCentre() {
  const { view, period, demo, to, set } = useFilters();
  const path = `/command-centre/snapshot?period=${period}&demo=${demo}`;
  // Changes arrive as they happen. The timer covers what changes with the clock alone, such as a booking ending.
  const query = useQuery({ queryKey: [path], queryFn: () => request<Snapshot>('GET', path), placeholderData: keepPreviousData, refetchInterval: 30_000 });
  const live = useLiveState();
  const s = query.data;
  const Current = views[view];
  return (
    <Page title="Command Centre" intro={s && (
      <span role="status">
        {s.festDay && `${s.festDay}. `}Every figure as of {new Date(s.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}.{' '}
        {live === 'online' && !query.isError ? 'New activity appears by itself.' : <span className="text-warn">Not connected, so these figures may be out of date.</span>}
      </span>
    )}>
      <Search />
      <div className="space-y-4">
        <nav aria-label="Department" className="flex gap-2 overflow-x-auto pb-1">
          {Object.entries(viewNames).map(([key, name]) => (
            <Link key={key} to={to(key as View)} aria-current={view === key ? 'page' : undefined}
              className={`inline-flex min-h-11 shrink-0 items-center rounded border px-4 text-sm ${view === key ? 'border-ember text-ink' : 'border-line text-muted hover:border-muted hover:text-ink'}`}>{name}</Link>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
          <label className="flex items-center gap-3">Period
            <select value={period} onChange={(e) => set('period', e.target.value === 'today' ? null : e.target.value)} className="min-h-11 rounded border border-line bg-panel px-3">
              {Object.entries(periods).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-4" checked={demo === 'exclude'} onChange={(e) => set('demo', e.target.checked ? 'exclude' : null)} />Leave out demo data</label>
          {s?.demo === 'exclude' && <span className="text-muted">Demo data is left out, except in alerts and task lists.</span>}
        </div>
      </div>
      <Problem message={query.error?.message} />
      {!s && !query.isError && <p className="text-muted">Loading</p>}
      {s && (
        <div className="space-y-12" aria-busy={query.isPlaceholderData}>
          <Urgent s={s} />
          <Current s={s} to={to} />
          {!['overview', 'registration', 'vendors', 'accommodation', 'helpdesk'].includes(view) && <TeamActivity s={s} department={view} />}
          <Tasks view={view} />
          {view === 'overview' && <Part title="Running workflows"><InstanceTable status="running" names={false} /></Part>}
        </div>
      )}
    </Page>
  );
}

function Urgent({ s }: { s: Snapshot }) {
  const [all, setAll] = useState(false);
  const shown = all ? s.alerts : s.alerts.slice(0, 8);
  return (
    <>
      {!!s.emergency?.notices.length && (
        <Part title="Emergency announcements" demo={s.emergency.demo} link={['/admin/tools/announce', 'Announce or withdraw']}>
          <ul className="space-y-3">
            {s.emergency.notices.map((e) => (
              <li key={e.id} className="rounded border border-bad p-4">
                <p className="font-semibold">{e.title}<Demo is={e.isDemo} /></p>
                <p className="mt-1">{e.body}</p>
                <p className="mt-1 text-sm text-muted">{e.place && `${e.place}. `}Sent {when(e.at)}</p>
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Part title={s.alerts.length ? `Active alerts (${s.alerts.length})` : 'Active alerts'}>
        <div>
          <Rows of={shown} id={(a) => a.id} empty="Nothing needs attention right now." columns={[
            { head: 'Alert', cell: (a) => <Link to={alertLink(a)} className="underline underline-offset-4">{a.message}</Link> },
            { head: 'Severity', cell: (a) => <span className="inline-flex items-center gap-2 whitespace-nowrap"><StatusDot tone={severity[a.severity][0]} />{severity[a.severity][1]}</span> },
            { head: 'Since', cell: (a) => when(a.at) },
          ]} />
          {s.alerts.length > 8 && <Button className="mt-3" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${s.alerts.length}`}</Button>}
        </div>
      </Part>
    </>
  );
}

function Tasks({ view }: { view: View }) {
  const work = useGet<{ approvals: Task[]; overdue: Task[] }>('/command-centre/work');
  const part = (key: 'approvals' | 'overdue') => ({ ...work, data: work.data?.[key].filter(tasksOf[view]) }) as unknown as UseQueryResult<Task[]>;
  return (
    <>
      <Part title="Pending approvals"><TaskTable query={part('approvals')} empty="Nothing is waiting for approval." /></Part>
      <Part title="Overdue"><TaskTable query={part('overdue')} empty="Nothing is overdue." /></Part>
    </>
  );
}

function Search() {
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const hits = useQuery({ queryKey: [`/command-centre/search?q=${encodeURIComponent(q)}`], queryFn: () => request<SearchHit[]>('GET', `/command-centre/search?q=${encodeURIComponent(q)}`), enabled: q.length > 1 });
  const submit = (e: FormEvent) => { e.preventDefault(); setQ(typed.trim()); };
  return (
    <search>
      <form onSubmit={submit} className="flex max-w-xl gap-2">
        <input type="search" aria-label="Search every record" placeholder="Person, event, stall, order code, ticket number" value={typed} minLength={2} maxLength={80} required className={control}
          onChange={(e) => { setTyped(e.target.value); if (!e.target.value) setQ(''); }} />
        <Button type="submit" tone="main" className="min-h-11">Search</Button>
      </form>
      {q && (
        <div className="mt-4 max-w-3xl" aria-live="polite">
          <Problem message={hits.error?.message} />
          {hits.isPending && <p className="text-muted">Searching</p>}
          {hits.data && <Rows of={hits.data.map((h, i) => ({ ...h, i }))} id={(h) => String(h.i)} empty={`Nothing matches "${q}".`} columns={[
            { head: 'Record', cell: (h) => <span><Link to={h.link} className="underline underline-offset-4">{h.title}</Link><Demo is={h.isDemo} /></span> }, { head: 'Kind', cell: (h) => h.kind }, { head: 'Details', cell: (h) => h.detail },
          ]} />}
        </div>
      )}
    </search>
  );
}
