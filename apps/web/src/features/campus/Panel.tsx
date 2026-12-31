import { campus, type MapLayers, placeByKey } from '@atmos/contracts/campus';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../design/Form.tsx';
import { span, when } from '../../lib/format.ts';
import { categoryNames } from '../passes/shared.ts';
import { kindNames } from './model.ts';

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="border-t border-line pt-3"><h3 className="mb-1 font-semibold">{title}</h3>{children}</section>;
const Demo = ({ is }: { is: boolean }) => (is ? <span className="ml-2 text-xs text-warn">demo</span> : null);

/** What ATMOS knows about one place. Each part appears only if the server sent it for this person. */
export function PlacePanel({ place: key, data: d, signedIn, onClose, onSelect, onFrom, onTo }: {
  place: string; data: MapLayers | undefined; signedIn: boolean; onClose: () => void; onSelect: (key: string) => void; onFrom: () => void; onTo: () => void;
}) {
  const p = placeByKey.get(key);
  if (!p) return null;
  const within = campus.places.filter((x) => x.inside === key && x.named);
  const keys = new Set([key, ...within.map((x) => x.key)]);
  const here = <T extends { place: string | null }>(list: T[] | undefined) => list?.filter((i) => i.place && keys.has(i.place)) ?? [];
  const [events, stalls, gates, rooms, items, beds, stay] = [here(d?.events), here(d?.food), here(d?.gates), here(d?.rooms), here(d?.resources), here(d?.accommodation), here(d?.stay)];
  const host = p.inside ?? p.beside;
  const drawn = p.key[0] === 'B' || p.kind === 'academic' || p.kind === 'hostel';
  return (
    <aside aria-label={p.name} className="space-y-3 rounded border border-line bg-ground p-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="display text-xl">{p.name}</h2>
          <p className="mt-1 text-muted">{kindNames[p.kind]}{host && (
            <> {p.inside ? 'in' : 'beside'} <button type="button" className="underline underline-offset-4" onClick={() => onSelect(host)}>{placeByKey.get(host)!.name}</button></>
          )}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="-mr-1 -mt-1 size-9 shrink-0 text-lg text-muted hover:text-ink">×</button>
      </div>
      <div className="flex flex-wrap gap-2"><Button tone="main" onClick={onTo}>Directions to here</Button><Button onClick={onFrom}>Start from here</Button></div>
      {p.note && <p>{p.note}</p>}
      {p.services && <Part title="During the fest"><ul>{p.services.map((s) => <li key={s}>{s}</li>)}</ul></Part>}
      {stay.length > 0 && <Part title="Your stay">{stay.map((s) => <p key={s.id}>Room {s.room}, {span(s.from, s.to)}</p>)}</Part>}
      {events.length > 0 && (
        <Part title="Events">
          <ul className="space-y-2">{events.map((e) => (
            <li key={e.id}>
              {signedIn ? <Link to={`/events/${e.id}`} className="underline underline-offset-4">{e.title}</Link> : e.title}<Demo is={e.isDemo} />
              <span className={`block ${e.live ? 'text-ember' : 'text-muted'}`}>{e.live ? `On now, until ${when(e.to)}` : span(e.from, e.to)}</span>
              {e.performers.length > 0 && <span className="block text-muted">{e.performers.join(', ')}</span>}
              {e.gates.map((g) => <span key={`${g.name}${g.from}`} className="block text-muted">Enter at {g.name}, {span(g.from, g.to)}</span>)}
            </li>
          ))}</ul>
        </Part>
      )}
      {stalls.length > 0 && (
        <Part title="Food stalls">
          <ul className="space-y-2">{stalls.map((s) => (
            <li key={s.id}>{s.name}<Demo is={s.isDemo} />
              {s.menu.length > 0 && <span className="block text-muted">{s.menu.join(', ')}</span>}
              <span className="block text-muted">{s.level ? `Queue ${s.level}, reported ${when(s.reportedAt)}` : 'No recent queue report'}</span>
            </li>
          ))}</ul>
        </Part>
      )}
      {gates.length > 0 && (
        <Part title="Fest gates">
          <ul className="space-y-2">{gates.map((g) => {
            const s = d?.security?.find((x) => x.gateId === g.id);
            return (
              <li key={g.id}>{g.name}: <span className={g.status === 'open' ? 'text-good' : 'text-bad'}>{g.status}</span>
                <span className="block text-muted">For {g.categories.map((c) => categoryNames[c]).join(', ')}</span>
                <span className="block text-muted">{g.level ? `Crowd ${g.level} (${g.source}), ${when(g.reportedAt)}` : 'No crowd report in the last hour'}</span>
                {s && <span className="block text-muted">Last hour: {s.admitted} admitted, {s.refused} refused. {s.guards} on shift. {s.toReview} to review</span>}
              </li>
            );
          })}</ul>
        </Part>
      )}
      {rooms.length > 0 && (
        <Part title="Rooms">
          <p className="text-muted">{rooms.filter((r) => !r.until).length} of {rooms.length} free now</p>
          <ul className="space-y-1">{rooms.map((r) => <li key={r.id}>{r.name}: {r.until ? <span className="text-warn">{r.usedBy} until {when(r.until)}</span> : <span className="text-good">free{r.next && ` until ${when(r.next)}`}</span>}</li>)}</ul>
        </Part>
      )}
      {items.length > 0 && <Part title="Equipment"><ul>{items.map((i) => <li key={i.id}>{i.quantity} × {i.item}, {i.status}, due {when(i.due)}</li>)}</ul></Part>}
      {beds.length > 0 && <Part title="Guest rooms">{beds.map((b) => <p key={b.building}>{b.building}: {b.occupied} of {b.beds} beds taken in {b.rooms} {b.rooms === 1 ? 'room' : 'rooms'}</p>)}</Part>}
      {within.length > 0 && (
        <Part title="Inside"><p className="flex flex-wrap gap-x-3 gap-y-1">{within.map((x) => <button key={x.key} type="button" className="underline underline-offset-4" onClick={() => onSelect(x.key)}>{x.name}</button>)}</p></Part>
      )}
      {drawn && <p className="border-t border-line pt-3 text-muted">{p.floors ? `${p.floors} floors on the map, not confirmed.` : 'Floor count not confirmed, so the height is not to scale.'}</p>}
      {!p.named && p.kind !== 'gate' && <p className="text-muted">This place has no name on the map yet.</p>}
    </aside>
  );
}
