import { categories } from '@atmos/contracts';
import { type MapLayers, nearestNode, placeByKey, toMap, walk, type Walk } from '@atmos/contracts/campus';
import { useMemo, useState } from 'react';
import { Button, Check, Field, Form, Range } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { span, times } from '../../lib/format.ts';
import { useChange } from '../admin/shared.ts';
import { categoryNames } from '../passes/shared.ts';
import { placeOptions } from './PlaceSelect.tsx';

export const HERE = 'here';
export interface Trip { route: Walk | null; from: string; to: string; gap: number; avoided: string[]; blocked: boolean }

/** Works on the device. A route kept for other passes is not used while it is kept. */
export function plan(from: string, to: string, here: string | null, d: MapLayers | undefined, at = Date.now()): Trip | null {
  const a = from === HERE ? here && { node: here, gap: 0 } : placeByKey.get(from), b = placeByKey.get(to);
  if (!a || !b) return null;
  const now = (d?.routes ?? []).filter((r) => Date.parse(r.from) <= at && Date.parse(r.to) > at);
  const mine = new Set(now.filter((r) => r.open).flatMap((r) => r.paths));
  const shut = now.filter((r) => !r.open);
  const closed = new Set(shut.flatMap((r) => r.paths).filter((p) => !mine.has(p)));
  const route = walk(a.node, b.node, closed, mine);
  const direct = shut.length ? walk(a.node, b.node) : null;
  const avoided = direct ? shut.filter((r) => r.paths.some((p) => closed.has(p) && direct.paths.includes(p))).map((r) => r.name) : [];
  return { route, from, to, gap: a.gap + b.gap, avoided, blocked: !route };
}

const select = 'min-h-10 w-full rounded border border-line bg-panel px-2';

export function Directions({ from, to, trip, data, onChange, onHere, onClose }: {
  from: string; to: string; trip: Trip | null; data: MapLayers | undefined; onChange: (from: string, to: string) => void; onHere: (node: string) => void; onClose: () => void;
}) {
  const [problem, setProblem] = useState('');
  const locate = () => {
    setProblem('');
    if (!('geolocation' in navigator)) return setProblem('This device cannot share its position. Choose a starting place.');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const near = nearestNode(toMap(coords.latitude, coords.longitude));
      if (near.metres > 150) return setProblem('You seem to be outside the campus. Choose a starting place.');
      onHere(near.node);
    }, () => setProblem('Your position is not available. Choose a starting place.'), { enableHighAccuracy: true, timeout: 10_000 });
  };
  const metres = trip?.route && Math.round((trip.route.metres + trip.gap) / 10) * 10;
  return (
    <section aria-label="Directions" className="space-y-3 rounded border border-line bg-ground/95 p-4 text-sm">
      <div className="flex items-center justify-between"><h2 className="font-semibold">Directions</h2><button type="button" aria-label="Close directions" onClick={onClose} className="-m-1 size-9 text-lg text-muted hover:text-ink">×</button></div>
      <div><label htmlFor="walk-from" className="mb-1 block text-muted">From</label>
        <select id="walk-from" value={from} onChange={(e) => (e.target.value === HERE ? locate() : onChange(e.target.value, to))} className={select}>
          <option value="">Choose a starting place</option><option value={HERE}>My position</option>
          {placeOptions.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
        </select>
      </div>
      <div><label htmlFor="walk-to" className="mb-1 block text-muted">To</label>
        <select id="walk-to" value={to} onChange={(e) => onChange(from, e.target.value)} className={select}>
          <option value="">Choose where to go</option>
          {to && !placeOptions.some(([k]) => k === to) && <option value={to}>{placeByKey.get(to)?.name}</option>}
          {placeOptions.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
        </select>
      </div>
      <Problem message={problem} />
      <div role="status" className="space-y-1">
        {trip?.route && <p className="text-base font-semibold">About {metres} m, {Math.max(1, Math.round(metres! / 75))} min on foot</p>}
        {trip?.route && <p className="text-muted">The time is an estimate.{trip.gap > 15 && ` The last ${Math.round(trip.gap)} m or so is not on a mapped path.`}{trip.route.steps && ' This way includes steps.'} Step-free routes have not been confirmed.</p>}
        {trip?.blocked && <p className="text-warn">There is no open way now{trip.avoided.length > 0 && `: ${trip.avoided.join(', ')} is kept for other passes`}. Ask a volunteer or guard.</p>}
        {trip && !trip.blocked && trip.avoided.length > 0 && <p className="text-warn">Goes around {trip.avoided.join(', ')}, which is kept for other passes now.</p>}
      </div>
      {data?.mayReserveRoutes && trip?.route && <Reserve trip={trip} />}
    </section>
  );
}

/** DOSH keeps the route on the screen for some passes, such as Gold during a pro-show. */
function Reserve({ trip }: { trip: Trip }) {
  const change = useChange();
  const [done, setDone] = useState(false);
  return (
    <details className="border-t border-line pt-3" onToggle={() => setDone(false)}>
      <summary className="cursor-pointer font-semibold">Keep this route for certain passes</summary>
      <p className="my-2 text-muted">While it is kept, everyone else is guided around it. ATMOS cannot stop anyone walking there, so place guards or signs too.</p>
      {done ? <p role="status" className="text-good">Saved. People see it on the map now.</p> : (
        <Form submit="Keep this route" onSubmit={async (v, form) => {
          await change.run('POST', '/map/routes', { name: v.name ?? '', categories: form.getAll('categories'), paths: trip.route!.paths, ...times(v) });
          setDone(true);
        }}>
          <Field label="Route name" name="name" />
          <fieldset className="flex flex-wrap gap-x-4"><legend className="text-muted">Who may use it</legend>{categories.map((c) => <Check key={c} label={categoryNames[c]!} name="categories" value={c} />)}</fieldset>
          <Range />
        </Form>
      )}
    </details>
  );
}

export function KeptRoutes({ data }: { data: MapLayers | undefined }) {
  const change = useChange();
  const list = useMemo(() => data?.routes ?? [], [data]);
  if (!list.length) return null;
  return (
    <div className="border-t border-line pt-2">
      <h3 className="font-semibold">Kept routes</h3>
      <Problem message={change.error} />
      <ul className="space-y-2">{list.map((r) => (
        <li key={r.id}>{r.name}: <span className={r.open ? 'text-good' : 'text-bad'}>{r.open ? 'you may use it' : 'not for you'}</span>
          <span className="block text-muted">For {r.categories.map((c) => categoryNames[c]).join(', ')}. {span(r.from, r.to)}</span>
          {data?.mayReserveRoutes && <Button className="mt-1" onClick={() => { if (window.confirm(`Open ${r.name} to everyone now?`)) void change.act('DELETE', `/map/routes/${r.id}`); }}>Open to everyone</Button>}
        </li>
      ))}</ul>
    </div>
  );
}
