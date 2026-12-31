import { randomBytes } from 'node:crypto';
import { invitationBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import { route, type Route } from '../../core/routes.ts';
import { hashToken } from '../../core/tokens.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { syncPasses } from '../passes/service.ts';
import { broadcast, first, found, holdersOf, idParam, log, notify, rows, rule, tx } from '../shared.ts';

const tokenParam = z.object({ token: z.string().regex(/^[\w-]{20,64}$/) });
const days = sql`(SELECT json_agg(d.label ORDER BY d.starts_at) FROM invitation_days x JOIN fest_days d ON d.id = x.fest_day_id WHERE x.invitation_id = i.id)`;

/** Places at a show already promised to invited guests, including invitations not answered yet. */
export const invitedPlaces = async (trx: Database, eventId: string) => (await found(trx, sql`SELECT count(*)::int AS n FROM guest_invitations
  WHERE event_id = ${eventId} AND revoked_at IS NULL AND (accepted_at IS NOT NULL OR expires_at > now())`, 'Invitations')).n as number;

/** Super Admin's until delegated (D7). The app sends no email: the inviter passes on the link, which is shown once. */
export function invitationRoutes({ db }: ModuleDeps): Route[] {
  const manage = { kind: 'permission', permission: 'invitations.manage' } as const;
  const guest = { kind: 'permission', permission: 'tickets.buy' } as const;
  const open = async (trx: Database, token: string, email: string) => {
    const i = await found(trx, sql`SELECT i.*, i.expires_at <= now() AS expired FROM guest_invitations i WHERE token_hash = ${hashToken(token)} FOR UPDATE`, 'Invitation');
    if (i.email.toLowerCase() !== email.toLowerCase()) throw new AppError(403, 'wrong_account', 'This invitation is for a different email address');
    if (i.revoked_at) throw rule('This invitation was withdrawn');
    if (!i.accepted_at && i.expired) throw rule('This invitation has expired. Ask for a new one');
    return i;
  };
  const emailOf = async (trx: Database, userId: string) => (await found(trx, sql`SELECT email FROM users WHERE id = ${userId}`, 'Account')).email as string;

  return [
    route({
      method: 'get', path: '/invitations', policy: manage,
      handler: () => rows(db, sql`SELECT i.id, i.name, i.email, i.category, e.title AS event, ${days} AS days, i.needs_accommodation AS "needsAccommodation", i.note, i.expires_at AS "expiresAt",
          CASE WHEN i.revoked_at IS NOT NULL THEN 'withdrawn' WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.expires_at <= now() THEN 'expired' ELSE 'waiting' END AS status
        FROM guest_invitations i LEFT JOIN events e ON e.id = i.event_id ORDER BY i.created_at DESC LIMIT 300`),
    }),
    /** What the form offers. */
    route({
      method: 'get', path: '/invitations/options', policy: manage,
      handler: async () => ({
        days: await rows(db, sql`SELECT id, label, starts_at AS "from" FROM fest_days WHERE ends_at > now() ORDER BY starts_at`),
        shows: await rows(db, sql`SELECT id, title, starts_at AS "from" FROM events WHERE kind = 'proshow' AND status NOT IN ('cancelled','completed') AND ends_at > now() ORDER BY starts_at`),
      }),
    }),
    route({
      method: 'post', path: '/invitations', policy: manage, body: invitationBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const dayIds = [...new Set(body.dayIds)];
        const chosen = await rows(trx, sql`SELECT ends_at FROM fest_days WHERE id = ANY(${dayIds}::uuid[]) AND ends_at > now()`);
        if (chosen.length !== dayIds.length) throw rule('Choose fest days that are not over');
        if (body.eventId) {
          await found(trx, sql`SELECT id FROM events WHERE id = ${body.eventId} AND kind = 'proshow' AND status NOT IN ('cancelled','completed') AND ends_at > now()`, 'Pro-show');
          if (!await first(trx, sql`SELECT 1 FROM events e JOIN fest_days d ON e.starts_at >= d.starts_at AND e.starts_at < d.ends_at WHERE e.id = ${body.eventId} AND d.id = ANY(${dayIds}::uuid[])`)) {
            throw rule('Choose the day of that show too, so they can enter campus');
          }
          // Locked, so two invitations cannot share the last free place.
          const a = await first(trx, sql`SELECT venue_limit - gold_quota - student_quota AS spare FROM proshow_allocations WHERE event_id = ${body.eventId} FOR UPDATE`);
          if (a && await invitedPlaces(trx, body.eventId) >= a.spare) throw rule('The venue has no places left outside the Gold and student quotas');
        }
        const token = randomBytes(24).toString('base64url');
        const row = await found(trx, sql`INSERT INTO guest_invitations (token_hash, name, email, category, event_id, invited_by, needs_accommodation, note, expires_at)
          VALUES (${hashToken(token)}, ${body.name}, ${body.email}, ${body.category}, ${body.eventId ?? null}, ${principal.userId}, ${body.needsAccommodation}, ${body.note ?? null},
            least(now() + interval '30 days', (SELECT max(ends_at) FROM fest_days WHERE id = ANY(${dayIds}::uuid[])))) RETURNING id, expires_at AS "expiresAt"`, 'Invitation');
        await sql`INSERT INTO invitation_days SELECT ${row.id}, unnest(${dayIds}::uuid[])`.execute(trx);
        await log(trx, req, principal, 'invitation.create', 'guest_invitation', row.id, { category: body.category });
        await broadcast(trx, 'invitations', ['admin', 'area:accommodation']);
        res.status(201);
        return { ...row, link: `/invite/${token}` };
      }),
    }),
    /** Also withdraws the passes it gave. */
    route({
      method: 'post', path: '/invitations/:id/revoke', policy: manage, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const i = await found(trx, sql`UPDATE guest_invitations SET revoked_at = now() WHERE id = ${params.id} AND revoked_at IS NULL RETURNING accepted_by`, 'Invitation');
        if (i.accepted_by) {
          await sql`UPDATE guest_profiles SET category = coalesce((SELECT category FROM guest_invitations WHERE accepted_by = ${i.accepted_by} AND revoked_at IS NULL ORDER BY accepted_at DESC LIMIT 1), 'visitor')
            WHERE user_id = ${i.accepted_by}`.execute(trx);
          await syncPasses(trx, i.accepted_by);
          await notify(trx, [i.accepted_by], { kind: 'passes', title: 'Your invitation was withdrawn', link: '/passes' });
        }
        await log(trx, req, principal, 'invitation.revoke', 'guest_invitation', params.id);
        await broadcast(trx, 'invitations', ['admin', 'area:accommodation']);
      }),
    }),

    // ---- The invited guest, signed in with the invited email address
    route({
      method: 'get', path: '/invite/:token', policy: guest, params: tokenParam,
      handler: ({ params, principal }) => tx(db, async (trx) => {
        const i = await open(trx, params.token, await emailOf(trx, principal.userId));
        return found(trx, sql`SELECT i.name, i.category, e.title AS event, ${days} AS days, i.needs_accommodation AS "needsAccommodation", i.accepted_at IS NOT NULL AS accepted
          FROM guest_invitations i LEFT JOIN events e ON e.id = i.event_id WHERE i.id = ${i.id}`, 'Invitation');
      }),
    }),
    route({
      method: 'post', path: '/invite/:token', policy: guest, params: tokenParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const i = await open(trx, params.token, await emailOf(trx, principal.userId));
        if (i.accepted_at) {
          if (i.accepted_by !== principal.userId) throw rule('This invitation has been used');
          return;
        }
        await sql`UPDATE guest_invitations SET accepted_at = now(), accepted_by = ${principal.userId} WHERE id = ${i.id}`.execute(trx);
        await sql`INSERT INTO guest_profiles (user_id, category) VALUES (${principal.userId}, ${i.category}) ON CONFLICT (user_id) DO UPDATE SET category = excluded.category`.execute(trx);
        await syncPasses(trx, principal.userId);
        await log(trx, req, principal, 'invitation.accept', 'guest_invitation', i.id);
        if (i.needs_accommodation) await notify(trx, await holdersOf(trx, 'accommodation.manage'), { kind: 'stay', title: `${i.name} needs accommodation`, ...(i.note && { body: i.note }), link: '/admin/accommodation' });
        await broadcast(trx, 'invitations', ['admin', 'area:accommodation']);
        await broadcast(trx, 'passes', [`user:${principal.userId}`]);
      }),
    }),
    route({
      method: 'get', path: '/me/invitations', policy: guest,
      handler: ({ principal }) => rows(db, sql`SELECT i.id, i.category, e.title AS event, ${days} AS days, i.needs_accommodation AS "needsAccommodation"
        FROM guest_invitations i LEFT JOIN events e ON e.id = i.event_id WHERE i.accepted_by = ${principal.userId} AND i.revoked_at IS NULL ORDER BY i.accepted_at`),
    }),
  ];
}
