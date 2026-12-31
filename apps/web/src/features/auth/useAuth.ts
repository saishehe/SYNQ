import type { Me, Session } from '@atmos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { noAnswer, refreshSession, request, setToken } from '../../lib/api.ts';
import { clearGate } from '../../lib/gateStore.ts';
import { forgetMe, rememberedMe, rememberMe, scannerKey } from '../../lib/local.ts';
import { identify, onAccessChange, reconnect, useLiveState } from '../../lib/realtime.ts';
import { unsent } from '../../lib/unsent.ts';

const ME = ['me'];
/** True while the screens rest on what this device remembers, because the server could not be asked. */
let unchecked = false;

async function whoAmI(): Promise<Me | null> {
  try {
    const me = (await refreshSession())?.me ?? null;
    if (me) rememberMe(me); else forgetMe();
    if (unchecked) { unchecked = false; reconnect(); } else if (me) identify();
    return me;
  } catch (err) {
    const me = noAnswer(err) ? rememberedMe() : null;
    if (!me) throw err;
    unchecked = true;
    return me;
  }
}

/** `me` is undefined while checking, and null when signed out. */
export function useAuth() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ME, staleTime: Infinity, retry: 1, queryFn: whoAmI,
  });

  /** Anything cached for the previous person is dropped, which matters on shared devices. */
  const become = useCallback((session: Session | null) => {
    setToken(session?.accessToken ?? null);
    unchecked = false;
    if (session) rememberMe(session.me); else forgetMe();
    client.removeQueries({ predicate: (q) => q.queryKey[0] !== ME[0] });
    client.setQueryData<Me | null>(ME, session?.me ?? null);
    reconnect();
  }, [client]);

  return {
    me: query.data,
    failed: query.isError,
    signIn: async (path: string, body: unknown) => {
      const session = await request<Session>('POST', path, body);
      become(session);
      return session.me;
    },
    signOut: async () => {
      const id = query.data!.id;
      const waiting = await unsent(id);
      if (waiting) throw new Error(`${waiting} ${waiting === 1 ? 'record on this device has' : 'records on this device have'} not reached the server. Connect and sync before signing out`);
      // The session lives in a cookie only the server can clear, so signing out offline would not be real.
      await request('POST', '/auth/logout').catch((err: unknown) => { throw noAnswer(err) ? new Error('You need a connection to sign out') : err; });
      localStorage.removeItem(scannerKey(id));
      await clearGate(id).catch(() => {});
      become(null);
    },
    reload: () => client.invalidateQueries({ queryKey: ME }),
  };
}

/** Mounted once: reloads access as soon as the server says it changed. */
export function useAccessUpdates() {
  const client = useQueryClient();
  useEffect(() => onAccessChange(() => client.invalidateQueries()), [client]);
  const live = useLiveState();
  useEffect(() => { if (live === 'online' && unchecked) void client.invalidateQueries({ queryKey: ME }); }, [live, client]);
}
