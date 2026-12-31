import { campus, type Level, type MapLayers, type Place, placeByKey } from '@atmos/contracts/campus';
import { when } from '../../lib/format.ts';

export type LayerName = 'events' | 'food' | 'gates' | 'crowd' | 'stay' | 'accommodation' | 'rooms' | 'resources';
export const layerNames: Record<LayerName, string> = {
  events: 'Events', food: 'Food stalls', gates: 'Gates', crowd: 'Crowd levels', stay: 'My stay', accommodation: 'Guest rooms', rooms: 'Rooms', resources: 'Equipment',
};
export const kindNames: Record<Place['kind'], string> = {
  academic: 'Academic', hostel: 'Hostel', gate: 'Gate', parking: 'Parking', food: 'Food', venue: 'Venue', medical: 'Medical', ground: 'Ground', landmark: 'Landmark', building: 'Building',
};
export const levelTone: Record<Level, string> = { low: '#4cc38a', moderate: '#f0b429', high: '#ff6369' };

/** Only the layers the server sent. Crowd levels come with gates and stalls. */
export const layersIn = (d: MapLayers | undefined): LayerName[] => (d ? (Object.keys(layerNames) as LayerName[]).filter((l) => l === 'crowd' || d[l]) : []);

/** One storey is drawn 3.6 m high. Buildings without a floor count all get the same height, so none looks measured. */
export const heightOf = (p: Place | undefined) => (p?.floors ?? 2) * 3.6;

export interface Label { key: string; x: number; y: number; height: number; name: string; lines: string[]; rank: number; live: boolean; shift: number }
const worst: Level[] = ['low', 'moderate', 'high'];

/** The highest reported crowd level at each place. */
export function crowdAt(d: MapLayers | undefined): Map<string, Level> {
  const levels = new Map<string, Level>();
  for (const { place, level } of [...(d?.gates ?? []), ...(d?.food ?? [])]) {
    const known = place ? levels.get(place) : undefined;
    if (place && level && (!known || worst.indexOf(level) > worst.indexOf(known))) levels.set(place, level);
  }
  return levels;
}

/** One label for each place: its name, then what the chosen layers say about it. */
export function labelsFor(d: MapLayers | undefined, on: ReadonlySet<LayerName>, selected: string | null, close: boolean, ends: string[] = []): Label[] {
  const lines = new Map<string, string[]>();
  const live = new Set<string>();
  const say = (place: string | null | undefined, text: string) => { if (place) lines.set(place, [...(lines.get(place) ?? []), text]); };
  const byPlace = <T extends { place: string | null }>(list: T[]) => Map.groupBy(list.filter((i) => i.place), (i) => i.place!);
  if (d) {
    if (on.has('events')) for (const [place, list] of byPlace(d.events)) {
      const now = list.filter((e) => e.live);
      if (now.length) live.add(place);
      say(place, now[0] ? `Now: ${now[0].title}` : `${list[0]!.title}, ${when(list[0]!.from)}`);
      if (list.length > 1) say(place, `${list.length - 1} more`);
    }
    if (on.has('food')) for (const [place, list] of byPlace(d.food)) say(place, `${list.length} ${list.length === 1 ? 'stall' : 'stalls'} open`);
    if (on.has('gates')) for (const g of d.gates) say(g.place, `${g.name}: ${g.status}`);
    if (on.has('crowd')) for (const [place, level] of crowdAt(d)) say(place, `Crowd ${level} (reported)`);
    if (on.has('stay')) for (const s of d.stay ?? []) say(s.place, `Your room: ${s.room}`);
    if (on.has('accommodation')) for (const a of d.accommodation ?? []) say(a.place, `${a.occupied} of ${a.beds} beds taken`);
    if (on.has('rooms')) for (const [place, list] of byPlace(d.rooms ?? [])) say(place, `${list.filter((r) => !r.until).length} of ${list.length} free`);
    if (on.has('resources')) for (const [place, list] of byPlace(d.resources ?? [])) say(place, `${list.reduce((n, r) => n + r.quantity, 0)} items here`);
  }
  return campus.places.filter((p) => p.key === selected || ends.includes(p.key) || lines.has(p.key) || p.priority || (close && p.named && !(p.inside && p.key[0] === 'L')))
    .map((p) => ({
      key: p.key, x: p.x, y: p.y, name: p.name, lines: lines.get(p.key) ?? [], live: live.has(p.key), shift: p.beside ? 1 : 0,
      height: heightOf(placeByKey.get(p.inside ?? p.key)) * (p.key[0] === 'B' || p.inside ? 1 : 0.15) + 4,
      rank: (p.key === selected || ends.includes(p.key) ? 100 : 0) + (live.has(p.key) ? 40 : 0) + (lines.has(p.key) ? 20 : 0) + (p.priority ? 10 : 0),
    })).sort((a, b) => b.rank - a.rank);
}

export interface Hit { id: string; name: string; what: string; place: string | null; event?: string }
export function search(text: string, d: MapLayers | undefined): Hit[] {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return [];
  const has = (...words: (string | null | undefined)[]) => words.some((w) => w?.toLowerCase().includes(wanted));
  return [
    ...(d?.events ?? []).filter((e) => has(e.title, ...e.performers)).map((e) => ({ id: `e${e.id}`, name: e.title, what: `${when(e.from)}. ${e.venue ?? 'Venue to be announced'}`, place: e.place, event: e.id })),
    ...campus.places.filter((p) => p.named && has(p.name, ...(p.services ?? []))).map((p) => ({ id: p.key, name: p.name, what: p.services?.filter((s) => has(s)).join(', ') || kindNames[p.kind], place: p.key })),
    ...(d?.food ?? []).filter((s) => has(s.name, ...s.menu)).map((s) => ({ id: `f${s.id}`, name: s.name, what: 'Food stall', place: s.place })),
    ...(d?.gates ?? []).filter((g) => g.place && has(g.name)).map((g) => ({ id: `g${g.id}`, name: g.name, what: 'Fest gate', place: g.place })),
  ].slice(0, 12);
}

/** Where a point of the campus is on the screen. Null: behind the viewer. */
export type Project = (x: number, y: number, height: number) => [number, number] | null;
