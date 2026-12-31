import { campus, placeByKey } from '@atmos/contracts/campus';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { levelTone } from './model.ts';
import type { ViewProps } from './Scene.tsx';

const d = (rings: number[][]) => rings.map((r) => `M${r.map((v, i) => (i && i % 2 === 0 ? `L${v}` : i % 2 ? `,${v}` : v)).join('')}Z`).join('');
const line = (points: [number, number][]) => points.map((p) => p.join(',')).join(' ');
const areaTone = { green: '#16281e', court: '#1d2c35', water: '#143a4c', parking: '#171c20', other: '#191f24' };
const width = { road: 5.5, path: 2.2, steps: 2.6 };
const colour = { road: '#2b343b', path: '#4a5862', steps: '#8b98a2' };
const clamp = (k: number) => Math.min(6, Math.max(0.2, k));

/** The same campus from above, for phones that cannot draw the 3D model well. Same places, layers and directions. */
export function Flat({ selected, onSelect, route, reserved, live, crowd, labels, labelsKey, onClose, covered }: ViewProps) {
  const box = useRef<SVGSVGElement>(null);
  /** The map point at the middle of the screen, and pixels in a metre */
  const [view, setView] = useState({ x: -110, y: 80, k: 0 });
  const fingers = useRef(new Map<number, [number, number]>());
  const moved = useRef(0);
  const shown = useRef<[number, number][] | null>(null);
  const size = () => ({ w: box.current?.clientWidth || 1, h: box.current?.clientHeight || 1 });
  const k = view.k || clamp(Math.min(size().w / 1150, size().h / 900));

  useEffect(() => { setView((v) => ({ ...v, k: clamp(Math.min(size().w / 1150, size().h / 900)) })); }, []);
  useEffect(() => { if (view.k) onClose(view.k > 1.3); }, [view.k > 1.3, view.k > 0]);
  useEffect(() => {
    const { w, h } = size();
    labels.current?.update((x, y) => [w / 2 + (x - view.x) * k, h / 2 + (y - view.y) * k]);
  }, [view, labelsKey, labels, k]);
  useEffect(() => {
    const p = selected && placeByKey.get(selected);
    const before = shown.current;
    shown.current = route;
    if (route && route === before) return;
    const points = route && route.length > 1 ? route : p ? [[p.x, p.y] as [number, number]] : null;
    if (!points) return;
    const xs = points.map((q) => q[0]), ys = points.map((q) => q[1]);
    const [x1, x2, y1, y2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const { w, h } = size();
    const [top, bottom] = covered();
    const scale = clamp(Math.min(w / (x2 - x1 + 250), (h - top - bottom) / (y2 - y1 + 250), 2));
    setView({ x: (x1 + x2) / 2, y: (y1 + y2) / 2 - (top - bottom) / 2 / scale, k: scale });
  }, [selected, route]);
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); setView((v) => ({ ...v, k: clamp(v.k * Math.exp(-e.deltaY * 0.002)) })); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const spread = () => { const [a, b] = [...fingers.current.values()]; return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0; };
  const move = (e: PointerEvent) => {
    const before = fingers.current.get(e.pointerId);
    if (!before) return;
    const was = spread();
    fingers.current.set(e.pointerId, [e.clientX, e.clientY]);
    const [dx, dy] = [e.clientX - before[0], e.clientY - before[1]];
    moved.current += Math.abs(dx) + Math.abs(dy);
    const now = spread();
    setView((v) => (was && now ? { ...v, k: clamp(v.k * now / was) } : { ...v, x: v.x - dx / v.k, y: v.y - dy / v.k }));
  };
  const lift = (e: PointerEvent) => { fingers.current.delete(e.pointerId); };
  const pick = (key: string | null) => { if (moved.current < 8) onSelect(key); };
  const { w, h } = size();
  const within = selected ? placeByKey.get(selected)?.inside ?? placeByKey.get(selected)?.beside : undefined;
  const host = within ?? selected;
  const spot = within ? placeByKey.get(selected!) : undefined;
  const zoom = (by: number) => setView((v) => ({ ...v, k: clamp(v.k * by) }));

  return (
    <>
      <svg ref={box} role="application" aria-label="Map of the campus from above. Drag to move, pinch or scroll to zoom." tabIndex={0} className="size-full touch-none select-none"
        onPointerDown={(e) => { if (!fingers.current.size) moved.current = 0; fingers.current.set(e.pointerId, [e.clientX, e.clientY]); }} onPointerMove={move} onPointerUp={lift} onPointerCancel={lift} onPointerLeave={lift}
        onKeyDown={(e) => {
          const by = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] }[e.key];
          if (by) { e.preventDefault(); setView((v) => ({ ...v, x: v.x + by[0]! / v.k, y: v.y + by[1]! / v.k })); }
          if (e.key === '+' || e.key === '=') zoom(1.3);
          if (e.key === '-') zoom(1 / 1.3);
        }}
        onClick={() => pick(null)}>
        <g transform={`translate(${w / 2 - view.x * k} ${h / 2 - view.y * k}) scale(${k})`} strokeLinecap="round" strokeLinejoin="round">
          <path d={d([campus.boundary])} fill="#101518" stroke="#5b6a75" strokeWidth={1.5} />
          {campus.areas.map((a) => <path key={a.key} d={d(a.rings)} fillRule="evenodd" fill={areaTone[a.kind]} stroke={a.key === host ? '#ff6b3d' : 'none'} strokeWidth={2} />)}
          {campus.roads.map((r, i) => <polyline key={i} points={r.line.join(' ')} fill="none" stroke={colour[r.kind]} strokeWidth={width[r.kind]} />)}
          {campus.buildings.map((b) => (
            <path key={b.key} d={d(b.rings)} fillRule="evenodd" className="cursor-pointer" fill={b.key === selected ? '#9a5338' : placeByKey.get(b.key)!.named || ['B12', 'B58', 'B65'].includes(b.key) ? '#36434d' : '#232b31'}
              stroke={b.key === host ? '#ff6b3d' : '#71828f'} strokeWidth={b.key === host ? 2.5 : 1} onClick={(e) => { e.stopPropagation(); pick(b.key); }} />
          ))}
          {spot && <circle cx={spot.x} cy={spot.y} r={10} fill="none" stroke="#ff6b3d" strokeWidth={3} pointerEvents="none" />}
          {reserved.map((r, i) => <polyline key={i} points={line(r.points)} fill="none" stroke={r.open ? '#4cc38a' : '#ff6369'} strokeWidth={4} opacity={0.7} />)}
          {route && <polyline points={line(route)} fill="none" stroke="#ff6b3d" strokeWidth={5} />}
          {[...crowd].map(([key, level]) => { const p = placeByKey.get(key)!; return <circle key={key} cx={p.x} cy={p.y} r={{ low: 14, moderate: 21, high: 28 }[level]} fill={levelTone[level]} opacity={0.4} pointerEvents="none" />; })}
          {live.map((key) => { const p = placeByKey.get(key)!; return <circle key={key} cx={p.x} cy={p.y} r={9} fill="none" stroke="#ff6b3d" strokeWidth={2.5} pointerEvents="none" />; })}
        </g>
      </svg>
      <div className="absolute bottom-24 right-3 z-10 flex flex-col gap-1 sm:bottom-10">
        {([['Zoom in', '+', 1.4], ['Zoom out', '−', 1 / 1.4]] as const).map(([label, sign, by]) => (
          <button key={label} type="button" aria-label={label} onClick={() => zoom(by)} className="size-10 rounded border border-line bg-ground/90 text-lg hover:border-muted">{sign}</button>
        ))}
      </div>
    </>
  );
}
