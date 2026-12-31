import { useCallback, useEffect, useRef, useState } from 'react';
import { useOnline } from './online.ts';
import { useLiveState } from './realtime.ts';

export interface Sync { phase: 'idle' | 'syncing' | 'done' | 'failed'; /** When it last finished */ at: number; again: () => void }

/**
 * Sends waiting records when there is a connection: on opening, on reconnecting, whenever a new one appears, and after a failure,
 * each time waiting longer. `send` returns how many it sent, and throws if the server gave no usable answer.
 */
export function useSync(name: string, waiting: number, send: () => Promise<number>): Sync {
  const online = useOnline();
  const live = useLiveState();
  const [state, setState] = useState<Pick<Sync, 'phase' | 'at'>>({ phase: 'idle', at: 0 });
  const now = useRef({ mounted: false, running: false, more: false, failures: 0, timer: undefined as ReturnType<typeof setTimeout> | undefined, send });
  useEffect(() => { now.current.send = send; });

  const again = useCallback(async () => {
    const c = now.current;
    if (c.running) { c.more = true; return; }
    clearTimeout(c.timer);
    if (!navigator.onLine || !c.mounted) return;
    c.running = true;
    let sent: number | null = 0;
    let total = 0;
    setState((s) => ({ ...s, phase: 'syncing' }));
    do {
      c.more = false;
      const run = () => c.send().catch(() => null);
      sent = await (navigator.locks ? navigator.locks.request(`atmos-sync:${name}`, run) : run()); // one tab at a time
      total += sent ?? 0;
    } while (c.more && sent !== null);
    c.running = false;
    c.failures = sent === null ? c.failures + 1 : 0;
    setState((s) => (sent === null ? { ...s, phase: 'failed' } : total ? { phase: 'done', at: Date.now() } : { ...s, phase: s.at ? 'done' : 'idle' }));
    if (sent === null && c.mounted) c.timer = setTimeout(() => void again(), Math.min(120_000, 2_500 * 2 ** c.failures) * (0.8 + Math.random() * 0.4));
  }, [name]);

  useEffect(() => { const c = now.current; c.mounted = true; return () => { c.mounted = false; clearTimeout(c.timer); }; }, []);
  useEffect(() => { if (waiting) void again(); }, [online, live, waiting, again]);
  return { ...state, again: () => void again() };
}
