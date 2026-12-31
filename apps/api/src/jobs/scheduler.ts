import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/client.ts';
import { watchConditions } from '../modules/command/alerts.ts';
import { checkLedger } from '../modules/finance/service.ts';
import { keepPassesCurrent } from '../modules/tickets/service.ts';
import { escalateOverdue } from '../modules/workflow/engine.ts';
import { holdersOf, notify, rows, tx } from '../modules/shared.ts';

/** Sends each due reminder once, even with several servers running. */
export async function sendReminders(db: Database) {
  await tx(db, async (trx) => {
    const due = await rows(trx, sql`UPDATE personal_schedule_items p SET reminded_at = now() FROM events e
      WHERE e.id = p.event_id AND e.status = 'published' AND p.reminded_at IS NULL AND p.remind_minutes_before IS NOT NULL
        AND e.starts_at > now() AND e.starts_at <= now() + make_interval(mins => p.remind_minutes_before)
      RETURNING p.user_id, e.id, e.title, e.starts_at`);
    for (const r of due) {
      const time = new Date(r.starts_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short' });
      await notify(trx, [r.user_id], { kind: 'reminder', title: `${r.title} starts at ${time}`, link: `/events/${r.id}` });
    }
  });
}

export async function flagOverdueEquipment(db: Database) {
  await tx(db, async (trx) => {
    const late = await rows(trx, sql`INSERT INTO alerts (kind, severity, dedupe_key, message, entity_type, entity_id)
      SELECT 'resource_shortage', 'warning', 'overdue:' || a.id, a.quantity || ' × ' || r.name || ' overdue', 'resource_allocation', a.id::text
      FROM resource_allocations a JOIN resources r ON r.id = a.resource_id WHERE a.status = 'issued' AND upper(a.during) < now()
      ON CONFLICT (dedupe_key) WHERE resolved_at IS NULL DO NOTHING RETURNING message`);
    if (!late.length) return;
    const people = await holdersOf(trx, 'resources.manage');
    for (const alert of late) await notify(trx, people, { kind: 'resources', title: alert.message });
  });
}

/** Delivered announcements are of no further use. */
export const clearOutbox = (db: Database) => sql`DELETE FROM outbox WHERE published_at < now() - interval '1 day'`.execute(db);

export function startScheduler(db: Database, log: Logger) {
  const run = () => Promise.all([sendReminders(db), flagOverdueEquipment(db), escalateOverdue(db), keepPassesCurrent(db)]).catch((err) => log.warn({ err }, 'scheduled job failed'));
  const timer = setInterval(run, 30_000);
  void run();
  // Adds up the whole ledger, so it runs less often.
  const reconcile = () => Promise.all([checkLedger(db), clearOutbox(db)]).catch((err) => log.warn({ err }, 'ledger check failed'));
  const ledgerTimer = setInterval(reconcile, 300_000);
  void reconcile();
  // Crowds build quickly, so the Command Centre's alerts are checked most often.
  const watch = () => watchConditions(db).catch((err) => log.warn({ err }, 'alert check failed'));
  const watchTimer = setInterval(watch, 10_000);
  void watch();
  return () => { clearInterval(timer); clearInterval(ledgerTimer); clearInterval(watchTimer); };
}
