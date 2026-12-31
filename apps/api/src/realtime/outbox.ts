import { Client } from 'pg';
import type { Logger } from 'pino';
import type { Pool } from 'pg';
import type { Gateway } from './gateway.ts';

const POLL_MS = 5_000;

/**
 * Broadcasts what was committed. Nothing is announced for a change that rolled back.
 * It listens for news, and also looks every few seconds, so changes still arrive while the listener is reconnecting.
 */
export async function startOutbox(opts: { connectionString: string; pool: Pool; io: Gateway; log: Logger }) {
  const { connectionString, pool, io, log } = opts;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;
  let listener: Client | null = null;

  async function drain() {
    const { rows } = await pool.query<{ room: string; payload: { topic: string } }>(`UPDATE outbox SET published_at = now()
      WHERE id IN (SELECT id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED)
      RETURNING room, payload`);
    for (const row of rows) io.to(row.room).emit('changed', { topic: row.payload.topic });
    if (rows.length === 200) again = true;
  }
  function kick() {
    if (running) { again = true; return; }
    running = drain().catch((err) => { again = false; log.warn({ err }, 'outbox delivery failed'); }).finally(() => {
      running = null;
      if (again && !stopped) { again = false; kick(); }
    });
  }

  /** The database may be down now or restart later. Each lost listener is replaced at the next look. */
  async function listen() {
    const client = new Client({ connectionString, connectionTimeoutMillis: POLL_MS });
    const lost = (err?: Error) => {
      if (listener !== client) return;
      listener = null;
      if (!stopped) log.warn({ err }, 'outbox listener lost; polling until it is back');
      void client.end().catch(() => {});
    };
    client.on('error', lost);
    client.on('end', () => lost());
    client.on('notification', kick);
    listener = client;
    try {
      await client.connect();
      await client.query('LISTEN atmos_outbox');
    } catch (err) { lost(err as Error); }
  }

  await listen();
  const poll = setInterval(() => { if (!listener) void listen(); kick(); }, POLL_MS);
  kick();
  return async () => {
    stopped = true;
    clearInterval(poll);
    await listener?.end().catch(() => {});
    await running;
  };
}
