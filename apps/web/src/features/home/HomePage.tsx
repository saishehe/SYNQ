import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { request } from '../../lib/api.ts';
import { rupees, when } from '../../lib/format.ts';
import { useAuth } from '../auth/useAuth.ts';
import { workspacesFor } from '../../app/workspaces.ts';

interface Listed { id: string; title: string; from: string; to: string; venue: string | null; club: string | null; demo: boolean; performers: string[] }
interface Fest {
  days: { label: string; from: string; to: string }[];
  shows: Listed[]; events: Listed[];
  tickets: { name: string; onSale: boolean; pricePaise: number | null; proshows: boolean }[];
}

const action = 'inline-flex min-h-11 items-center border-b border-ember transition-colors hover:text-ember';

function Countdown({ days }: { days: Fest['days'] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const first = days[0];
  if (!first) return <p className="text-lg">Dates have not been announced yet.</p>;
  const current = days.find((d) => new Date(d.from).getTime() <= now && new Date(d.to).getTime() > now);
  if (current) return <p className="text-lg">On now: {current.label}, until {when(current.to)}.</p>;
  const next = days.find((d) => new Date(d.from).getTime() > now);
  if (!next) return <p className="text-lg">This year’s fest has ended. Thank you for coming.</p>;
  const left = Math.floor((new Date(next.from).getTime() - now) / 1000);
  const parts = [['days', Math.floor(left / 86_400)], ['hours', Math.floor(left / 3600) % 24], ['minutes', Math.floor(left / 60) % 60], ['seconds', left % 60]] as const;
  return (
    <div>
      <dl role="timer" aria-label={`Time until ${next.label}`} className="flex gap-6 sm:gap-10">
        {parts.map(([unit, n]) => (
          <div key={unit} className="flex flex-col-reverse">
            <dt className="mt-1 text-sm text-muted">{unit}</dt>
            <dd className="display text-4xl tabular-nums sm:text-6xl">{String(n).padStart(2, '0')}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-muted">{next === first ? 'Gates open' : `${next.label} starts`} {when(next.from)}</p>
    </div>
  );
}

function Listing({ title, items, empty }: { title: string; items: Listed[]; empty: string }) {
  return (
    <section>
      <h2 className="display text-3xl sm:text-4xl">{title}</h2>
      {items.length === 0 ? <p className="mt-4 text-muted">{empty}</p> : (
        <ul className="mt-6 border-t border-line">
          {items.map((e) => (
            <li key={e.id} className="grid gap-x-8 gap-y-1 border-b border-line py-5 sm:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <h3 className="text-xl font-semibold break-words">{e.performers.length ? e.performers.join(', ') : e.title}</h3>
                <p className="text-muted">{[e.performers.length > 0 && e.title, e.club, e.demo && 'Demo record'].filter(Boolean).join(' · ')}</p>
              </div>
              <p className="text-sm sm:text-right">{when(e.from)}<span className="block text-muted">{e.venue ?? 'Venue to be announced'}</span></p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function HomePage() {
  const { me } = useAuth();
  const fest = useQuery({ queryKey: ['/public/fest'], queryFn: () => request<Fest>('GET', '/public/fest'), refetchInterval: 60_000 });
  const f = fest.data;
  const mine = me ? workspacesFor(me)[0] : undefined;
  return (
    <div className="flex-1 pb-20">
      <section className="mb-10 flex min-h-[calc(100dvh-8rem)] flex-col justify-end gap-8 py-10">
        <h1 className="display text-[clamp(4.25rem,19.5vw,15rem)]">ATMOS</h1>
        <div className="flex flex-wrap items-end justify-between gap-8 border-t border-line pt-6">
          <div className="space-y-6">
            <p className="max-w-md text-lg leading-snug">The annual fest of BITS Pilani, Hyderabad Campus.</p>
            {f ? <Countdown days={f.days} /> : <p className="text-muted">{fest.error ? 'Fest details could not be loaded. They will appear when the connection is back.' : 'Loading fest details'}</p>}
          </div>
          <div className="flex gap-6">
            {mine ? <Link to={mine.home} className={action}>Open {mine.label}</Link> : me === null && (
              <>
                <Link to="/register" className={action}>Create an account</Link>
                <Link to="/login" className={action}>Sign in</Link>
              </>
            )}
          </div>
        </div>
      </section>
      {f && (
        <div className="space-y-20">
          <Listing title="Pro-shows" items={f.shows} empty="No artists announced yet." />
          <Listing title="Events" items={f.events} empty="No events published yet." />
          <section>
            <h2 className="display text-3xl sm:text-4xl">Getting in</h2>
            <div className="mt-6 grid gap-8 border-t border-line pt-6 sm:grid-cols-2">
              <div>
                <h3 className="text-xl font-semibold">Visitors</h3>
                <ul className="mt-3 space-y-3">
                  {f.tickets.map((t) => (
                    <li key={t.name} className="flex flex-wrap justify-between gap-x-6">
                      <span>{t.name}<span className="block text-sm text-muted">{t.proshows ? 'Campus, events and pro-shows' : 'Campus and events'}</span></span>
                      <span>{t.onSale && t.pricePaise !== null ? rupees(t.pricePaise) : 'Not on sale yet'}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-sm text-muted">Buy tickets with a guest account, for yourself or a group. Payments in this version are simulated.</p>
                {(!me || me.role === 'guest') && <Link to="/tickets" className={`mt-3 ${action}`}>Get tickets</Link>}
              </div>
              <div>
                <h3 className="text-xl font-semibold">BITS students</h3>
                <p className="mt-3 text-muted">You do not need a ticket for the campus. Create a student account, then activate each day’s pass on your phone.</p>
                <h3 className="mt-8 text-xl font-semibold">Finding your way</h3>
                <p className="mt-3 text-muted">Find venues, gates, food and medical help, and get walking directions.</p>
                <Link to="/map" className={`mt-3 ${action}`}>Open the campus map</Link>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
