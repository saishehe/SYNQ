import type { ClientToServerEvents, ServerToClientEvents } from '@atmos/contracts';
import { useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getToken } from './api.ts';
import { useOnline } from './online.ts';

export type LiveState = 'connecting' | 'online' | 'offline';

/** Whether the current connection was opened by someone signed in. */
let known = false;
const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
  autoConnect: false,
  auth: (cb) => { known = !!getToken(); cb(known ? { token: getToken() } : {}); },
});
let state: LiveState = 'connecting';
const listeners = new Set<() => void>();
function set(next: LiveState) {
  state = next;
  listeners.forEach((notify) => notify());
}
socket.on('connect', () => set('online'));
socket.on('disconnect', () => set('offline'));
socket.on('connect_error', () => set('offline'));
// Back at once, instead of at the end of the current waiting time.
window.addEventListener('online', () => { if (listeners.size && !socket.connected) socket.disconnect().connect(); });

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (!socket.active) socket.connect();
  return () => { listeners.delete(notify); };
}

/** Offline as soon as the device loses its network, without waiting for the live connection to notice. */
export const useLiveState = () => {
  const live = useSyncExternalStore(subscribe, () => state);
  return useOnline() ? live : 'offline';
};
/** For code outside a component. */
export const isLive = () => navigator.onLine && state === 'online';

/** Opens a new connection, so the server assigns rooms for whoever is signed in now. */
export function reconnect() {
  socket.disconnect().connect();
}

/** After a page reload the connection can open before the session is restored. Without this it would never hear of changes. */
export function identify() {
  if (socket.active && !known) reconnect();
}

/** `onChange` runs when access changed or the server closed the connection. */
export function onAccessChange(onChange: () => Promise<unknown>) {
  const changed = () => void onChange();
  // The server closes a connection when its token expires or the session ends.
  const closed = (reason: string) => {
    if (reason === 'io server disconnect') void onChange().catch(() => {}).finally(() => socket.connect());
  };
  socket.on('access:changed', changed);
  socket.on('disconnect', closed);
  return () => { socket.off('access:changed', changed); socket.off('disconnect', closed); };
}

/** Round-trip time in milliseconds. */
export async function ping(): Promise<number> {
  const started = performance.now();
  await socket.timeout(5_000).emitWithAck('system:ping');
  return Math.round((performance.now() - started) * 10) / 10;
}

/** `onChange` runs shortly after the server says something changed, and at most every 2 seconds while changes keep coming. */
export function onDataChange(onChange: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  // A random delay keeps every open screen from asking at the same instant.
  const changed = () => { timer ??= setTimeout(() => { timer = undefined; last = Date.now(); onChange(); }, Math.max(200 + Math.random() * 600, last + 2_000 - Date.now())); };
  socket.on('changed', changed);
  socket.on('connect', changed);
  return () => { clearTimeout(timer); socket.off('changed', changed); socket.off('connect', changed); };
}
