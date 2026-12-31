import { sql } from 'kysely';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { rows } from '../shared.ts';

/** What the public home page shows. Published facts only: no people except announced performers, no counts, nothing internal. */
export function festRoutes({ db }: ModuleDeps): Route[] {
  return [
    route({
      method: 'get', path: '/public/fest', policy: { kind: 'public' },
      handler: async () => {
        const events = (shows: boolean, limit: number) => rows(db, sql`SELECT e.id, e.title, e.starts_at AS "from", e.ends_at AS "to", s.name AS venue, c.name AS club, e.is_demo AS demo,
            ARRAY(SELECT p.name FROM event_performers x JOIN performers p ON p.id = x.performer_id WHERE x.event_id = e.id ORDER BY 1) AS performers
          FROM events e LEFT JOIN spaces s ON s.id = e.space_id LEFT JOIN clubs c ON c.id = e.club_id
          WHERE (e.kind = 'proshow') = ${shows} AND e.status = 'published' AND e.ends_at > now() ORDER BY e.starts_at LIMIT ${limit}`);
        return {
          days: await rows(db, sql`SELECT label, starts_at AS "from", ends_at AS "to" FROM fest_days ORDER BY starts_at`),
          shows: await events(true, 12),
          events: await events(false, 6),
          // A price is not announced until tickets go on sale.
          tickets: await rows(db, sql`SELECT k.name, k.on_sale AS "onSale", CASE WHEN k.on_sale THEN k.price_paise::float8 END AS "pricePaise",
            EXISTS (SELECT 1 FROM ticket_entitlements x WHERE x.ticket_type_id = k.id AND x.scope = 'proshows') AS proshows FROM ticket_types k ORDER BY k.key = 'gold'`),
        };
      },
    }),
  ];
}
