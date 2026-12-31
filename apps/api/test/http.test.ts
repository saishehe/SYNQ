import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { DatabaseError, Pool } from 'pg';
import { pino } from 'pino';
import { io } from 'socket.io-client';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { systemStatusSchema } from '@atmos/contracts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import { AppError, errorHandler, toAppError } from '../src/core/errors.ts';
import { signAccessToken } from '../src/core/tokens.ts';
import { validated } from '../src/core/validate.ts';
import { createDatabase } from '../src/db/client.ts';
import { readMigrations } from '../src/db/migrate.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { appPool } from './helpers.ts';

const log = pino({ level: 'silent' });
const settings = { DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars' };
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', ...settings });
const migrations = (await readMigrations()).map((m) => m.name);
const pool = appPool();
const deadPool = new Pool({ connectionString: 'postgresql://nobody@127.0.0.1:1/none', connectionTimeoutMillis: 500 });
const app = createApp({ config, log, pool, migrations });
const appWithoutDb = createApp({ config, log, pool: deadPool, migrations });
afterAll(async () => { await pool.end(); await deadPool.end(); });

describe('system routes', () => {
  it('reports the live database and matches the shared contract', async () => {
    const res = await request(app).get('/api/v1/system/status').expect(200);
    const status = systemStatusSchema.parse(res.body);
    expect(status.database).toMatchObject({ state: 'up', migrations: { applied: migrations.length, pending: 0 } });
    await request(app).get('/health/ready').expect(200);
  });
  it('stays up and says so when the database is down', async () => {
    const res = await request(appWithoutDb).get('/api/v1/system/status').expect(200);
    expect(res.body.database).toEqual({ state: 'down' });
    await request(appWithoutDb).get('/health/ready').expect(503);
    await request(appWithoutDb).get('/health/live').expect(200);
  });
  it('is not ready while a migration is pending', () =>
    request(createApp({ config, log, pool, migrations: [...migrations, '9999_future.sql'] })).get('/health/ready').expect(503));
});

describe('errors', () => {
  it('uses one error shape with a request ID', async () => {
    const res = await request(app).get('/api/v1/missing').expect(404);
    expect(res.body.error).toMatchObject({ code: 'not_found', message: 'No route for GET /api/v1/missing', requestId: res.headers['x-request-id'] });
  });
  it('rejects malformed JSON', async () => {
    const res = await request(app).post('/api/v1/missing').set('Content-Type', 'application/json').send('{oops').expect(400);
    expect(res.body.error.code).toBe('invalid_json');
  });
  it('validates input and names the field', async () => {
    const mini = express().use(express.json());
    mini.post('/', validated({ body: z.object({ amount: z.number().positive() }) }, ({ body }, _req, res) => { res.json(body); }));
    mini.use(errorHandler);
    await request(mini).post('/').send({ amount: 5, extra: 1 }).expect(200, { amount: 5 });
    const res = await request(mini).post('/').send({ amount: -1 }).expect(400);
    expect(Object.keys(res.body.error.fields)).toEqual(['amount']);
  });
  it('never leaks internal details', () => {
    expect(toAppError(new Error('secret path /etc')).message).toBe('Something went wrong');
    const dbError = Object.assign(new DatabaseError('duplicate key value (email)=(a@b.c)', 1, 'error'), { code: '23505' });
    expect(toAppError(dbError)).toMatchObject({ status: 409, message: 'That already exists' });
    expect(toAppError(new AppError(418, 'x', 'kept')).message).toBe('kept');
  });
  it('says the database is unavailable for every way of losing it, not that something is broken', () => {
    const lost = [new Error('timeout exceeded when trying to connect'), new Error('Connection terminated unexpectedly'), new Error('Connection terminated due to connection timeout'),
      ...['57014', '57P01', '57P02', '57P03', '53300'].map((code) => Object.assign(new DatabaseError('x', 1, 'error'), { code })),
      Object.assign(new Error('x'), { code: 'ECONNREFUSED' })];
    for (const err of lost) expect(toAppError(err), err.message).toMatchObject({ status: 503, code: 'database_unavailable' });
  });
});

describe('request limits', () => {
  it('count signed-in people one by one, so a shared campus address does not lock everyone out', async () => {
    const strict = createApp({ config: { ...config, RATE_LIMIT_PER_MINUTE: 3 }, log, pool, migrations });
    const [a, b] = await Promise.all([1, 2].map(() => signAccessToken(config.JWT_SECRET, randomUUID(), randomUUID())));
    const statuses = async (token?: string) => {
      const list: number[] = [];
      for (let i = 0; i < 4; i++) list.push((await request(strict).get('/api/v1/missing').set(token ? { Authorization: `Bearer ${token}` } : {})).status);
      return list;
    };
    expect(await statuses(a)).toEqual([404, 404, 404, 429]);
    expect(await statuses(b)).toEqual([404, 404, 404, 429]); // not used up by the first person
    expect(await statuses('forged')).toEqual([404, 404, 404, 429]);
    expect(await statuses()).toEqual([429, 429, 429, 429]); // a forged token counts as the address
  });
});

describe('configuration', () => {
  it('names bad settings without printing their values', () => {
    expect(() => loadConfig({ ...settings, DATABASE_URL: 'mysql://user:hunter2@host/db' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...settings, DATABASE_URL: 'mysql://user:hunter2@host/db' })).not.toThrow(/hunter2/);
  });
});

describe('realtime', () => {
  it('answers a ping and refuses other origins', async () => {
    const http = createServer();
    const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db: createDatabase(pool), log });
    await new Promise<void>((done) => http.listen(0, done));
    const connect = (origin: string) => io(`http://localhost:${(http.address() as AddressInfo).port}`, {
      transports: ['websocket'], extraHeaders: { origin }, reconnection: false, forceNew: true });
    const good = connect(config.WEB_ORIGIN);
    const bad = connect('https://evil.example');
    try {
      const refused = new Promise((done) => bad.once('connect_error', done));
      expect(await good.timeout(3_000).emitWithAck('system:ping')).toHaveProperty('time');
      expect(await refused).toBeInstanceOf(Error);
    } finally { good.close(); bad.close(); await gateway.close(); }
  });
});
