import type { Permission } from '@atmos/contracts';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { z } from 'zod';
import type { Database } from '../db/client.ts';
import { AppError } from './errors.ts';
import { holds, loadPrincipal, type Principal } from './principal.ts';
import { verifyAccessToken } from './tokens.ts';

/**
 * Every API route declares who may call it. There is no default:
 * a route cannot be registered without a policy.
 */
export type Policy =
  | { kind: 'public' }
  /** Any signed-in user, acting on their own account. */
  | { kind: 'self'; beforePasswordChange?: boolean }
  | { kind: 'permission'; permission: Permission }
  /** Needs the permission inside the department named by :key. */
  | { kind: 'department'; permission: Permission }
  /** Needs the permission inside the club named by :id. */
  | { kind: 'club'; permission: Permission }
  /** Needs to be delegated the area named by :key, directly or through a department. */
  | { kind: 'area'; permission: Permission }
  /** Vendor accounts only. The stall comes from the session, never from the request. */
  | { kind: 'vendor' };

type Schema = z.ZodType;
export interface Route<B extends Schema = Schema, Q extends Schema = Schema, P extends Schema = Schema> {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  policy: Policy;
  body?: B;
  query?: Q;
  params?: P;
  limiter?: RequestHandler;
  handler: (ctx: {
    body: z.infer<B>; query: z.infer<Q>; params: z.infer<P>; principal: Principal; req: Request; res: Response;
  }) => Promise<unknown>;
}

export const route = <B extends Schema, Q extends Schema, P extends Schema>(r: Route<B, Q, P>): Route => r as unknown as Route;

const forbidden = () => new AppError(403, 'forbidden', 'You do not have access to this');

async function authorise(db: Database, secret: string, policy: Exclude<Policy, { kind: 'public' }>, req: Request): Promise<Principal> {
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  const claims = token ? await verifyAccessToken(secret, token) : null;
  const principal = claims ? await loadPrincipal(db, claims.userId, claims.sessionId) : null;
  if (!principal) throw new AppError(401, 'unauthenticated', 'Sign in to continue');
  if (principal.mustChangePassword && !(policy.kind === 'self' && policy.beforePasswordChange)) {
    throw new AppError(403, 'password_change_required', 'Set a new password to continue');
  }
  const admin = principal.role === 'super_admin';
  const param = (name: string) => String(req.params[name] ?? '');
  let allowed = false;
  switch (policy.kind) {
    case 'self': allowed = true; break;
    case 'permission': allowed = holds(principal, policy.permission); break;
    case 'department':
      allowed = (admin && principal.permissions.has(policy.permission))
        || !!principal.departments.get(param('key'))?.permissions.has(policy.permission);
      break;
    case 'club':
      allowed = (admin && principal.permissions.has(policy.permission))
        || !!principal.clubs.get(param('id'))?.permissions.has(policy.permission);
      break;
    case 'area': {
      if (admin || principal.areas.has(param('key'))) { allowed = true; break; }
      const ids = [...principal.departments.values()].filter((d) => d.permissions.has(policy.permission)).map((d) => d.id);
      allowed = ids.length > 0 && !!await db.selectFrom('operational_areas').where('key', '=', param('key'))
        .where('delegated_department_id', 'in', ids).select('id').executeTakeFirst();
      break;
    }
    case 'vendor': allowed = principal.role === 'vendor' && principal.permissions.has('vendor.operate') && !!principal.vendor; break;
  }
  if (!allowed) throw forbidden();
  return principal;
}

export function register(router: Router, db: Database, secret: string, routes: Route[]): void {
  for (const r of routes) {
    const run: RequestHandler = async (req, res) => {
      // Access is decided before input is read, so outsiders learn nothing about its shape.
      const principal = r.policy.kind === 'public' ? undefined : await authorise(db, secret, r.policy, req);
      res.set('Cache-Control', 'no-store');
      const result = await r.handler({
        body: r.body?.parse(req.body), query: r.query?.parse(req.query), params: r.params?.parse(req.params),
        principal: principal as Principal, req, res,
      });
      if (res.headersSent) return;
      if (result === undefined) res.status(204).end();
      else res.json(result);
    };
    router[r.method](r.path, ...(r.limiter ? [r.limiter, run] : [run]));
  }
}
