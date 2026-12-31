import { randomUUID } from 'node:crypto';
import { loginBody, passwordBody, profileBody, registerGuestBody, registerStudentBody, type Session } from '@atmos/contracts';
import type { CookieOptions, Request, Response } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { AppError } from '../../core/errors.ts';
import { audit } from '../../core/audit.ts';
import { hashPassword, verifyPassword } from '../../core/password.ts';
import { loadPrincipal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import { hashToken, newRefreshToken, REFRESH_MS, signAccessToken } from '../../core/tokens.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast } from '../shared.ts';
import { describeMe, initialsOf } from './me.ts';

const COOKIE = 'atmos_refresh';
const signedOut = () => new AppError(401, 'unauthenticated', 'Sign in to continue');
const tooMany = () => new AppError(429, 'too_many_requests', 'Too many attempts. Wait 15 minutes');

export function authRoutes({ db, config, access }: ModuleDeps): Route[] {
  const cookie: CookieOptions = {
    httpOnly: true, secure: config.NODE_ENV === 'production', sameSite: 'strict', path: '/api/v1/auth',
  };
  // Compared against when an email is unknown, so timing does not reveal which accounts exist.
  const decoy = hashPassword(randomUUID());

  /** Cookie requests must come from our own pages. */
  function sameOrigin(req: Request) {
    const { origin, host } = req.headers;
    if (origin && origin !== config.WEB_ORIGIN && URL.parse(origin)?.host !== host) {
      throw new AppError(403, 'forbidden', 'Request from another site refused');
    }
  }

  async function issue(trx: Database, userId: string, familyId: string, req: Request, res: Response) {
    const token = newRefreshToken();
    const row = await trx.insertInto('sessions').values({
      user_id: userId, family_id: familyId, refresh_token_hash: hashToken(token),
      expires_at: new Date(Date.now() + REFRESH_MS), user_agent: req.headers['user-agent']?.slice(0, 300) ?? null,
    }).returning('id').executeTakeFirstOrThrow();
    res.cookie(COOKIE, token, { ...cookie, maxAge: REFRESH_MS });
    return row.id;
  }

  async function session(userId: string, familyId: string): Promise<Session> {
    const principal = await loadPrincipal(db, userId, familyId);
    if (!principal) throw signedOut();
    return { accessToken: await signAccessToken(config.JWT_SECRET, userId, familyId), me: await describeMe(db, principal) };
  }

  async function signIn(userId: string, req: Request, res: Response) {
    const familyId = randomUUID();
    await issue(db, userId, familyId, req, res);
    return session(userId, familyId);
  }

  const registrationLimit = rateLimit({
    windowMs: 3_600_000, limit: config.REGISTRATIONS_PER_HOUR, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, 'too_many_requests', 'Too many new accounts from this network. Try again in an hour')),
  });
  // Keyed by address and account, because campus Wi-Fi shares addresses.
  const loginLimit = rateLimit({
    windowMs: 900_000, limit: 10, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false,
    // Password changes carry no email, so the session token identifies them.
    keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}|${String(req.body?.email ?? req.headers.authorization ?? '').trim().toLowerCase()}`,
    handler: (_req, _res, next) => next(tooMany()),
  });

  async function register(
    role: 'student' | 'guest',
    input: { email: string; password: string; fullName: string; phone?: string | undefined; studentId?: string; organisation?: string | undefined },
    req: Request, res: Response,
  ) {
    const password_hash = await hashPassword(input.password);
    const id = await db.transaction().execute(async (trx) => {
      const user = await trx.insertInto('users').values({
        role_key: role, email: input.email, password_hash, full_name: input.fullName,
        initials: initialsOf(input.fullName), phone: input.phone ?? null, student_id: input.studentId ?? null,
      }).onConflict((oc) => oc.doNothing()).returning('id').executeTakeFirst();
      if (!user) throw new AppError(409, 'already_registered', 'An account with that email or student ID already exists');
      if (role === 'guest') {
        await trx.insertInto('guest_profiles').values({ user_id: user.id, organisation: input.organisation ?? null }).execute();
      }
      await audit(trx, req, { actorId: user.id, action: 'auth.register', entityType: 'user', entityId: user.id, details: { role } });
      await broadcast(trx, 'people', ['admin']);
      return user.id;
    });
    res.status(201);
    return signIn(id, req, res);
  }

  return [
    route({
      method: 'post', path: '/auth/register/student', policy: { kind: 'public' }, body: registerStudentBody, limiter: registrationLimit,
      handler: ({ body, req, res }) => {
        if (!body.email.endsWith(`@${config.STUDENT_EMAIL_DOMAIN}`)) {
          throw new AppError(400, 'invalid_request', 'Some fields are not valid',
            { email: [`Use your @${config.STUDENT_EMAIL_DOMAIN} address`] });
        }
        return register('student', body, req, res);
      },
    }),
    route({
      method: 'post', path: '/auth/register/guest', policy: { kind: 'public' }, body: registerGuestBody, limiter: registrationLimit,
      handler: ({ body, req, res }) => register('guest', body, req, res),
    }),
    route({
      method: 'post', path: '/auth/login', policy: { kind: 'public' }, body: loginBody, limiter: loginLimit,
      handler: async ({ body, req, res }) => {
        const user = await db.selectFrom('users').where('email', '=', body.email)
          .select(['id', 'password_hash', 'status']).executeTakeFirst();
        const ok = await verifyPassword(body.password, user?.password_hash ?? await decoy);
        if (!user || !ok || user.status !== 'active') {
          if (user) await audit(db, req, { actorId: null, action: 'auth.login_failed', entityType: 'user', entityId: user.id });
          throw new AppError(401, 'invalid_credentials', 'Email or password is incorrect');
        }
        await audit(db, req, { actorId: user.id, action: 'auth.login', entityType: 'user', entityId: user.id });
        return signIn(user.id, req, res);
      },
    }),
    route({
      method: 'post', path: '/auth/refresh', policy: { kind: 'public' },
      handler: async ({ req, res }) => {
        sameOrigin(req);
        const token: unknown = req.cookies?.[COOKIE];
        if (typeof token !== 'string') throw signedOut();
        const result = await db.transaction().execute(async (trx) => {
          const current = await trx.selectFrom('sessions').where('refresh_token_hash', '=', hashToken(token))
            .selectAll().forUpdate().executeTakeFirst();
          if (!current) return null;
          if (current.revoked_at) {
            // A used token coming back means it was copied: end every session it led to.
            if (current.replaced_by) {
              await trx.updateTable('sessions').set({ revoked_at: new Date() })
                .where('family_id', '=', current.family_id).where('revoked_at', 'is', null).execute();
              await audit(trx, req, { actorId: null, action: 'auth.refresh_reuse', entityType: 'user', entityId: current.user_id });
              return { reused: current.family_id };
            }
            return null;
          }
          if (new Date(current.expires_at) <= new Date()) return null;
          const next = await issue(trx, current.user_id, current.family_id, req, res);
          await trx.updateTable('sessions').set({ revoked_at: new Date(), replaced_by: next }).where('id', '=', current.id).execute();
          return { userId: current.user_id, familyId: current.family_id };
        });
        if (!result || 'reused' in result) {
          if (result) access.signedOut(result.reused!);
          res.clearCookie(COOKIE, cookie);
          throw signedOut();
        }
        return session(result.userId, result.familyId);
      },
    }),
    route({
      method: 'post', path: '/auth/logout', policy: { kind: 'public' },
      handler: async ({ req, res }) => {
        sameOrigin(req);
        const token: unknown = req.cookies?.[COOKIE];
        if (typeof token === 'string') {
          const current = await db.selectFrom('sessions').where('refresh_token_hash', '=', hashToken(token))
            .select(['family_id', 'user_id']).executeTakeFirst();
          if (current) {
            await db.updateTable('sessions').set({ revoked_at: new Date() })
              .where('family_id', '=', current.family_id).where('revoked_at', 'is', null).execute();
            await audit(db, req, { actorId: current.user_id, action: 'auth.logout', entityType: 'user', entityId: current.user_id });
            access.signedOut(current.family_id);
          }
        }
        res.clearCookie(COOKIE, cookie);
      },
    }),
    route({
      method: 'get', path: '/me', policy: { kind: 'self', beforePasswordChange: true },
      handler: ({ principal }) => describeMe(db, principal),
    }),
    route({
      method: 'patch', path: '/me', policy: { kind: 'self' }, body: profileBody,
      handler: async ({ body, principal, req }) => {
        await db.transaction().execute(async (trx) => {
          await trx.updateTable('users').set({
            full_name: body.fullName, initials: initialsOf(body.fullName), phone: body.phone || null,
          }).where('id', '=', principal.userId).execute();
          await audit(trx, req, { actorId: principal.userId, action: 'profile.update', entityType: 'user', entityId: principal.userId });
        });
        return describeMe(db, principal);
      },
    }),
    route({
      method: 'post', path: '/me/password', policy: { kind: 'self', beforePasswordChange: true }, body: passwordBody, limiter: loginLimit,
      handler: async ({ body, principal, req }) => {
        const user = await db.selectFrom('users').where('id', '=', principal.userId).select('password_hash').executeTakeFirstOrThrow();
        if (!await verifyPassword(body.currentPassword, user.password_hash)) {
          throw new AppError(400, 'invalid_request', 'Some fields are not valid', { currentPassword: ['That is not your current password'] });
        }
        if (body.newPassword === body.currentPassword) {
          throw new AppError(400, 'invalid_request', 'Some fields are not valid', { newPassword: ['Choose a different password'] });
        }
        const password_hash = await hashPassword(body.newPassword);
        const others = await db.transaction().execute(async (trx) => {
          await trx.updateTable('users').set({ password_hash, must_change_password: false }).where('id', '=', principal.userId).execute();
          const ended = await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', principal.userId)
            .where('family_id', '!=', principal.sessionId).where('revoked_at', 'is', null).returning('family_id').execute();
          await audit(trx, req, { actorId: principal.userId, action: 'auth.password_change', entityType: 'user', entityId: principal.userId });
          return ended;
        });
        others.forEach((s) => access.signedOut(s.family_id));
      },
    }),
  ];
}
