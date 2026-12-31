import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { loadConfig, type Config } from './core/config.ts';
import { createLogger } from './core/logger.ts';
import { createDatabase, createPool } from './db/client.ts';
import { readMigrations } from './db/migrate.ts';
import { createSigner } from './modules/passes/signer.ts';
import { startScheduler } from './jobs/scheduler.ts';
import { startOutbox } from './realtime/outbox.ts';
import { createGateway } from './realtime/gateway.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const log = createLogger(config);
const pool = createPool(config.DATABASE_URL, (err) => log.error({ err }, 'a database connection failed'));
const migrations = (await readMigrations()).map((m) => m.name);
const http = createServer();
const io = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db: createDatabase(pool), log });
http.on('request', (req, res) => {
  // Socket.IO answers its own path itself.
  if (!req.url?.startsWith('/socket.io/')) app(req, res);
});
const app = createApp({ config, log, pool, migrations, access: io.access });

const signer = createSigner(config);
if (signer) {
  // A key that does not match its version stops the server. A database that is down does not: the key is registered with the first pass.
  await signer.register(createDatabase(pool)).catch((err: Error) => {
    if (/^PASS_SIGNING_KEY|^Signing key/.test(err.message)) { log.fatal(err.message); process.exit(1); }
    log.error({ err }, 'could not register the pass key yet');
  });
} else log.warn('PASS_SIGNING_KEY is not set, so passes cannot be activated');
const stopOutbox = await startOutbox({ connectionString: config.DATABASE_URL, pool, io, log });
const stopScheduler = startScheduler(createDatabase(pool), log);

http.on('error', (err) => { log.fatal({ err }, 'server failed'); process.exit(1); });
http.listen(config.PORT, () => log.info(`API ready on http://localhost:${config.PORT}`));

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info(`${signal}: finishing open requests`);
  setTimeout(() => process.exit(1), 10_000).unref();
  stopScheduler();
  await stopOutbox();
  await io.close(); // also closes the HTTP server
  await pool.end();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void stop(signal));
