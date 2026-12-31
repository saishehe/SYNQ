import { campus, type Level, placeByKey } from '@atmos/contracts/campus';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LabelsHandle } from './Labels.tsx';
import { heightOf, levelTone } from './model.ts';

export interface ViewProps {
  selected: string | null; onSelect: (key: string | null) => void; route: [number, number][] | null; reserved: { points: [number, number][]; open: boolean }[];
  live: string[]; crowd: Map<string, Level>; labels: RefObject<LabelsHandle | null>; labelsKey: string; onClose: (close: boolean) => void;
  /** Pixels at the top and bottom of the map that panels hide on a phone */
  covered: () => [top: number, bottom: number];
}

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const CENTRE = new THREE.Vector3(-130, 0, 60);

// Map metres are x east, y south. In the scene the ground is x and z, and y is up.
function shapeOf(rings: number[][]) {
  const path = (flat: number[]) => Array.from({ length: flat.length / 2 }, (_, i) => new THREE.Vector2(flat[i * 2], -flat[i * 2 + 1]!));
  const shape = new THREE.Shape(path(rings[0]!));
  shape.holes.push(...rings.slice(1).map((r) => new THREE.Path(path(r))));
  return shape;
}
/** A flat strip along a line, so paths have a real width on the ground. */
function ribbon(points: [number, number][], width: number, y: number) {
  const position: number[] = [], index: number[] = [], along: number[] = [];
  let metres = 0;
  points.forEach(([x, z], i) => {
    const [ax, az] = points[Math.max(0, i - 1)]!, [bx, bz] = points[Math.min(points.length - 1, i + 1)]!;
    const l = Math.hypot(bx - ax, bz - az) || 1, nx = (-(bz - az) / l) * width / 2, nz = ((bx - ax) / l) * width / 2;
    if (i) metres += Math.hypot(x - points[i - 1]![0], z - points[i - 1]![1]);
    position.push(x + nx, y, z + nz, x - nx, y, z - nz); along.push(metres, metres);
    if (i) { const n = i * 2; index.push(n - 2, n, n - 1, n - 1, n, n + 1); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('along', new THREE.Float32BufferAttribute(along, 1));
  g.setIndex(index);
  return g;
}
const pairs = (flat: number[]) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2]!, flat[i * 2 + 1]!] as [number, number]);
const outline = (rings: number[][], y: number) => rings.flatMap((r) => pairs(r).flatMap(([x, z], i, all) => { const [nx, nz] = all[(i + 1) % all.length]!; return [x, y, z, nx, y, nz]; }));
const lineGeometry = (position: number[]) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(position, 3));

const solids = () => campus.buildings.map((b) => {
  const place = placeByKey.get(b.key)!;
  const height = heightOf(place);
  const geometry = new THREE.ExtrudeGeometry(shapeOf(b.rings), { depth: height, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  const tone = place.kind === 'venue' ? '#5d7180' : place.kind === 'academic' ? '#4d5f6d' : place.named || place.kind === 'hostel' ? '#44545f' : '#2c363d';
  // Storeys are drawn only where the map gives a floor count.
  const storeys = Array.from({ length: (place.floors ?? 1) - 1 }, (_, i) => outline(b.rings, (i + 1) * 3.6)).flat();
  const corners = pairs(b.rings[0]!).flatMap(([x, z], i, all) => {
    const [px, pz] = all.at(i - 1)!, [nx, nz] = all[(i + 1) % all.length]!;
    const turn = Math.abs(Math.atan2((x - px) * (nz - z) - (z - pz) * (nx - x), (x - px) * (nx - x) + (z - pz) * (nz - z)));
    return turn > 0.5 ? [x, 0, z, x, height, z] : [];
  });
  return { key: b.key, geometry, tone, edges: [...outline(b.rings, height), ...corners], storeys, height, rings: b.rings };
});

const areaTone = { green: '#1f3a2a', court: '#294352', water: '#1b5670', parking: '#20282e', other: '#222b32' };

function Ground() {
  const parts = useMemo(() => {
    const areas = Object.entries(areaTone).flatMap(([kind, colour]) => {
      const list = campus.areas.filter((a) => a.kind === kind).map((a) => new THREE.ShapeGeometry(shapeOf(a.rings)).rotateX(-Math.PI / 2));
      return list.length ? [{ colour, geometry: mergeGeometries(list), kind }] : [];
    });
    const strip = (kind: string, width: number, y: number) => mergeGeometries(campus.roads.filter((r) => r.kind === kind).map((r) => ribbon(pairs(r.line), width, y)));
    return { areas, road: strip('road', 5.5, 0.12), path: strip('path', 2.2, 0.16), steps: strip('steps', 2.6, 0.2), boundary: lineGeometry(outline([campus.boundary], 0.3)), land: new THREE.ShapeGeometry(shapeOf([campus.boundary])).rotateX(-Math.PI / 2) };
  }, []);
  const grid = useMemo(() => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: 'varying vec2 p; void main() { p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 p; void main() { vec2 q = abs(fract(p / 50.0 - 0.5) - 0.5) / fwidth(p / 50.0);
      float line = 1.0 - min(min(q.x, q.y), 1.0); float fade = 1.0 - smoothstep(300.0, 1300.0, length(p)); gl_FragColor = vec4(0.42, 0.52, 0.6, line * fade * 0.16); }`,
  }), []);
  return (
    <>
      <mesh rotation-x={-Math.PI / 2} position={[-80, -0.4, 90]} material={grid}><planeGeometry args={[2800, 2800]} /></mesh>
      <mesh geometry={parts.land} position-y={-0.1} receiveShadow><meshStandardMaterial color="#10181e" roughness={1} /></mesh>
      <lineSegments geometry={parts.boundary}><lineBasicMaterial color="#5b6a75" /></lineSegments>
      {parts.areas.map((a, i) => <mesh key={a.kind} geometry={a.geometry} position-y={0.02 + i * 0.01} receiveShadow><meshStandardMaterial color={a.colour} roughness={a.kind === 'water' ? 0.25 : 1} /></mesh>)}
      <mesh geometry={parts.road} receiveShadow><meshStandardMaterial color="#36434c" roughness={1} side={THREE.DoubleSide} /></mesh>
      <mesh geometry={parts.path}><meshBasicMaterial color="#5b6d7a" side={THREE.DoubleSide} /></mesh>
      <mesh geometry={parts.steps}><meshBasicMaterial color="#8b98a2" side={THREE.DoubleSide} /></mesh>
    </>
  );
}

function Buildings({ selected, onSelect }: Pick<ViewProps, 'selected' | 'onSelect'>) {
  const all = useMemo(solids, []);
  const edges = useMemo(() => lineGeometry(all.flatMap((b) => b.edges)), [all]);
  const storeys = useMemo(() => lineGeometry(all.flatMap((b) => b.storeys)), [all]);
  // For a place inside a large building the building is outlined, and a ring marks the spot.
  const within = selected ? placeByKey.get(selected)?.inside ?? placeByKey.get(selected)?.beside : undefined;
  const host = within ?? selected;
  const spot = within ? placeByKey.get(selected!) : undefined;
  const chosen = useMemo(() => {
    const b = all.find((x) => x.key === host) ?? campus.areas.find((a) => a.key === host);
    return b ? lineGeometry('edges' in b ? [...b.edges, ...outline(b.rings, 0.4)] : outline(b.rings, 0.6)) : null;
  }, [all, host]);
  return (
    <>
      {all.map((b) => (
        <mesh key={b.key} geometry={b.geometry} castShadow receiveShadow
          onClick={(e) => { if (e.delta < 6) { e.stopPropagation(); onSelect(b.key); } }}
          onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; }} onPointerOut={() => { document.body.style.cursor = ''; }}>
          <meshStandardMaterial color={b.key === selected ? '#9a5338' : b.tone} roughness={0.75} metalness={0.1} />
        </mesh>
      ))}
      <lineSegments geometry={edges}><lineBasicMaterial color="#8fa3b1" transparent opacity={0.55} /></lineSegments>
      <lineSegments geometry={storeys}><lineBasicMaterial color="#8fa3b1" transparent opacity={0.2} /></lineSegments>
      {spot && <mesh position={[spot.x, heightOf(placeByKey.get(within!)) + 0.8, spot.y]} rotation-x={-Math.PI / 2}><ringGeometry args={[9, 12, 48]} /><meshBasicMaterial color="#ff6b3d" side={THREE.DoubleSide} /></mesh>}
      {chosen && <lineSegments geometry={chosen}><lineBasicMaterial color="#ff6b3d" /></lineSegments>}
    </>
  );
}

const beam = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  vertexShader: 'varying float h; void main() { h = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'varying float h; void main() { gl_FragColor = vec4(1.0, 0.42, 0.24, (1.0 - h) * 0.55); }',
});

function Overlays({ route, reserved, live, crowd }: Pick<ViewProps, 'route' | 'reserved' | 'live' | 'crowd'>) {
  const flow = useMemo(() => new THREE.ShaderMaterial({
    side: THREE.DoubleSide, uniforms: { time: { value: 0 } },
    vertexShader: 'attribute float along; varying float a; void main() { a = along; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform float time; varying float a; void main() { float s = smoothstep(0.55, 0.95, fract(a / 26.0 - time)); gl_FragColor = vec4(mix(vec3(0.85, 0.3, 0.14), vec3(1.0, 0.82, 0.7), s), 1.0); }',
  }), []);
  const line = useMemo(() => (route && route.length > 1 ? ribbon(route, 4.5, 1) : null), [route]);
  const kept = useMemo(() => reserved.map((r) => ({ open: r.open, geometry: ribbon(r.points, 3.4, 0.6) })), [reserved]);
  const calm = useMemo(still, []);
  useFrame((state, delta) => { if (line && !calm) { flow.uniforms.time!.value += Math.min(delta, 0.05) * 0.7; state.invalidate(); } });
  return (
    <>
      {kept.map((r, i) => <mesh key={i} geometry={r.geometry}><meshBasicMaterial color={r.open ? '#4cc38a' : '#ff6369'} transparent opacity={0.6} side={THREE.DoubleSide} /></mesh>)}
      {line && <mesh geometry={line} material={flow} />}
      {live.map((key) => { const p = placeByKey.get(key)!; return <mesh key={key} position={[p.x, 45, p.y]} material={beam}><cylinderGeometry args={[5, 8, 90, 24, 1, true]} /></mesh>; })}
      {[...crowd].map(([key, level]) => {
        const p = placeByKey.get(key)!;
        return (
          <mesh key={key} position={[p.x, heightOf(placeByKey.get(p.inside ?? p.key)) + 1, p.y]} rotation-x={-Math.PI / 2}>
            <circleGeometry args={[{ low: 14, moderate: 21, high: 28 }[level], 48]} /><meshBasicMaterial color={levelTone[level]} transparent opacity={0.4} depthWrite={false} />
          </mesh>
        );
      })}
    </>
  );
}

function Camera({ selected, route, labels, labelsKey, onClose, covered }: Pick<ViewProps, 'selected' | 'route' | 'labels' | 'labelsKey' | 'onClose' | 'covered'>) {
  const { camera, gl, size, invalidate } = useThree();
  const controls = useRef<OrbitControls | null>(null);
  const flight = useRef<{ target: THREE.Vector3; position: THREE.Vector3 } | null>(null);
  const near = useRef(false);
  useEffect(() => {
    const c = new OrbitControls(camera, gl.domElement);
    Object.assign(c, { enableDamping: true, dampingFactor: 0.12, minDistance: 60, maxDistance: 1500, maxPolarAngle: 1.4, screenSpacePanning: false });
    c.target.copy(CENTRE);
    c.addEventListener('change', () => invalidate());
    c.addEventListener('start', () => { flight.current = null; });
    c.listenToKeyEvents(gl.domElement); // arrow keys, once the drawing has focus
    controls.current = c; c.update();
    return () => c.dispose();
  }, [camera, gl, invalidate]);
  const fly = (points: [number, number][], least: number) => {
    const c = controls.current;
    if (!c) return;
    const box = new THREE.Box3().setFromPoints(points.map(([x, z]) => new THREE.Vector3(x, 0, z)));
    const target = box.getCenter(new THREE.Vector3());
    const [top, bottom] = covered();
    const hidden = top + bottom;
    if (camera instanceof THREE.PerspectiveCamera) camera.setViewOffset(size.width, size.height, 0, (bottom - top) / 2, size.width, size.height);
    const away = (size.height / (size.height - hidden)) * Math.max(least, box.getSize(new THREE.Vector3()).length() * (size.width < 640 ? 2.4 : 1.5));
    const direction = camera.position.clone().sub(c.target).setY(0).normalize().multiplyScalar(0.72).setY(0.7);
    flight.current = { target, position: target.clone().addScaledVector(direction, away) };
    if (still()) { c.target.copy(target); camera.position.copy(flight.current.position); flight.current = null; c.update(); }
    invalidate();
  };
  const shown = useRef<[number, number][] | null>(null);
  useEffect(() => {
    const p = selected ? placeByKey.get(selected) : undefined;
    if (route && route.length > 1) { if (route !== shown.current) fly(route, 340); } else if (p) fly([[p.x, p.y]], 260);
    shown.current = route;
  }, [selected, route]);
  useEffect(() => { invalidate(); }, [labelsKey, size, invalidate]);
  useFrame((_, delta) => {
    const c = controls.current;
    if (!c) return;
    if (flight.current) {
      const k = 1 - Math.exp(-Math.min(delta, 0.05) * 5);
      c.target.lerp(flight.current.target, k); camera.position.lerp(flight.current.position, k);
      if (camera.position.distanceTo(flight.current.position) < 0.5) flight.current = null;
      invalidate();
    }
    c.update();
    const isNear = camera.position.distanceTo(c.target) < 420;
    if (isNear !== near.current) { near.current = isNear; onClose(isNear); }
    camera.updateMatrixWorld();
    const v = new THREE.Vector3();
    labels.current?.update((x, y, height) => {
      v.set(x, height, y).project(camera);
      return v.z > 1 ? null : [(v.x + 1) / 2 * size.width, (1 - v.y) / 2 * size.height];
    });
  });
  return null;
}

/** The sun does not move, so its shadows are worked out once. */
function Light({ shadows }: { shadows: boolean }) {
  const { gl, invalidate } = useThree();
  const sun = useRef<THREE.DirectionalLight>(null);
  useEffect(() => {
    if (!shadows || !sun.current) return;
    const { shadow, target } = sun.current;
    target.position.copy(CENTRE); target.updateMatrixWorld();
    Object.assign(shadow.camera, { left: -650, right: 650, top: 650, bottom: -650, near: 100, far: 1800 }); shadow.camera.updateProjectionMatrix();
    shadow.mapSize.set(4096, 4096); shadow.normalBias = 1.5;
    gl.shadowMap.autoUpdate = false; gl.shadowMap.needsUpdate = true;
    invalidate();
  }, [shadows, gl, invalidate]);
  return (
    <>
      <hemisphereLight args={['#b4cadb', '#14181c', 1.9]} />
      <directionalLight ref={sun} position={[-650, 520, -350]} intensity={3.1} color="#ffd9c2" castShadow={shadows} />
      <directionalLight position={[600, 260, 500]} intensity={1.1} color="#7fb0e0" />
    </>
  );
}

export default function Scene(props: ViewProps) {
  const phone = useMemo(() => window.matchMedia('(pointer: coarse)').matches, []);
  const wide = window.innerWidth >= 640;
  return (
    <Canvas frameloop="demand" dpr={[1, phone ? 1.5 : 2]} shadows={phone ? false : 'percentage'} flat
      // A tall screen looks along the campus, so all of it fits.
      camera={{ fov: 38, near: 5, far: 5000, position: wide ? [-330, 600, 760] : [-1130, 1040, 60] }}
      gl={{ antialias: true, powerPreference: 'high-performance' }} onPointerMissed={(e) => { if (e.type === 'click') props.onSelect(null); }}
      aria-label="3D model of the campus. Drag to turn it, pinch or scroll to zoom." tabIndex={0} role="application">
      <color attach="background" args={['#0b0d0f']} />
      <fog attach="fog" args={['#0b0d0f', 1300, 2800]} />
      <Light shadows={!phone} />
      <Ground />
      <Buildings {...props} />
      <Overlays {...props} />
      <Camera {...props} />
    </Canvas>
  );
}
