import { campus, type MapLayers, placeByKey } from '@atmos/contracts/campus';
import { useQuery } from '@tanstack/react-query';
import { Component, lazy, type ReactNode, Suspense, useCallback, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { request } from '../../lib/api.ts';
import { when } from '../../lib/format.ts';
import { useAuth } from '../auth/useAuth.ts';
import { Directions, HERE, KeptRoutes, plan } from './Directions.tsx';
import { Flat } from './Flat.tsx';
import { Labels, type LabelsHandle } from './Labels.tsx';
import { crowdAt, labelsFor, type LayerName, layerNames, layersIn, levelTone, search } from './model.ts';
import { PlacePanel } from './Panel.tsx';

const Scene = lazy(() => import('./Scene.tsx'));

/** Whether this device should start with the 3D model. People can always switch. */
function strong(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if ((nav.deviceMemory ?? 8) <= 2 || nav.connection?.saveData) return false;
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}
/** If the 3D model fails on a device, the map from above takes its place. */
class Safe extends Component<{ children: ReactNode; onFail: () => void }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { this.props.onFail(); }
  override render() { return this.state.failed ? null : this.props.children; }
}
const pairsOf = (paths: string[]) => paths.map((p) => p.split('~').map((n) => campus.nodes[n]!) as [number, number][]).filter((p) => p[0] && p[1]);

export function CampusPage() {
  const { me, failed: unknown } = useAuth();
  const [params, setParams] = useSearchParams();
  const path = me ? '/map' : '/public/map';
  const live = useQuery({ queryKey: [path], queryFn: () => request<MapLayers>('GET', path), enabled: me !== undefined || unknown, refetchInterval: 30_000 });
  const d = live.data;
  const event = d?.events.find((e) => e.id === params.get('event'));
  const valid = (key: string | null) => (key && placeByKey.has(key) ? key : null);
  const selected = valid(params.get('place')) ?? valid(event?.place ?? null);
  const [from, to] = [params.get('from') ?? '', valid(params.get('to')) ?? ''];
  const directions = params.has('from') || params.has('to');
  const set = useCallback((next: Record<string, string | null>) => setParams((old) => {
    const p = new URLSearchParams(old);
    for (const [k, v] of Object.entries(next)) if (v === null) p.delete(k); else p.set(k, v);
    return p;
  }, { replace: true }), [setParams]);

  const [capable] = useState(strong);
  const [failed, setFailed] = useState(false);
  const flat = failed || (params.get('view') ?? (capable ? '3d' : '2d')) === '2d';
  const [off, setOff] = useState<ReadonlySet<LayerName>>(() => new Set(['crowd', 'resources']));
  const [menu, setMenu] = useState(() => window.innerWidth >= 1024);
  const [text, setText] = useState('');
  const [close, setClose] = useState(false);
  const [here, setHere] = useState<string | null>(null);
  const labels = useRef<LabelsHandle>(null);
  const controls = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const covered = useCallback((): [number, number] => {
    const box = controls.current;
    if (!box || window.innerWidth >= 640) return [0, 0];
    const all = box.parentElement!.clientHeight;
    const bottom = details.current ? details.current.offsetHeight + 48 : 0;
    return [Math.min(box.offsetHeight + 12, all * (bottom ? 0.3 : 0.65)), bottom];
  }, []);

  const available = layersIn(d);
  const on = useMemo(() => new Set(layersIn(d).filter((l) => !off.has(l))), [d, off]);
  const shown = useMemo(() => labelsFor(d, on, selected, close, [from, to]), [d, on, selected, close, from, to]);
  const trip = useMemo(() => (from && to ? plan(from, to, here, d) : null), [from, to, here, d]);
  const crowd = useMemo(() => (on.has('crowd') ? crowdAt(d) : new Map()), [d, on]);
  const liveAt = useMemo(() => (on.has('events') ? [...new Set((d?.events ?? []).filter((e) => e.live && e.place).map((e) => e.place!))] : []), [d, on]);
  const reserved = useMemo(() => (d?.routes ?? []).filter((r) => Date.parse(r.from) <= Date.parse(d!.now)).flatMap((r) => pairsOf(r.paths).map((points) => ({ points, open: r.open }))), [d]);
  // The same drawing must stay when only the live details were fetched again, or the view would jump back.
  const line = trip?.route?.points ?? null;
  const steady = useRef(line);
  if (JSON.stringify(steady.current) !== JSON.stringify(line)) steady.current = line;

  const choose = (place: string | null) => { set({ place, event: null }); if (place && window.innerWidth < 640) setMenu(false); };
  const hits = search(text, d);
  const unplaced = (d?.events ?? []).filter((e) => !e.place).length + (d?.gates ?? []).filter((g) => !g.place).length;
  const view = { selected, onSelect: choose, route: steady.current, reserved, live: liveAt, crowd, labels, labelsKey: shown.map((l) => l.key + l.lines.join()).join(), onClose: setClose, covered };

  return (
    <div className="relative min-h-[28rem] flex-1 overflow-hidden border-t border-line">
      <h1 className="sr-only">Campus map</h1>
      <div className="absolute inset-0">
        {flat ? <Flat {...view} /> : (
          <Safe onFail={() => setFailed(true)}>
            <Suspense fallback={<p role="status" className="grid size-full place-items-center text-muted">Building the campus</p>}><Scene {...view} /></Suspense>
          </Safe>
        )}
        <Labels ref={labels} labels={shown} selected={selected} onSelect={choose} />
      </div>

      <div ref={controls} data-cover className="pointer-events-none absolute inset-x-3 top-3 z-10 flex max-h-[calc(100%-1.5rem)] flex-col gap-2 sm:right-auto sm:w-72 [&>*]:pointer-events-auto">
        <div className="relative shrink-0">
          <input type="search" aria-label="Search the campus" placeholder="Search places, events, stalls" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setText(''); }} className="min-h-11 w-full rounded border border-line bg-ground/95 px-3" />
          {text.trim() && (
            <ul aria-label="Search results" className="mt-1 max-h-72 overflow-y-auto rounded border border-line bg-ground text-sm">
              {hits.length === 0 && <li className="p-3 text-muted">Nothing found.</li>}
              {hits.map((h) => (
                <li key={h.id}><button type="button" className="w-full px-3 py-2 text-left hover:bg-panel disabled:opacity-60" disabled={!h.place}
                  onClick={() => { set({ place: h.event ? null : h.place, event: h.event ?? null }); setText(''); }}>
                  {h.name}<span className="block text-muted">{h.what}{!h.place && '. Not on the map yet'}</span>
                </button></li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 gap-2 text-sm">
          <button type="button" aria-expanded={menu} onClick={() => setMenu(!menu)} className="min-h-9 flex-1 rounded border border-line bg-ground/95 px-3 hover:border-muted">Layers</button>
          <button type="button" aria-expanded={directions} onClick={() => set(directions ? { from: null, to: null } : { to: selected ?? '' })} className="min-h-9 flex-1 rounded border border-line bg-ground/95 px-3 hover:border-muted">Directions</button>
          <button type="button" onClick={() => { setFailed(false); set({ view: flat ? '3d' : '2d' }); }} className="min-h-9 rounded border border-line bg-ground/95 px-3 hover:border-muted">{flat ? '3D view' : '2D view'}</button>
        </div>
        <div className="space-y-2 overflow-y-auto">
          {failed && <p role="status" className="rounded border border-warn bg-ground p-3 text-sm">The 3D view does not work on this device, so this is the 2D map.</p>}
          {live.error && <p role="status" className="rounded border border-warn bg-ground p-3 text-sm">{d ? `Live details are from ${when(d.now)}.` : 'Live details need a connection.'} Places and directions still work.</p>}
          {directions && <Directions from={from === HERE && !here ? '' : from} to={to} trip={trip} data={d} onClose={() => set({ from: null, to: null })}
            onChange={(a, b) => set({ from: a, to: b })} onHere={(node) => { setHere(node); set({ from: HERE }); }} />}
          {menu && (
            <section aria-label="Layers" className="space-y-2 rounded border border-line bg-ground/95 p-3 text-sm">
              {available.map((l) => (
                <label key={l} className="flex min-h-8 items-center gap-2">
                  <input type="checkbox" className="size-4 accent-ember" checked={on.has(l)} onChange={() => setOff((o) => { const n = new Set(o); if (!n.delete(l)) n.add(l); return n; })} />{layerNames[l]}
                </label>
              ))}
              {on.has('crowd') && (
                <div className="border-t border-line pt-2"><p className="flex gap-4">{(['low', 'moderate', 'high'] as const).map((l) => <span key={l} className="flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-full" style={{ background: levelTone[l] }} />{l}</span>)}</p>
                  <p className="mt-1 text-muted">{crowd.size ? 'Reported by gate teams and stalls, not measured.' : 'No recent crowd reports.'}</p></div>
              )}
              {unplaced > 0 && <p className="border-t border-line pt-2 text-muted">{unplaced} {unplaced === 1 ? 'event or gate has' : 'events and gates have'} no place on the map yet.</p>}
              <KeptRoutes data={d} />
            </section>
          )}
        </div>
      </div>

      {selected && !(directions && window.innerWidth < 640) && (
        <div ref={details} data-cover className="absolute inset-x-3 bottom-12 z-10 max-h-[45%] overflow-y-auto sm:inset-x-auto sm:right-3 sm:top-3 sm:bottom-auto sm:max-h-[calc(100%-3.5rem)] sm:w-80">
          <PlacePanel place={selected} data={d} signedIn={!!me} onClose={() => choose(null)} onSelect={choose}
            onFrom={() => set({ from: selected, to })} onTo={() => set({ from, to: selected })} />
        </div>
      )}
      <p className="absolute inset-x-0 bottom-0 z-10 bg-ground/80 px-3 py-1 text-xs text-muted">
        Schematic model. Building heights are not confirmed. <span className="max-sm:hidden">Names and layout confirmed by the ATMOS team. </span>Map data © <a className="underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>
      </p>
    </div>
  );
}
