import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Button } from '../design/Form.tsx';
import { Problem } from '../design/Notice.tsx';
import { StatusDot, type Tone } from '../design/StatusDot.tsx';
import { useGet } from '../features/admin/shared.ts';
import { useAccessUpdates, useAuth } from '../features/auth/useAuth.ts';
import { applyUpdate, usePwa } from '../lib/pwa.ts';
import { type LiveState, onDataChange, useLiveState } from '../lib/realtime.ts';
import { workspaceAt, workspacesFor } from './workspaces.ts';

const live: Record<LiveState, { tone: Tone; label: string }> = {
  connecting: { tone: 'idle', label: 'Connecting' },
  online: { tone: 'good', label: 'Online' },
  offline: { tone: 'bad', label: 'Offline' },
};

/** Reloads what is on screen when the server says something changed. */
function useDataUpdates(signedIn: boolean) {
  const client = useQueryClient();
  useEffect(() => {
    if (!signedIn) return;
    return onDataChange(() => void client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'me' }));
  }, [client, signedIn]);
}

function Unread() {
  const count = useGet<{ read: boolean }[]>('/notifications').data?.filter((n) => !n.read).length ?? 0;
  return (
    <NavLink to="/notifications" className="py-2 text-muted hover:text-ink">
      Alerts{count > 0 && <span className="ml-1 rounded bg-ember px-1.5 text-ground">{count}</span>}
    </NavLink>
  );
}

export function AppShell() {
  const connection = useLiveState();
  const { tone, label } = live[connection];
  const { me, signOut } = useAuth();
  useAccessUpdates();
  useDataUpdates(!!me);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { update } = usePwa();
  const [problem, setProblem] = useState('');
  useEffect(() => setProblem(''), [connection, pathname]); // why signing out failed no longer holds
  const spaces = me ? workspacesFor(me) : [];
  const current = workspaceAt(spaces, pathname) ?? spaces[0];
  const nav = current?.nav ?? [{ to: '/', label: 'Home' }, { to: '/map', label: 'Campus map' }, { to: '/status', label: 'System status' }];
  const link = ({ isActive }: { isActive: boolean }) => `py-2 transition-colors ${isActive ? 'text-ink' : 'text-muted hover:text-ink'}`;

  const full = pathname === '/map'; // the map uses the whole screen

  return (
    <div className={`flex flex-col ${full ? 'h-dvh' : 'mx-auto min-h-dvh max-w-6xl px-5 sm:px-8'}`}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:bg-panel focus:p-3">
        Skip to content
      </a>
      <header className={full ? 'px-5 sm:px-8' : 'border-b border-line'}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-4 sm:gap-x-4 text-sm">
          <Link to="/" className="display mr-auto text-lg">ATMOS</Link>
          <p role="status" className="flex items-center gap-2 text-muted"><StatusDot tone={tone} />{label}</p>
          {spaces.length > 1 && (
            <select aria-label="Workspace" value={current?.id} className="min-h-9 rounded border border-line bg-panel px-2"
              onChange={(e) => void navigate(spaces.find((w) => w.id === e.target.value)!.home)}>
              {spaces.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
          )}
          {me ? (
            <>
              <Unread />
              <NavLink to="/profile" className={link}>Profile</NavLink>
              <button type="button" className="py-2 text-muted hover:text-ink"
                onClick={() => { setProblem(''); void signOut().then(() => navigate('/login'), (e: Error) => setProblem(e.message)); }}>Sign out</button>
            </>
          ) : me === null && <NavLink to="/login" className={link}>Sign in</NavLink>}
        </div>
        <nav aria-label="Main" className="flex gap-x-5 overflow-x-auto whitespace-nowrap pb-1 text-sm sm:flex-wrap">
          {nav.map((item) => <NavLink key={item.to} to={item.to} end className={link}>{item.label}</NavLink>)}
        </nav>
      </header>
      {problem && <div className="pt-4"><Problem message={problem} /></div>}
      {update && (
        <p role="status" className="flex flex-wrap items-center gap-3 pt-4 text-sm">
          A new version of ATMOS is ready. <Button onClick={applyUpdate}>Update now</Button>
        </p>
      )}
      <main id="main" className="flex flex-1 flex-col"><Outlet /></main>
    </div>
  );
}
