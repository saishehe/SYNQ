"""Builds packages/contracts/data/campus.json from the saved OpenStreetMap extract and the team's answers.

Run: python3 scripts/campus/build.py
Item numbers (B12, L05 ...) are the ones in docs/CAMPUS_VERIFICATION.md, so an answer can always be traced to a place.
"""
import json, math, os
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..')
answers = json.load(open(os.path.join(HERE, 'answers.json')))
data = json.load(open(os.path.join(HERE, 'osm.json')))
seen = {}
for e in data['elements']: seen[(e['type'], e['id'])] = e
E = list(seen.values())

LAT, LON = 17.5445, 78.5745
kx, ky = 111320 * math.cos(math.radians(LAT)), 110650
xy = lambda p: ((p['lon'] - LON) * kx, (LAT - p['lat']) * ky)   # metres: x east, y south
T = lambda e: e.get('tags', {})

def rings(e):
    if e['type'] == 'node': return []
    if e['type'] == 'way': return [[xy(p) for p in e['geometry']]]
    return [[xy(p) for p in m['geometry']] for m in e.get('members', []) if m.get('role') != 'inner' and 'geometry' in m]
def pts(e): return [xy(e)] if e['type'] == 'node' else [p for r in rings(e) for p in r]
def mid(e):
    P = pts(e); xs = [p[0] for p in P]; ys = [p[1] for p in P]
    return ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)

# --- The same numbering as the checklist -------------------------------------------------------
ns = lambda L: sorted(L, key=lambda e: mid(e)[1])
bl = ns([e for e in E if 'building' in T(e) and e['type'] != 'node'])
bp = [e for e in E if 'building' in T(e) and e['type'] == 'node']
hostels = ns([e for e in E if T(e).get('tourism') == 'hostel'])
blocks = sorted([e for e in bp if T(e)['name'].startswith('Block-')], key=lambda e: T(e)['name'])
gates = ns([e for e in E if T(e).get('barrier') == 'gate'])
parking = ns([e for e in E if T(e).get('amenity') == 'parking'])
other = [e for e in E if e not in bl and e not in blocks and e not in hostels and e not in gates and e not in parking
         and 'highway' not in T(e) and T(e).get('type') != 'boundary' and e['id'] != 475944944]
venues = ns([e for e in other if T(e).get('leisure') in ('pitch', 'track', 'bleachers', 'practice_pitch', 'swimming_pool', 'sports_centre')
             or T(e).get('amenity') in ('stage', 'theatre') or T(e).get('landuse') == 'recreation_ground'])
food = ns([e for e in other if e not in venues and (T(e).get('amenity') == 'fast_food' or T(e).get('shop') in ('food', 'kiosk'))])
rest = ns([e for e in other if e not in venues and e not in food and T(e).get('leisure') != 'outdoor_seating'
           and T(e).get('landuse') not in ('grass', 'retail')])
items = [(f'{pre}{i:02}', e) for pre, L in (('A', blocks), ('B', bl), ('H', hostels), ('G', gates), ('K', parking), ('V', venues), ('F', food), ('L', rest))
         for i, e in enumerate(L, 1)]

# --- Geometry ----------------------------------------------------------------------------------
def join(parts):
    """Joins outline pieces end to end into closed rings."""
    done, open_ = [], [list(p) for p in parts]
    near = lambda a, b: math.dist(a, b) < .05
    while open_:
        r = open_.pop(0)
        while not near(r[0], r[-1]):
            for i, o in enumerate(open_):
                if near(r[-1], o[0]): r += open_.pop(i)[1:]; break
                if near(r[-1], o[-1]): r += open_.pop(i)[::-1][1:]; break
            else: break
        done.append(r)
    return done
def shape(e):
    if e['type'] == 'way': return [[xy(p) for p in e['geometry']]]
    of = lambda role: join([[xy(p) for p in m['geometry']] for m in e['members'] if (m['role'] == 'inner') == (role == 'inner') and 'geometry' in m])
    outer = of('outer'); assert len(outer) == 1, (e['id'], len(outer))
    return outer + of('inner')
flat = lambda ring: [round(v, 1) for p in (ring[:-1] if ring[0] == ring[-1] else ring) for v in p]
def inside(p, r):
    c = False
    for (x1, y1), (x2, y2) in zip(r, r[1:] + r[:1]):
        if (y1 > p[1]) != (y2 > p[1]) and p[0] < (x2 - x1) * (p[1] - y1) / (y2 - y1) + x1: c = not c
    return c
def anchor(e):
    """A point on the item itself: its middle, or for a ring-shaped building the nearest point of its walls."""
    if e['type'] == 'node': return xy(e)
    s = shape(e); m = mid(e)
    if inside(m, s[0]) and not any(inside(m, h) for h in s[1:]): return m
    a, b = min(((a, b) for r in s for a, b in zip(r, r[1:])), key=lambda q: math.dist(m, ((q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2)))
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)

# --- Places ------------------------------------------------------------------------------------
KIND = {'A': 'academic', 'H': 'hostel', 'G': 'gate', 'K': 'parking', 'F': 'food'}
HOSTEL_BUILDINGS = {'B06', 'B13', 'B15', 'B21', 'B67', 'B70', 'B58', 'B65'}
FOOD_BUILDINGS = {'B04', 'B11', 'B18', 'B20', 'B47', 'B55', 'B62'}
def kind(key, e):
    if key in HOSTEL_BUILDINGS: return 'hostel'
    if key in FOOD_BUILDINGS: return 'food'
    if key == 'B07': return 'venue'
    if key == 'B66': return 'medical'
    if key in ('B05', 'B12'): return 'academic'
    if key[0] == 'V': return 'ground'
    if key[0] == 'L': return 'landmark'
    return KIND.get(key[0], 'building')
generic = {'stage': 'Open-air stage', 'theatre': 'Amphitheatre'}
def described(key, e):
    """What an unnamed item is, never a made-up name."""
    t = T(e)
    if key[0] == 'G': return f'Campus gate ({key})'
    if key[0] == 'K': return 'Parking area'
    if t.get('amenity') in generic: return generic[t['amenity']]
    if t.get('landuse') == 'recreation_ground': return 'Grass ground'
    if t.get('leisure') == 'swimming_pool': return 'Swimming pool'
    if t.get('leisure') == 'track': return 'Running track'
    if t.get('sport'): return f"{t['sport'].split(';')[0].replace('_', ' ').capitalize()} court" if t['sport'].split(';')[0] not in ('kho_kho',) else 'Sports court'
    if t.get('amenity') == 'fountain': return 'Fountain'
    if t.get('leisure') == 'park': return 'Park'
    if key in HOSTEL_BUILDINGS: return 'Hostel building'
    if key == 'B12': return 'Academic building'
    return 'Building'
places, buildings, areas = [], [], []
shapes, grounds = {}, {}
for key, e in items:
    a = answers['places'].get(key, {})
    name = a.get('name') or T(e).get('name')
    if key[0] == 'A': name = name.replace('Block-', 'Block ')
    x, y = anchor(e)
    p = {'key': key, 'name': name or described(key, e), 'kind': kind(key, e), 'x': round(x, 1), 'y': round(y, 1), 'named': bool(name)}
    levels = T(e).get('building:levels')
    if levels: p['floors'] = int(levels)
    for k in ('note', 'services', 'aka', 'priority'):
        if a.get(k): p[k] = a[k]
    p['osm'] = [e['type'], e['id']]
    places.append(p)
    if key[0] == 'B':
        shapes[key] = shape(e); buildings.append({'key': key, 'rings': [flat(r) for r in shapes[key]]})
    elif e['type'] != 'node' and key[0] in 'VKL':
        s = shape(e); grounds[key] = s
        if len(s[0]) > 3: areas.append({'key': key, 'kind': 'water' if 'pool' in (T(e).get('leisure', '') + T(e).get('name', '').lower()) or T(e).get('amenity') == 'fountain' else 'parking' if key[0] == 'K' else 'court' if key[0] == 'V' and T(e).get('sport') and T(e).get('surface') != 'grass' else 'green' if key[0] == 'V' or T(e).get('leisure') == 'park' else 'other', 'rings': [flat(r) for r in s]})
by = {p['key']: p for p in places}
for p in places:
    if p['key'][0] in 'AHL':
        host = next((k for k, s in shapes.items() if inside((p['x'], p['y']), s[0])), None)
        if host: p['inside'] = host
# Places the team named that the map does not have. They borrow the position of what they are beside and say so.
for a in answers['added']:
    b = by[a['beside']]
    places.append({'key': a['key'], 'name': a['name'], 'kind': a['kind'], 'x': b['x'], 'y': b['y'], 'named': True, 'beside': a['beside'], 'note': a['note'], 'priority': 1})
for p in places: by[p['key']] = p

# --- Walking network ---------------------------------------------------------------------------
nodes, edges, roads = {}, [], []
for w in E:
    if 'highway' not in T(w) or w['type'] != 'way': continue
    g = [xy(p) for p in w['geometry']]; h = T(w)['highway']
    roads.append({'kind': 'path' if h in ('footway', 'path') else h if h == 'steps' else 'road', 'line': [round(v, 1) for p in g for v in p], **({'name': T(w)['name']} if T(w).get('name') else {})})
    for n, p in zip(w['nodes'], g): nodes[str(n)] = p
    edges += [[str(a), str(b), h == 'steps'] for a, b in zip(w['nodes'], w['nodes'][1:]) if a != b]
def component():
    adj = {}
    for a, b, _ in edges: adj.setdefault(a, set()).add(b); adj.setdefault(b, set()).add(a)
    best, left = set(), set(adj)
    while left:
        stack, got = [next(iter(left))], set()
        while stack:
            n = stack.pop()
            if n in got: continue
            got.add(n); stack += adj[n] - got
        left -= got
        if len(got) > len(best): best = got
    return best, len(adj)
main, total = component()
edges = [e for e in edges if e[0] in main]; nodes = {k: v for k, v in nodes.items() if k in main}
def project(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]; L = dx * dx + dy * dy
    t = 0 if L == 0 else max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L))
    return (a[0] + t * dx, a[1] + t * dy)
for p in places:
    if p.get('beside'): p['node'], p['gap'] = by[p['beside']]['node'], by[p['beside']]['gap']; continue
    # Large buildings are reached from the path nearest their walls; everything else from its own point.
    s = shapes.get(p['key']) or grounds.get(p['key'])
    froms = [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in zip(s[0], s[0][1:])] if s else [(p['x'], p['y'])]
    q, i, d = min(((project(f, nodes[a], nodes[b]), i, math.dist(f, project(f, nodes[a], nodes[b]))) for f in froms for i, (a, b, _) in enumerate(edges)), key=lambda v: v[2])
    a, b, st = edges[i]
    hit = next((n for n in (a, b) if math.dist(nodes[n], q) < 1.5), None)
    if not hit:
        hit = p['key']; nodes[hit] = q; edges[i] = [a, hit, st]; edges.append([hit, b, st])
    p['node'], p['gap'] = hit, round(d)

out = {'source': 'OpenStreetMap contributors, 30 Dec 2026 (ODbL)', 'confirmed': answers['confirmed'], 'origin': [LAT, LON], 'scale': [round(kx, 2), ky],
       'places': places, 'buildings': buildings, 'areas': areas, 'roads': roads,
       'boundary': flat([xy(p) for p in seen[('way', 475944944)]['geometry']]),
       'nodes': {k: [round(v[0], 1), round(v[1], 1)] for k, v in nodes.items()}, 'edges': [[a, b, 1] if s else [a, b] for a, b, s in edges]}
path = os.path.join(ROOT, 'packages', 'contracts', 'data', 'campus.json')
json.dump(out, open(path, 'w'), ensure_ascii=False, separators=(',', ':'))
print(f"{len(places)} places, {len(buildings)} buildings, {len(edges)} path pieces; {len(main)} of {total} path points connected; {os.path.getsize(path) // 1024} KB")
far = [(p['key'], p['name'], p['gap']) for p in places if p['gap'] > 40]
print('more than 40 m from a mapped path:', far)
