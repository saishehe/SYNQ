import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Router, type Express } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { Config } from './core/config.ts';
import { AppError, errorHandler, notFound } from './core/errors.ts';
import { register } from './core/routes.ts';
import { verifyAccessToken } from './core/tokens.ts';
import { createDatabase } from './db/client.ts';
import type { AccessNotifier } from './modules/deps.ts';
import { allRoutes } from './modules/index.ts';
import { systemRoutes } from './modules/system/routes.ts';

export interface AppDeps {
  config: Config; log: Logger; pool: Pool; migrations: readonly string[]; access?: AccessNotifier;
}
const noLiveConnections: AccessNotifier = { changed: async () => {}, signedOut: () => {} };

export function createApp({ config, log, pool, migrations, access = noLiveConnections }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(pinoHttp({
    logger: log,
    genReqId: (_req, res) => {
      const id = randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    autoLogging: { ignore: (req) => req.url?.startsWith('/health') ?? false },
  }));
  // Uploaded images are fetched with the access token and shown from memory.
  app.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'blob:'] } } }));
  app.use('/api', cors({ origin: config.WEB_ORIGIN, credentials: true }));
  // A broad safety net. Campus Wi-Fi shares addresses, so signed-in people are counted one by one and only the rest by address.
  app.use('/api', rateLimit({
    windowMs: 60_000, limit: config.RATE_LIMIT_PER_MINUTE, standardHeaders: 'draft-8', legacyHeaders: false,
    keyGenerator: async (req) => {
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const claims = token ? await verifyAccessToken(config.JWT_SECRET, token) : null;
      return claims ? `user:${claims.userId}` : ipKeyGenerator(req.ip ?? '');
    },
    handler: (_req, _res, next) => next(new AppError(429, 'too_many_requests', 'Too many requests. Wait a moment')),
  }));
  app.use(express.json({ limit: '100kb' }));

  app.use(systemRoutes(pool, migrations));
  app.use(cookieParser());
  const api = Router();
  const db = createDatabase(pool);
  register(api, db, config.JWT_SECRET, allRoutes({ db, config, access }));
  app.use('/api/v1', api);
  app.use(['/api', '/health'], notFound);

  const webDist = join(import.meta.dirname, '../../web/dist');
  if (config.NODE_ENV === 'production' && existsSync(webDist)) {
    app.use(express.static(webDist, { index: false }));
    app.get('/{*path}', (_req, res) => { res.sendFile('index.html', { root: webDist }); });
  }
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
