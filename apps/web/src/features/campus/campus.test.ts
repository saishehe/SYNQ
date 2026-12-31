import { campus, type MapLayers, nearestNode, placeByKey, toMap, walk } from '@atmos/contracts/campus';
import { describe, expect, it } from 'vitest';
import { plan } from './Directions.tsx';
import { crowdAt, labelsFor, search } from './model.ts';

const none: MapLayers = { now: '', events: [], food: [], gates: [], routes: [] };
const node = (key: string) => placeByKey.get(key)!.node;
const rule = (paths: string[], open: boolean, hours = 1) => ({ id: 'r', name: 'Artist lane', paths, categories: ['gold'], open,
  from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + hours * 3_600_000).toISOString() });

describe('directions', () => {
  it('reach every place from a gate', () => {
    expect(campus.places.filter((p) => !walk(node('G01'), p.node)).map((p) => p.name)).toEqual([]);
  });
  it('are the same length both ways, and never shorter than a straight line', () => {
    const [there, back] = [walk(node('G01'), node('B66'))!, walk(node('B66'), node('G01'))!];
    expect(there.metres).toBeCloseTo(back.metres);
    const [a, b] = [there.points[0]!, there.points.at(-1)!];
    expect(there.metres).toBeGreaterThanOrEqual(Math.hypot(a[0] - b[0], a[1] - b[1]));
  });
  it('go around a route kept for others, use it when allowed, and ignore it when its time is over', () => {
    const direct = plan('G01', 'L05', null, none)!;
    const piece = direct.route!.paths.find((p) => walk(node('G01'), node('L05'), new Set([p])))!; // one with a way around it
    const kept = plan('G01', 'L05', null, { ...none, routes: [rule([piece], false)] })!;
    expect(kept.route!.paths).not.toContain(piece);
    expect(kept.route!.metres).toBeGreaterThanOrEqual(direct.route!.metres);
    expect(kept.avoided).toEqual(['Artist lane']);
    expect(plan('G01', 'L05', null, { ...none, routes: [rule([piece], true)] })!.route!.paths).toContain(piece);
    expect(plan('G01', 'L05', null, { ...none, routes: [rule([piece], false, -0.5)] })!.avoided).toEqual([]);
  });
  it('say so when there is no way left', () => {
    const all = rule(campus.edges.map(([a, b]) => `${a}~${b}`), false);
    expect(plan('G01', 'L05', null, { ...none, routes: [all] })).toMatchObject({ route: null, blocked: true });
  });
  it('turn a position on Earth into a place on the map', () => {
    for (const n of toMap(campus.origin[0], campus.origin[1])) expect(n).toBeCloseTo(0);
    expect(nearestNode(campus.nodes[node('L05')]!)).toEqual({ node: node('L05'), metres: 0 });
    expect(nearestNode(toMap(17.385, 78.4867)).metres).toBeGreaterThan(10_000); // central Hyderabad
  });
});

describe('places', () => {
  it('have their own number, and link only to places that exist', () => {
    for (const p of campus.places) for (const key of [p.inside, p.beside]) if (key) expect(placeByKey.has(key)).toBe(true);
    expect(placeByKey.size).toBe(campus.places.length);
  });
  it('are found by name, by what is there, and by event', () => {
    expect(search('ltc', none)[0]).toMatchObject({ place: 'L05' });
    expect(search('medical', none).map((h) => h.place)).toEqual(expect.arrayContaining(['L05', 'B66']));
    const event = { id: '1', title: 'Rock night', kind: 'proshow', from: '2027-01-01T12:00Z', to: '2027-01-01T14:00Z', venue: null, place: null, live: false, isDemo: false, performers: ['The Testers'], gates: [] };
    expect(search('testers', { ...none, events: [event] })).toMatchObject([{ name: 'Rock night', place: null, event: '1' }]);
    expect(search('  ', none)).toEqual([]);
  });
  it('show the highest crowd level reported there, and nothing when nothing was reported', () => {
    const gate = (level: 'low' | 'high' | null) => ({ id: '', name: 'A', status: 'open', place: 'G01', categories: [], level, source: null, reportedAt: null });
    expect([...crowdAt({ ...none, gates: [gate('low'), gate('high'), gate(null)] })]).toEqual([['G01', 'high']]);
    expect(crowdAt({ ...none, gates: [gate(null)] }).size).toBe(0);
    expect(labelsFor({ ...none, gates: [gate(null)] }, new Set(['gates']), null, false).find((l) => l.key === 'G01')?.lines).toEqual(['A: open']);
  });
});
