import { saveBody } from '@atmos/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { syncPasses } from '../passes/service.ts';
import { publicEventColumns, eventFrom } from '../events/routes.ts';
import { broadcast, first, found, idParam, log, rows, rule, tx, type Row } from '../shared.ts';

/** Which kind of entry this person has at an event. Null: a guest without a ticket or invitation for it. */
async function categoryOf(db: Database, p: Principal, event: Row): Promise<string | null> {
  if (p.role === 'student') return 'student';
  if (p.role !== 'guest') return null;
  // An invitation covers the days chosen in it, and at most one pro-show.
  const invited = await first(db, sql`SELECT i.category FROM guest_invitations i WHERE i.accepted_by = ${p.userId} AND i.revoked_at IS NULL AND CASE WHEN ${event.kind === 'proshow'} THEN i.event_id = ${event.id}
    ELSE EXISTS (SELECT 1 FROM invitation_days x JOIN fest_days d ON d.id = x.fest_day_id WHERE x.invitation_id = i.id AND ${event.from}::timestamptz >= d.starts_at AND ${event.from}::timestamptz < d.ends_at) END LIMIT 1`);
  if (invited) return invited.category;
  const ticket = await first(db, sql`SELECT k.key FROM tickets t JOIN ticket_types k ON k.id = t.ticket_type_id LEFT JOIN group_members m ON m.id = t.group_member_id
    WHERE ${p.userId} IN (t.holder_id, m.user_id) AND t.status = 'active' ORDER BY k.key = 'gold' DESC LIMIT 1`);
  return ticket?.key ?? null;
}

/** Saving an event is never entry. This says what the person actually has. */
function eligibility(category: string | null, event: Row, claimed: boolean): { eligible: boolean; entry: string } {
  if (event.kind !== 'proshow') {
    return category ? { eligible: true, entry: 'Included with your campus entry' }
      : { eligible: false, entry: 'You need a ticket to enter campus' };
  }
  if (category === 'student') {
    return { eligible: true, entry: claimed ? 'You have claimed a pro-show pass' : 'Claim a pro-show pass to get in. Saving alone is not entry' };
  }
  if (category === 'silver') return { eligible: false, entry: 'Silver tickets do not include pro-shows' };
  if (category === 'gold') return event.goldEligible ? { eligible: true, entry: 'Included with your Gold ticket' } : { eligible: false, entry: 'This show is not part of the Gold ticket' };
  return category ? { eligible: true, entry: 'Entry as an invited guest' } : { eligible: false, entry: event.goldEligible ? 'You need a Gold ticket' : 'This show is not open to guests' };
}

async function gatesFor(db: Database, category: string | null, event: Row) {
  if (!category) return [];
  // Pro-shows use their own windows; other events use that day's campus entry windows.
  const match = event.kind === 'proshow' ? sql`w.event_id = ${event.id}`
    : sql`w.event_id IS NULL AND ${event.from}::timestamptz >= d.starts_at AND ${event.from}::timestamptz < d.ends_at`;
  return rows(db, sql`SELECT g.name, g.status, w.opens_at AS "from", w.closes_at AS "to" FROM entry_windows w
    JOIN gates g ON g.id = w.gate_id JOIN fest_days d ON d.id = w.fest_day_id
    JOIN gate_categories c ON c.gate_id = g.id AND c.category = ${category} WHERE ${match} ORDER BY w.opens_at`);
}

export function attendeeRoutes({ db }: ModuleDeps): Route[] {
  const attendee = { kind: 'permission', permission: 'profile.own' } as const;
  const published = (id: string, trx = db) => found(trx, sql`SELECT ${publicEventColumns} FROM ${eventFrom} WHERE e.id = ${id} AND e.status = 'published'`, 'Event');
  const claimedBy = async (userId: string, eventId: string) =>
    !!await first(db, sql`SELECT 1 FROM proshow_claims WHERE user_id = ${userId} AND event_id = ${eventId} AND status = 'active'`);

  return [
    route({
      method: 'get', path: '/events', policy: { kind: 'permission', permission: 'events.read' },
      handler: ({ principal }) => rows(db, sql`SELECT ${publicEventColumns},
        EXISTS (SELECT 1 FROM personal_schedule_items p WHERE p.event_id = e.id AND p.user_id = ${principal.userId}) AS saved,
        EXISTS (SELECT 1 FROM favourites f WHERE f.user_id = ${principal.userId} AND (f.event_id = e.id OR f.club_id = e.club_id)) AS favourite
        FROM ${eventFrom} WHERE e.status = 'published' ORDER BY e.starts_at LIMIT 300`),
    }),
    route({
      method: 'get', path: '/events/:id', policy: { kind: 'permission', permission: 'events.read' }, params: idParam,
      handler: async ({ params, principal }) => {
        const event = await published(params.id);
        const category = await categoryOf(db, principal, event);
        const claimed = await claimedBy(principal.userId, params.id);
        const allocation = await first(db, sql`SELECT student_quota - student_claimed AS left FROM proshow_allocations WHERE event_id = ${params.id}`);
        return {
          ...event, ...eligibility(category, event, claimed), claimed,
          claimsLeft: category === 'student' ? allocation?.left ?? null : null,
          gates: await gatesFor(db, category, event),
          saved: !!await first(db, sql`SELECT 1 FROM personal_schedule_items WHERE user_id = ${principal.userId} AND event_id = ${params.id}`),
          favourite: !!await first(db, sql`SELECT 1 FROM favourites WHERE user_id = ${principal.userId} AND event_id = ${params.id}`),
          followsClub: !!event.clubId && !!await first(db, sql`SELECT 1 FROM favourites WHERE user_id = ${principal.userId} AND club_id = ${event.clubId}`),
          performers: await rows(db, sql`SELECT p.name FROM event_performers ep JOIN performers p ON p.id = ep.performer_id WHERE ep.event_id = ${params.id} ORDER BY 1`),
        };
      },
    }),
    route({
      method: 'get', path: '/me/schedule', policy: attendee,
      handler: async ({ principal }) => {
        const items = await rows(db, sql`SELECT ${publicEventColumns}, p.remind_minutes_before AS "remindMinutes"
          FROM personal_schedule_items p JOIN events e ON e.id = p.event_id
          LEFT JOIN spaces s ON s.id = e.space_id LEFT JOIN clubs c ON c.id = e.club_id
          WHERE p.user_id = ${principal.userId} ORDER BY e.starts_at`);
        const live = items.filter((i) => i.status === 'published');
        return items.map((item) => ({
          ...item,
          overlaps: item.status !== 'published' ? [] : live.filter((o) => o.id !== item.id && o.from < item.to && o.to > item.from).map((o) => o.title),
        }));
      },
    }),
    route({
      method: 'put', path: '/me/schedule/:id', policy: attendee, params: idParam, body: saveBody,
      handler: ({ params, body, principal }) => tx(db, async (trx) => {
        const event = await published(params.id, trx);
        const verdict = eligibility(await categoryOf(trx, principal, event), event, false);
        if (event.kind === 'proshow' && !verdict.eligible) throw rule(verdict.entry);
        await sql`INSERT INTO personal_schedule_items (user_id, event_id, remind_minutes_before)
          VALUES (${principal.userId}, ${params.id}, ${body.remindMinutes ?? 30})
          ON CONFLICT (user_id, event_id) DO UPDATE SET remind_minutes_before = excluded.remind_minutes_before, reminded_at = NULL`.execute(trx);
        await broadcast(trx, 'schedule', [`user:${principal.userId}`]);
      }),
    }),
    route({
      method: 'delete', path: '/me/schedule/:id', policy: attendee, params: idParam,
      handler: ({ params, principal }) => tx(db, async (trx) => {
        await sql`DELETE FROM personal_schedule_items WHERE user_id = ${principal.userId} AND event_id = ${params.id}`.execute(trx);
        await broadcast(trx, 'schedule', [`user:${principal.userId}`]);
      }),
    }),
    ...(['put', 'delete'] as const).map((method) => route({
      method, path: '/me/favourites/:kind/:id', policy: attendee, params: z.object({ kind: z.enum(['event', 'club']), id: z.uuid() }),
      handler: async ({ params, principal }) => {
        const column = sql.ref(params.kind === 'event' ? 'event_id' : 'club_id');
        if (method === 'put') await sql`INSERT INTO favourites (user_id, ${column}) VALUES (${principal.userId}, ${params.id}) ON CONFLICT DO NOTHING`.execute(db);
        else await sql`DELETE FROM favourites WHERE user_id = ${principal.userId} AND ${column} = ${params.id}`.execute(db);
      },
    })),
    route({
      method: 'post', path: '/events/:id/claim', policy: { kind: 'permission', permission: 'proshows.claim' }, params: idParam,
      handler: ({ params, principal, req, res }) => tx(db, async (trx) => {
        const event = await published(params.id, trx);
        if (event.kind !== 'proshow') throw rule('Only pro-shows need a claim');
        if (event.to < new Date()) throw rule('This show is over');
        // Both the counter and the unique index are checked by the database, so two clicks cannot take two places.
        const taken = await first(trx, sql`UPDATE proshow_allocations SET student_claimed = student_claimed + 1 WHERE event_id = ${params.id} RETURNING event_id`);
        if (!taken) throw rule('Student passes have not been released for this show');
        await sql`INSERT INTO proshow_claims (event_id, user_id) VALUES (${params.id}, ${principal.userId})`.execute(trx);
        await syncPasses(trx, principal.userId);
        await log(trx, req, principal, 'proshow.claim', 'event', params.id);
        await broadcast(trx, 'events', ['members']);
        res.status(201);
        return {};
      }),
    }),
    route({
      method: 'delete', path: '/events/:id/claim', policy: { kind: 'permission', permission: 'proshows.claim' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        if (await first(trx, sql`SELECT 1 FROM passes p JOIN scan_records s ON s.pass_id = p.id AND s.accepted JOIN proshow_claims c ON c.id = p.claim_id
          WHERE c.event_id = ${params.id} AND c.user_id = ${principal.userId} AND c.status = 'active'`)) throw rule('You have already used this pass');
        await found(trx, sql`UPDATE proshow_claims SET status = 'released' WHERE event_id = ${params.id} AND user_id = ${principal.userId}
          AND status = 'active' RETURNING id`, 'Claim');
        await sql`UPDATE proshow_allocations SET student_claimed = student_claimed - 1 WHERE event_id = ${params.id}`.execute(trx);
        await syncPasses(trx, principal.userId);
        await log(trx, req, principal, 'proshow.release', 'event', params.id);
        await broadcast(trx, 'events', ['members']);
      }),
    }),
    route({
      method: 'get', path: '/queues', policy: { kind: 'permission', permission: 'profile.own' },
      handler: () => rows(db, sql`SELECT v.id, v.name, q.level, q.people_waiting AS "peopleWaiting", q.created_at AS "reportedAt",
        ARRAY(SELECT m.name FROM menu_items m WHERE m.vendor_id = v.id AND m.available AND m.archived_at IS NULL ORDER BY m.name LIMIT 4) AS menu,
        -- An estimate needs a recent head count and at least 5 orders in the last 30 minutes to measure the pace.
        CASE WHEN q.people_waiting IS NOT NULL AND recent.n >= 5 THEN ceil(q.people_waiting * 30.0 / recent.n)::int END AS "estimatedMinutes"
        FROM vendors v
        LEFT JOIN LATERAL (SELECT level, people_waiting, created_at FROM queue_reports WHERE vendor_id = v.id
          AND created_at > now() - interval '30 minutes' ORDER BY created_at DESC LIMIT 1) q ON true
        LEFT JOIN LATERAL (SELECT count(*) AS n FROM orders WHERE vendor_id = v.id AND created_at > now() - interval '30 minutes') recent ON true
        WHERE v.status = 'active' ORDER BY array_position(ARRAY['low','moderate','high'], q.level) NULLS LAST, v.name`),
    }),
  ];
}
