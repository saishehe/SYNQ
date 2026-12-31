import type { SystemStatus } from '@atmos/contracts';
import { Router } from 'express';
import type { Pool } from 'pg';
import { migrationCounts } from '../../db/migrate.ts';

export function systemRoutes(pool: Pool, knownMigrations: readonly string[]): Router {
  async function databaseStatus(): Promise<SystemStatus['database']> {
    const started = performance.now();
    await pool.query('SELECT 1');
    const latencyMs = Math.round((performance.now() - started) * 10) / 10;
    return { state: 'up', latencyMs, migrations: await migrationCounts(pool, knownMigrations) };
  }

  const router = Router();
  router.get('/health/live', (_req, res) => { res.json({ status: 'ok' }); });
  router.get('/health/ready', async (req, res) => {
    try {
      const db = await databaseStatus();
      const ready = db.state === 'up' && db.migrations.pending === 0;
      res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'migrations_pending' });
    } catch (err) {
      req.log.warn({ err }, 'not ready');
      res.status(503).json({ status: 'database_unavailable' });
    }
  });
  router.get('/api/v1/system/status', async (req, res) => {
    const database = await databaseStatus().catch((err): SystemStatus['database'] => {
      req.log.error({ err }, 'database check failed');
      return { state: 'down' };
    });
    const body: SystemStatus = { api: 'up', database, time: new Date().toISOString() };
    res.set('Cache-Control', 'no-store').json(body);
  });
  return router;
}
