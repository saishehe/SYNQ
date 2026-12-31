import { decisionBody, eventBody, performerBody, proshowBody, quotaBody, requirementBody, reviewBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import { syncPasses } from '../passes/service.ts';
import { invitedPlaces } from '../invitations/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { first, found, holdersOf, idParam, log, notify, rows, rule, tx, workflowOf } from '../shared.ts';
import { syncWorkflow } from '../workflow/engine.ts';
import {
  cancelEvent, eventsChanged, openApprovedEvent, publishEvent, reviewEvent, reviewProshow, startEventWorkflow, submitProshow, tellSavers,
} from './service.ts';

export const eventColumns = sql`e.id, e.kind, e.title, e.description, e.status, e.starts_at AS "from", e.ends_at AS "to",
  e.space_id AS "spaceId", s.name AS venue, e.poster_id AS "posterId", e.review_note AS "reviewNote", e.gold_eligible AS "goldEligible",
  e.needs_wallet AS "needsWallet", c.name AS club, e.club_id AS "clubId",
  (SELECT status FROM reservations r WHERE r.event_id = e.id AND r.space_id = e.space_id AND r.status IN ('requested','confirmed','rejected')
    ORDER BY r.created_at DESC LIMIT 1) AS "venueStatus",
  ${workflowOf(sql`i.subject_type = 'event' AND i.subject_id = e.id`)}`;
/** Without review notes and internal progress */
export const publicEventColumns = sql`e.id, e.kind, e.title, e.description, e.status, e.starts_at AS "from", e.ends_at AS "to", s.name AS venue,
  e.poster_id AS "posterId", e.gold_eligible AS "goldEligible", c.name AS club, e.club_id AS "clubId"`;
export const eventFrom = sql`events e LEFT JOIN spaces s ON s.id = e.space_id LEFT JOIN clubs c ON c.id = e.club_id`;

const clubParams = z.object({ id: z.uuid(), eventId: z.uuid().optional() });

export function eventRoutes({ db }: ModuleDeps): Route[] {
  const changed = eventsChanged;

  /** A new poster must be your own upload; keeping the current one is allowed. */
  async function checkPoster(trx: Database, posterId: string | undefined, p: Principal, current?: string | null) {
    if (posterId && posterId !== current) {
      await found(trx, sql`SELECT id FROM attachments WHERE id = ${posterId} AND uploaded_by = ${p.userId}`, 'Poster');
    }
  }

  const owned = (trx: Database, clubId: string, eventId: string) =>
    found(trx, sql`SELECT * FROM events WHERE id = ${eventId} AND club_id = ${clubId} FOR UPDATE`, 'Event');

  /** An event DoRA runs itself, not a club's submission. */
  async function departmentEvent(trx: Database, id: string) {
    const e = await found(trx, sql`SELECT * FROM events WHERE id = ${id} AND kind = 'cultural' AND club_id IS NULL FOR UPDATE`, 'Event');
    if (e.status === 'cancelled') throw rule('This event was cancelled');
    return e;
  }

  const club = { kind: 'club', permission: 'events.propose' } as const;
  const review = { kind: 'permission', permission: 'events.review' } as const;
  const dope = { kind: 'permission', permission: 'proshows.manage' } as const;
  const proshow = (trx: Database, id: string) => found(trx, sql`SELECT * FROM events WHERE id = ${id} AND kind = 'proshow' FOR UPDATE`, 'Pro-show');

  return [
    // ---- Cultural clubs
    route({
      method: 'post', path: '/clubs/:id/events', policy: club, params: clubParams, body: eventBody,
      handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
        await checkPoster(trx, body.posterId, principal);
        const row = await found(trx, sql`INSERT INTO events (kind, club_id, created_by, title, description, starts_at, ends_at, space_id, poster_id)
          VALUES ('cultural', ${params.id}, ${principal.userId}, ${body.title}, ${body.description ?? null}, ${body.from}, ${body.to},
            ${body.spaceId ?? null}, ${body.posterId ?? null}) RETURNING id`, 'Event');
        await log(trx, req, principal, 'event.create', 'event', row.id);
        await changed(trx, params.id);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'put', path: '/clubs/:id/events/:eventId', policy: club, params: clubParams, body: eventBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const e = await owned(trx, params.id, params.eventId!);
        if (['cancelled', 'completed'].includes(e.status)) throw rule('A cancelled event cannot be edited');
        await checkPoster(trx, body.posterId, principal, e.poster_id);
        const moved = +e.starts_at !== Date.parse(body.from) || +e.ends_at !== Date.parse(body.to) || e.space_id !== (body.spaceId ?? null);
        const wasApproved = ['approved', 'published'].includes(e.status);
        // Any change to an approved event goes back to DoRA.
        await sql`UPDATE events SET title = ${body.title}, description = ${body.description ?? null}, starts_at = ${body.from}, ends_at = ${body.to},
          space_id = ${body.spaceId ?? null}, poster_id = ${body.posterId ?? null}, revision = revision + 1,
          status = ${wasApproved ? 'submitted' : e.status}, approved_by = NULL, published_at = NULL WHERE id = ${e.id}`.execute(trx);
        if (wasApproved) {
          if (moved) await sql`UPDATE reservations SET status = 'cancelled' WHERE event_id = ${e.id} AND status IN ('requested','held','confirmed')`.execute(trx);
          await tellSavers(trx, e.id, `${e.title} changed and is awaiting approval`);
        }
        await log(trx, req, principal, 'event.update', 'event', e.id);
        // Approval of an earlier version does not carry over: every step runs again.
        if (wasApproved) await startEventWorkflow(trx, principal.userId, { id: e.id, kind: e.kind, title: body.title });
        else await syncWorkflow(trx, principal.userId, 'event', e.id);
        await changed(trx, params.id);
      }),
    }),
    route({
      method: 'post', path: '/clubs/:id/events/:eventId/submit', policy: club, params: clubParams,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const e = await owned(trx, params.id, params.eventId!);
        if (!['draft', 'changes_requested'].includes(e.status)) throw rule('Only a draft can be submitted');
        if (!e.starts_at) throw rule('Set the date and time first');
        await sql`UPDATE events SET status = 'submitted', review_note = NULL WHERE id = ${e.id}`.execute(trx);
        await log(trx, req, principal, 'event.submit', 'event', e.id);
        await startEventWorkflow(trx, principal.userId, { id: e.id, kind: e.kind, title: e.title });
        await changed(trx, params.id);
      }),
    }),
    route({
      method: 'post', path: '/clubs/:id/events/:eventId/cancel', policy: club, params: clubParams,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const e = await owned(trx, params.id, params.eventId!);
        if (e.status === 'cancelled') throw rule('Already cancelled');
        await cancelEvent(trx, req, principal, e);
      }),
    }),

    // ---- DoRA
    route({
      method: 'get', path: '/review/events', policy: review,
      handler: () => rows(db, sql`SELECT ${eventColumns},
        (SELECT string_agg(o.title, ', ') FROM events o WHERE o.id <> e.id AND o.space_id = e.space_id AND o.status IN ('submitted','approved','published')
          AND tstzrange(o.starts_at, o.ends_at) && tstzrange(e.starts_at, e.ends_at)) AS clashes
        FROM ${eventFrom} WHERE e.kind = 'cultural' AND e.status <> 'draft' ORDER BY e.status = 'submitted' DESC, e.starts_at LIMIT 200`),
    }),
    // DoRA's own events need no second approval, but still wait for the venue's owner.
    route({
      method: 'post', path: '/review/events', policy: review, body: eventBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        await checkPoster(trx, body.posterId, principal);
        const row = await found(trx, sql`INSERT INTO events (kind, department_id, created_by, approved_by, status, title, description, starts_at, ends_at, space_id, poster_id)
          VALUES ('cultural', (SELECT id FROM departments WHERE key = 'dora'), ${principal.userId}, ${principal.userId}, 'approved', ${body.title},
            ${body.description ?? null}, ${body.from}, ${body.to}, ${body.spaceId ?? null}, ${body.posterId ?? null}) RETURNING id`, 'Event');
        await log(trx, req, principal, 'event.create', 'event', row.id);
        await openApprovedEvent(trx, principal, { id: row.id, kind: 'cultural', title: body.title });
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'put', path: '/review/events/:id', policy: review, params: idParam, body: eventBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const e = await departmentEvent(trx, params.id);
        await checkPoster(trx, body.posterId, principal, e.poster_id);
        const moved = +e.starts_at !== Date.parse(body.from) || +e.ends_at !== Date.parse(body.to) || e.space_id !== (body.spaceId ?? null);
        // A new time or place, or one that was refused, goes through the venue and security steps again.
        const restart = moved || e.status === 'changes_requested';
        await sql`UPDATE events SET title = ${body.title}, description = ${body.description ?? null}, starts_at = ${body.from}, ends_at = ${body.to},
          space_id = ${body.spaceId ?? null}, poster_id = ${body.posterId ?? null}, revision = revision + 1, review_note = NULL,
          status = ${restart ? 'approved' : e.status}, approved_by = ${principal.userId}, published_at = ${restart ? null : e.published_at} WHERE id = ${e.id}`.execute(trx);
        await log(trx, req, principal, 'event.update', 'event', e.id);
        if (restart) {
          await openApprovedEvent(trx, principal, { id: e.id, kind: e.kind, title: body.title });
          await tellSavers(trx, e.id, `${body.title} has a new time or venue`);
        } else await syncWorkflow(trx, principal.userId, 'event', e.id);
        await changed(trx);
      }),
    }),
    route({
      method: 'post', path: '/review/events/:id/cancel', policy: review, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const e = await departmentEvent(trx, params.id);
        await cancelEvent(trx, req, principal, e);
      }),
    }),
    route({
      method: 'get', path: '/review/schedule', policy: review,
      handler: () => rows(db, sql`SELECT i.id, c.name AS club, i.kind, i.title, i.starts_at AS "from", i.ends_at AS "to"
        FROM operational_schedule_items i JOIN clubs c ON c.id = i.club_id ORDER BY i.starts_at`),
    }),
    route({
      method: 'post', path: '/review/events/:id', policy: review, params: idParam, body: reviewBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => reviewEvent(trx, req, principal, params.id, body.decision, body.note)),
    }),
    route({
      method: 'post', path: '/review/events/:id/publish', policy: review, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`SELECT id FROM events WHERE id = ${params.id} AND kind = 'cultural'`, 'Event');
        await publishEvent(trx, req, principal, params.id);
      }),
    }),

    // ---- DoPE
    route({
      method: 'get', path: '/proshows', policy: dope,
      handler: () => rows(db, sql`SELECT ${eventColumns}, a.venue_limit AS "venueLimit", a.gold_quota AS "goldQuota", a.student_quota AS "studentQuota",
        a.student_claimed AS "studentClaimed",
        coalesce((SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'arrivesAt', ep.arrives_at, 'departsAt', ep.departs_at) ORDER BY p.name)
          FROM event_performers ep JOIN performers p ON p.id = ep.performer_id WHERE ep.event_id = e.id), '[]') AS performers,
        coalesce((SELECT json_agg(json_build_object('id', q.id, 'kind', q.kind, 'details', q.details, 'quantity', q.quantity) ORDER BY q.kind)
          FROM event_requirements q WHERE q.event_id = e.id), '[]') AS requirements,
        ARRAY(SELECT g.name || ', ' || d.label FROM entry_windows w JOIN gates g ON g.id = w.gate_id JOIN fest_days d ON d.id = w.fest_day_id
          WHERE w.event_id = e.id ORDER BY w.opens_at) AS gates
        FROM ${eventFrom} LEFT JOIN proshow_allocations a ON a.event_id = e.id WHERE e.kind = 'proshow' ORDER BY e.starts_at`),
    }),
    route({
      method: 'post', path: '/proshows', policy: dope, body: proshowBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        await checkPoster(trx, body.posterId, principal);
        const row = await found(trx, sql`INSERT INTO events (kind, department_id, created_by, title, description, starts_at, ends_at, space_id, poster_id, gold_eligible, needs_wallet)
          VALUES ('proshow', (SELECT id FROM departments WHERE key = 'dope'), ${principal.userId}, ${body.title}, ${body.description ?? null},
            ${body.from}, ${body.to}, ${body.spaceId ?? null}, ${body.posterId ?? null}, ${body.goldEligible}, ${body.needsWallet}) RETURNING id`, 'Pro-show');
        await log(trx, req, principal, 'proshow.create', 'event', row.id);
        await startEventWorkflow(trx, principal.userId, { id: row.id, kind: 'proshow', title: body.title });
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'put', path: '/proshows/:id', policy: dope, params: idParam, body: proshowBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const e = await proshow(trx, params.id);
        if (e.status === 'cancelled') throw rule('A cancelled show cannot be edited');
        await checkPoster(trx, body.posterId, principal, e.poster_id);
        const moved = +e.starts_at !== Date.parse(body.from) || +e.ends_at !== Date.parse(body.to) || e.space_id !== (body.spaceId ?? null);
        // A new time or place needs approving again, from the plan onwards.
        const restart = moved && !['draft', 'changes_requested'].includes(e.status);
        await sql`UPDATE events SET title = ${body.title}, description = ${body.description ?? null}, starts_at = ${body.from}, ends_at = ${body.to},
          space_id = ${body.spaceId ?? null}, poster_id = ${body.posterId ?? null}, gold_eligible = ${body.goldEligible}, needs_wallet = ${body.needsWallet},
          revision = revision + 1, status = ${restart ? 'draft' : e.status}, approved_by = ${restart ? null : e.approved_by},
          published_at = ${restart ? null : e.published_at} WHERE id = ${e.id}`.execute(trx);
        await log(trx, req, principal, 'proshow.update', 'event', e.id);
        if (moved) await sql`UPDATE reservations SET status = 'cancelled' WHERE event_id = ${e.id} AND status IN ('requested','held','confirmed')`.execute(trx);
        if (restart) {
          await startEventWorkflow(trx, principal.userId, { id: e.id, kind: e.kind, title: body.title });
          await tellSavers(trx, e.id, `${body.title} is being rearranged`);
        } else await syncWorkflow(trx, principal.userId, 'event', e.id);
        await changed(trx);
      }),
    }),
    route({
      method: 'post', path: '/proshows/:id/submit', policy: dope, params: idParam,
      handler: ({ params, principal, req }) => tx(db, (trx) => submitProshow(trx, req, principal, params.id)),
    }),
    // Super Admin's check on DoPE.
    route({
      method: 'post', path: '/proshows/:id/decision', policy: { kind: 'permission', permission: 'events.manage' }, params: idParam, body: decisionBody,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => reviewProshow(trx, req, principal, params.id, body.decision, body.note)),
    }),
    route({
      method: 'post', path: '/proshows/:id/publish', policy: dope, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await proshow(trx, params.id);
        await publishEvent(trx, req, principal, params.id);
      }),
    }),
    route({
      method: 'post', path: '/proshows/:id/cancel', policy: dope, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const e = await proshow(trx, params.id);
        if (e.status === 'cancelled') throw rule('Already cancelled');
        await sql`UPDATE proshow_claims SET status = 'cancelled' WHERE event_id = ${e.id} AND status = 'active'`.execute(trx);
        await sql`UPDATE proshow_allocations SET student_claimed = 0 WHERE event_id = ${e.id}`.execute(trx);
        await cancelEvent(trx, req, principal, e);
        await syncPasses(trx);
      }),
    }),
    route({
      method: 'put', path: '/proshows/:id/quota', policy: { kind: 'permission', permission: 'proshows.allocate' }, params: idParam, body: quotaBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        await proshow(trx, params.id);
        const used = await first(trx, sql`SELECT student_claimed, gold_reserved FROM proshow_allocations WHERE event_id = ${params.id} FOR UPDATE`);
        if (used && (body.studentQuota < used.student_claimed || body.goldQuota < used.gold_reserved)) throw rule('More places than that are already taken');
        const invited = await invitedPlaces(trx, params.id);
        if (body.goldQuota + body.studentQuota + invited > body.venueLimit) throw rule(`Leave ${invited} places in the venue for invited guests`);
        await sql`INSERT INTO proshow_allocations (event_id, venue_limit, gold_quota, student_quota)
          VALUES (${params.id}, ${body.venueLimit}, ${body.goldQuota}, ${body.studentQuota})
          ON CONFLICT (event_id) DO UPDATE SET venue_limit = excluded.venue_limit, gold_quota = excluded.gold_quota, student_quota = excluded.student_quota`.execute(trx);
        await log(trx, req, principal, 'proshow.quota', 'event', params.id, body);
        await syncWorkflow(trx, principal.userId, 'event', params.id);
        await changed(trx);
      }),
    }),
    route({
      method: 'post', path: '/proshows/:id/performers', policy: dope, params: idParam, body: performerBody,
      handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
        await proshow(trx, params.id);
        const performer = await found(trx, sql`INSERT INTO performers (name) VALUES (${body.name}) RETURNING id`, 'Performer');
        await sql`INSERT INTO event_performers (event_id, performer_id, arrives_at, departs_at)
          VALUES (${params.id}, ${performer.id}, ${body.arrivesAt ?? null}, ${body.departsAt ?? null})`.execute(trx);
        await log(trx, req, principal, 'proshow.performer_add', 'event', params.id);
        await changed(trx);
        res.status(201);
        return performer;
      }),
    }),
    route({
      method: 'delete', path: '/proshows/:id/performers/:performerId', policy: dope, params: z.object({ id: z.uuid(), performerId: z.uuid() }),
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`DELETE FROM event_performers WHERE event_id = ${params.id} AND performer_id = ${params.performerId} RETURNING performer_id`, 'Performer');
        await log(trx, req, principal, 'proshow.performer_remove', 'event', params.id);
        await changed(trx);
      }),
    }),
    route({
      method: 'post', path: '/proshows/:id/requirements', policy: dope, params: idParam, body: requirementBody,
      handler: ({ params, body, principal, req, res }) => tx(db, async (trx) => {
        const e = await proshow(trx, params.id);
        const row = await found(trx, sql`INSERT INTO event_requirements (event_id, kind, details, quantity)
          VALUES (${params.id}, ${body.kind}, ${body.details}, ${body.quantity ?? null}) RETURNING id`, 'Requirement');
        await log(trx, req, principal, 'proshow.requirement_add', 'event', params.id, body);
        if (['security', 'gate'].includes(body.kind)) await notify(trx, await holdersOf(trx, 'gates.manage'), { kind: 'events', title: `${e.title}: new ${body.kind} requirement` });
        await changed(trx);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'delete', path: '/proshows/:id/requirements/:requirementId', policy: dope, params: z.object({ id: z.uuid(), requirementId: z.uuid() }),
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        await found(trx, sql`DELETE FROM event_requirements WHERE id = ${params.requirementId} AND event_id = ${params.id} RETURNING id`, 'Requirement');
        await log(trx, req, principal, 'proshow.requirement_remove', 'event', params.id);
        await changed(trx);
      }),
    }),
  ];
}
