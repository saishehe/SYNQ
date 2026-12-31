import data from '../data/campus.json' with { type: 'json' };

/** The campus as confirmed by the team. Made by scripts/campus/build.py; do not edit the data by hand. */
export type PlaceKind = 'academic' | 'hostel' | 'gate' | 'parking' | 'food' | 'venue' | 'medical' | 'ground' | 'landmark' | 'building';
export interface Place {
  key: string; name: string; kind: PlaceKind; x: number; y: number;
  /** False: the map has no name for it, so the name says what it is */
  named: boolean;
  /** From the map, and not confirmed by the team */
  floors?: number;
  /** The building it is in, or what it is beside when its exact position is not confirmed */
  inside?: string; beside?: string;
  note?: string; services?: string[]; priority?: number; osm?: [string, number];
  /** Where it meets the walking paths, and how far that is in metres */
  node: string; gap: number;
}
export interface Campus {
  source: string; confirmed: { by: string; on: string; what: string[] };
  /** Latitude and longitude of (0, 0), and metres in one degree of each */
  origin: [number, number]; scale: [number, number];
  places: Place[];
  /** Rings are x, y, x, y ... in metres: the outline, then any courtyards */
  buildings: { key: string; rings: number[][] }[];
  areas: { key: string; kind: 'green' | 'court' | 'water' | 'parking' | 'other'; rings: number[][] }[];
  roads: { kind: 'road' | 'path' | 'steps'; name?: string; line: number[] }[];
  boundary: number[];
  nodes: Record<string, [number, number]>;
  /** Two path points, and 1 where the way is steps */
  edges: ([string, string] | [string, string, number])[];
}
export const campus = data as unknown as Campus;
export const placeByKey = new Map(campus.places.map((p) => [p.key, p]));
/** Fest stalls stand here unless a stall has a place of its own. */
export const FOOD_AREA = 'L05';

export interface Walk { points: [number, number][]; metres: number; steps: boolean; paths: string[] }
const graph = new Map<string, { to: string; path: string; metres: number; steps: boolean }[]>();
for (const [a, b, steps] of campus.edges) {
  const metres = Math.hypot(campus.nodes[a]![0] - campus.nodes[b]![0], campus.nodes[a]![1] - campus.nodes[b]![1]);
  for (const [from, to] of [[a, b], [b, a]] as const) {
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from)!.push({ to, path: `${a}~${b}`, metres, steps: !!steps });
  }
}
export const pathKeys = new Set(campus.edges.map(([a, b]) => `${a}~${b}`));

/** The shortest walk between two path points. Runs on the device, so it needs no connection and no location is sent. */
export function walk(from: string, to: string, closed: ReadonlySet<string> = new Set(), preferred: ReadonlySet<string> = new Set()): Walk | null {
  const best = new Map([[from, 0]]);
  const back = new Map<string, { from: string; path: string; metres: number; steps: boolean }>();
  const open = new Set([from]);
  while (open.size) {
    let here = '';
    for (const n of open) if (!here || best.get(n)! < best.get(here)!) here = n;
    if (here === to) break;
    open.delete(here);
    for (const e of graph.get(here) ?? []) {
      if (closed.has(e.path)) continue;
      const cost = best.get(here)! + e.metres * (preferred.has(e.path) ? 0.5 : 1);
      if (cost >= (best.get(e.to) ?? Infinity)) continue;
      best.set(e.to, cost); open.add(e.to);
      back.set(e.to, { from: here, path: e.path, metres: e.metres, steps: e.steps });
    }
  }
  if (!best.has(to)) return null;
  const result: Walk = { points: [campus.nodes[to]!], metres: 0, steps: false, paths: [] };
  for (let n = to; n !== from;) {
    const step = back.get(n)!;
    result.metres += step.metres; result.steps ||= step.steps; result.paths.unshift(step.path);
    n = step.from; result.points.unshift(campus.nodes[n]!);
  }
  return result;
}

/** Turns a phone's position into metres on the map. */
export const toMap = (latitude: number, longitude: number): [number, number] =>
  [(longitude - campus.origin[1]) * campus.scale[0], (campus.origin[0] - latitude) * campus.scale[1]];
export function nearestNode([x, y]: [number, number]): { node: string; metres: number } {
  let node = '', metres = Infinity;
  for (const [key, [nx, ny]] of Object.entries(campus.nodes)) {
    const d = Math.hypot(nx - x, ny - y);
    if (d < metres) { metres = d; node = key; }
  }
  return { node, metres };
}

export type Level = 'low' | 'moderate' | 'high';
export type LayerKey = 'events' | 'crowd' | 'security' | 'stay' | 'food' | 'rooms' | 'resources';
/** What the server sends. A layer this person may not see is absent, never empty or hidden. */
export interface MapLayers {
  now: string;
  events: { id: string; title: string; kind: string; from: string; to: string; venue: string | null; place: string | null; live: boolean; isDemo: boolean; performers: string[];
    gates: { name: string; status: string; place: string | null; from: string; to: string }[] }[];
  food: { id: string; name: string; place: string; ownPlace: boolean; menu: string[]; level: Level | null; reportedAt: string | null; isDemo: boolean }[];
  gates: { id: string; name: string; status: string; place: string | null; categories: string[]; level: Level | null; source: string | null; reportedAt: string | null }[];
  /** `open`: whether this person's pass may use it */
  routes: { id: string; name: string; paths: string[]; categories: string[]; from: string; to: string; open: boolean }[];
  stay?: { id: string; building: string; room: string; place: string | null; from: string; to: string }[];
  accommodation?: { place: string | null; building: string; rooms: number; beds: number; occupied: number }[];
  security?: { gateId: string; guards: number; admitted: number; refused: number; toReview: number }[];
  rooms?: { id: string; name: string; kind: string; place: string | null; capacity: number | null; until: string | null; usedBy: string | null; next: string | null }[];
  resources?: { id: string; item: string; quantity: number; status: string; place: string | null; where: string | null; due: string }[];
  mayReserveRoutes?: boolean;
}
