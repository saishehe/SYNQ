import type { Me } from '@atmos/contracts';
import { Navigate, Outlet, useLocation, useParams } from 'react-router';
import { Page } from '../design/Page.tsx';
import { useAuth } from '../features/auth/useAuth.ts';

/** Keeps people off screens they cannot use. This is a convenience: the server is what enforces access. */
export function RequireAccess({ allow }: { allow: (me: Me, params: Record<string, string | undefined>) => boolean }) {
  const { me, failed } = useAuth();
  const params = useParams();
  const { pathname } = useLocation();
  if (failed) return <Page title="Cannot reach the server">Check your connection and reload.</Page>;
  if (me === undefined) return <p className="py-12 text-muted">Loading</p>;
  if (me === null) return <Navigate to="/login" replace state={/^\/(pay|invite|join)\//.test(pathname) ? { from: pathname } : null} />; // back to a scanned code or an invitation after signing in
  if (me.mustChangePassword && pathname !== '/profile') return <Navigate to="/profile" replace />;
  if (!allow(me, params)) return <Page title="No access">Your account cannot open this page.</Page>;
  return <Outlet />;
}
