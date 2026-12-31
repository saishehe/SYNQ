import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { departmentPermissions } from '@atmos/contracts';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import { createDatabase, createPool } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { checkLedger, ledgerChecks } from '../src/modules/finance/service.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { insert, lookup, tx } from './helpers.ts';

const log = pino({ level: 'silent' });
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars', RATE_LIMIT_PER_MINUTE: '100000' });
const pool = createPool(process.env.TEST_DATABASE_URL!); // the app's own pool: one test cuts a connection, which must not stop the process
const db = createDatabase(pool);
const http = createServer();
const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db, log });
http.on('request', createApp({ config, log, pool, migrations: [], access: gateway.access }));

const client = (token: string) => {
  const send = (m: 'get' | 'post' | 'put' | 'patch') => (p: string) => request(http)[m](`/api/v1${p}`).set('Authorization', `Bearer ${token}`);
  return { token, get: send('get'), post: send('post'), put: send('put'), patch: send('patch') };
};
type Api = ReturnType<typeof client> & { id: string; email: string };
const NAMES = ['admin', 'vendor', 'vendor2', 'dosm', 'controlz'] as const;
const u = {} as Record<typeof NAMES[number], Api>;
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
const PASSWORD = 'a-long-password';

const refillBody = (account: string, amountPaise: number, extra = {}) => ({ id: randomUUID(), account, amountPaise, method: 'cash', capturedAt: new Date().toISOString(),
  capturedOffline: false, receiptCode: `R-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`, ...extra });
const balance = async (who: Api) => (await who.get('/me/wallet').expect(200)).body.balancePaise as number;

/** A new attendee, so no test depends on another's balance. */
async function person(kind: 'student' | 'guest', paise = 0): Promise<Api> {
  const email = `${randomUUID()}@${kind === 'student' ? 'students.atmos.example' : 'visitor.example'}`;
  const { body } = await request(http).post(`/api/v1/auth/register/${kind}`).send({ email, password: PASSWORD, fullName: 'Zebulon Quixote',
    ...(kind === 'student' && { studentId: `P${randomUUID().replaceAll('-', '').slice(0, 10)}` }) }).expect(201);
  const who = { ...client(body.accessToken), id: body.me.id, email };
  if (paise) await u.dosm.post('/refills').send(refillBody(email, paise)).expect(200);
  return who;
}

let chai: string; let samosa: string; let dosa: string;
beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, done));
  for (const name of NAMES) {
    const email = `${name}@${['admin', 'vendor', 'vendor2'].includes(name) ? 'atmos.example' : 'students.atmos.example'}`;
    const { body } = await request(http).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD }).expect(200);
    u[name] = { ...client(body.accessToken), id: body.me.id, email };
  }
  await u.dosm.post('/shifts').send({ openingFloatPaise: 0 }); // may still be open from another file
  // Own items, so prices and stock are known.
  const add = async (who: Api, name: string, pricePaise: number, extra = {}) => (await who.post('/vendor/menu').send({ name, pricePaise, ...extra }).expect(201)).body.id as string;
  chai = await add(u.vendor, 'Pay chai', 2_000);
  samosa = await add(u.vendor, 'Pay samosa', 2_500);
  dosa = await add(u.vendor2, 'Pay dosa', 6_000);
});
afterAll(async () => {
  // Other files expect to start without an open shift.
  const { shift } = (await u.dosm.get('/shifts/current')).body;
  if (shift) await u.dosm.post(`/shifts/${shift.id}/close`).send({ countedPaise: shift.openingFloatPaise + shift.takenPaise }).expect(200);
  await gateway.close();
  await pool.end();
});

type Lines = [string, number][];
const items = (lines: Lines) => lines.map(([itemId, quantity]) => ({ itemId, quantity }));
/** The stall enters an order and shows its code. */
const quote = async (lines: Lines = [[chai, 1]], stall = u.vendor) => (await stall.post('/vendor/quotes').send({ items: items(lines) }).expect(201)).body as { id: string; token: string; totalPaise: number };
const pay = (who: Api, token: string, amountPaise: number, extra = {}) => who.post(`/pay/quotes/${token}/confirm`).send({ key: randomUUID(), amountPaise, ...extra });
const orders = async (who: Api) => (await who.get('/me/orders').expect(200)).body as { id: string; code: string; status: string; receiptId: string }[];

describe('paying a stall', () => {
  it('shows the stall, the items and the exact amount, and charges only after approval', async () => {
    const asha = await person('student', 10_000);
    const q = await quote([[chai, 2], [samosa, 1]]);
    const seen = (await asha.get(`/pay/quotes/${q.token}`).expect(200)).body;
    expect(seen).toMatchObject({ status: 'open', totalPaise: 6_500, balancePaise: 10_000, passwordNeeded: false, stall: { name: 'Demo Chai Stall', code: 'DEMO-CHAI' } });
    expect(seen.items).toEqual([{ name: 'Pay chai', quantity: 2, unitPricePaise: 2_000 }, { name: 'Pay samosa', quantity: 1, unitPricePaise: 2_500 }]);
    expect(await balance(asha)).toBe(10_000);

    const paid = (await pay(asha, q.token, 6_500).expect(201)).body;
    expect(await balance(asha)).toBe(3_500);
    // Both sides are told, each from its own account.
    expect((await u.vendor.get(`/vendor/quotes/${q.id}`).expect(200)).body).toMatchObject({ status: 'used', orderCode: paid.code });
    expect((await orders(asha))[0]).toMatchObject({ code: paid.code, status: 'paid' });
  });

  it('lets the attendee order from the stall’s printed code', async () => {
    const guest = await person('guest', 5_000);
    const menu = (await guest.get('/pay/stalls/DEMO-CHAI').expect(200)).body;
    expect(menu.items.map((i: { name: string }) => i.name)).toContain('Pay chai');
    const { token } = (await guest.post('/pay/quotes').send({ stallCode: 'DEMO-CHAI', items: items([[chai, 1]]) }).expect(201)).body;
    const other = await person('student', 5_000);
    await other.get(`/pay/quotes/${token}`).expect(404); // only the person who made it
    await pay(other, token, 2_000).expect(404);
    await pay(guest, token, 2_000).expect(201);
    expect([await balance(guest), await balance(other)]).toEqual([3_000, 5_000]);
  });

  it('refuses any amount but the exact one, and ignores prices sent by a browser', async () => {
    const asha = await person('student', 10_000);
    const q = await quote();
    for (const amount of [1, 1_999, 2_001]) await pay(asha, q.token, amount).expect(409);
    await pay(asha, q.token, 0).expect(400);
    await pay(asha, q.token, -2_000).expect(400);
    await asha.post('/pay/quotes').send({ stallCode: 'DEMO-CHAI', items: [{ itemId: chai, quantity: 1, pricePaise: 1 }] }).expect(400);
    await asha.post('/pay/quotes').send({ stallCode: 'DEMO-CHAI', items: items([[dosa, 1]]) }).expect(404); // another stall's item
    expect(await balance(asha)).toBe(10_000);
  });

  it('refuses expired, withdrawn, changed and sold-out orders', async () => {
    const asha = await person('student', 50_000);
    const expired = await quote();
    // The app itself cannot extend or shorten a quote, so the owner does.
    const { Client } = await import('pg');
    const owner = new Client({ connectionString: process.env.TEST_MIGRATION_DATABASE_URL! });
    await owner.connect();
    await owner.query(`UPDATE payment_intents SET expires_at = now() - interval '1 second' WHERE id = $1`, [expired.id]);
    await owner.end();
    expect((await pay(asha, expired.token, 2_000).expect(409)).body.error.code).toBe('quote_expired');
    const withdrawn = await quote();
    await u.vendor.post(`/vendor/quotes/${withdrawn.id}/cancel`).expect(204);
    expect((await pay(asha, withdrawn.token, 2_000).expect(409)).body.error.code).toBe('quote_closed');

    const item = (await u.vendor.post('/vendor/menu').send({ name: 'Pay special', pricePaise: 3_000, stock: 1 }).expect(201)).body.id;
    const [a, b] = [await quote([[item, 1]]), await quote([[item, 1]])];
    await u.vendor.patch(`/vendor/menu/${item}`).send({ pricePaise: 3_500 }).expect(200);
    expect((await pay(asha, a.token, 3_000).expect(409)).body.error.code).toBe('price_changed');
    await u.vendor.patch(`/vendor/menu/${item}`).send({ pricePaise: 3_000 }).expect(200);
    await pay(asha, a.token, 3_000).expect(201);
    expect((await pay(asha, b.token, 3_000).expect(422)).body.error.message).toBe('Pay special is sold out');
    await u.vendor.post('/vendor/quotes').send({ items: items([[item, 1]]) }).expect(422);
    expect(await balance(asha)).toBe(47_000);
  });

  it('asks for the password above ₹500, and stops guessing', async () => {
    const asha = await person('student', 100_000);
    const q = await quote([[samosa, 20], [chai, 5]]);
    expect((await asha.get(`/pay/quotes/${q.token}`)).body.passwordNeeded).toBe(true);
    expect((await pay(asha, q.token, 60_000).expect(403)).body.error.code).toBe('password_required');
    for (let i = 0; i < 10; i++) await pay(asha, q.token, 60_000, { password: 'wrong' }).expect(403);
    await pay(asha, q.token, 60_000, { password: PASSWORD }).expect(429);
    const other = await person('student', 100_000);
    await pay(other, q.token, 60_000, { password: PASSWORD }).expect(201);
    expect([await balance(asha), await balance(other)]).toEqual([100_000, 40_000]);
  });

  it('refuses an insufficient balance, tells the stall only that it failed, and works after a refill', async () => {
    const asha = await person('student', 1_000);
    const q = await quote();
    const refused = await pay(asha, q.token, 2_000).expect(422);
    expect(refused.body.error).toMatchObject({ code: 'insufficient_balance', message: 'Your balance is ₹10.00. You need ₹10.00 more' });
    const stall = (await u.vendor.get(`/vendor/quotes/${q.id}`).expect(200)).body;
    expect(stall).toMatchObject({ status: 'open', refusedAt: expect.any(String) });
    expect(JSON.stringify(stall)).not.toMatch(/balance|insufficient/i);
    expect([await balance(asha), (await orders(asha)).length]).toEqual([1_000, 0]);
    expect((await one(`SELECT details FROM audit_logs WHERE action = 'payment.refused' AND actor_id = $1`, [asha.id])).details).toMatchObject({ reason: 'insufficient_balance' });
    await u.dosm.post('/refills').send(refillBody(asha.email, 1_000)).expect(200);
    await pay(asha, q.token, 2_000).expect(201);
    expect(await balance(asha)).toBe(0);
  });

  it('does not take payments for a paused stall or from a frozen wallet', async () => {
    const asha = await person('student', 10_000);
    const q = await quote([[dosa, 1]], u.vendor2);
    const stall = (await one(`SELECT id FROM vendors WHERE stall_code = 'DEMO-DOSA'`)).id;
    await u.admin.patch(`/admin/vendors/${stall}`).send({ status: 'paused' }).expect(204);
    try { await pay(asha, q.token, 6_000).expect(422); } finally { await u.admin.patch(`/admin/vendors/${stall}`).send({ status: 'active' }).expect(204); }
    await pool.query(`UPDATE wallets SET status = 'frozen' WHERE user_id = $1`, [asha.id]);
    await pay(asha, q.token, 6_000).expect(422);
    await pool.query(`UPDATE wallets SET status = 'active' WHERE user_id = $1`, [asha.id]);
    await pay(asha, q.token, 6_000).expect(201);
  });
});

describe('concurrent and repeated payments', () => {
  it('never spends more than the balance when many orders are approved at once', async () => {
    const asha = await person('student', 10_000);
    const quotes = await Promise.all(Array.from({ length: 15 }, () => quote()));
    const replies = await Promise.all(quotes.map((q) => pay(asha, q.token, 2_000)));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(5);
    expect(replies.filter((r) => r.status === 422)).toHaveLength(10);
    expect([await balance(asha), (await orders(asha)).length]).toEqual([0, 5]);
  });

  it('charges once for one approval sent many times', async () => {
    const asha = await person('student', 50_000);
    for (let round = 0; round < 10; round++) {
      const q = await quote();
      const key = randomUUID();
      const replies = await Promise.all(Array.from({ length: 8 }, () => pay(asha, q.token, 2_000, { key })));
      expect(replies.map((r) => r.status)).toEqual(Array(8).fill(201));
      expect(new Set(replies.map((r) => r.body.orderId)).size).toBe(1);
    }
    expect([await balance(asha), (await orders(asha)).length]).toEqual([30_000, 10]);
  });

  it('charges one person once when an order is approved from two phones, or by two people', async () => {
    const [a, b] = [await person('student', 10_000), await person('student', 10_000)];
    const q = await quote();
    const replies = await Promise.all([a, a, b, b].map((who) => pay(who, q.token, 2_000)));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await balance(a) + await balance(b)).toBe(18_000);
  });

  it('refuses an approval reused for something else', async () => {
    const asha = await person('student', 10_000);
    const [q1, q2] = [await quote(), await quote()];
    const key = randomUUID();
    await pay(asha, q1.token, 2_000, { key }).expect(201);
    expect((await pay(asha, q2.token, 2_000, { key }).expect(409)).body.error.code).toBe('id_reused');
    expect(await balance(asha)).toBe(8_000);
  });

  it('sells the last one once', async () => {
    const item = (await u.vendor.post('/vendor/menu').send({ name: 'Last lassi', pricePaise: 1_000, stock: 3, lowStockThreshold: 1 }).expect(201)).body.id;
    const people = await Promise.all(Array.from({ length: 6 }, () => person('student', 5_000)));
    const quotes = await Promise.all(people.map(() => quote([[item, 1]])));
    const replies = await Promise.all(people.map((p, i) => pay(p, quotes[i]!.token, 1_000)));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(3);
    expect((await one('SELECT stock FROM menu_items WHERE id = $1', [item])).stock).toBe(0);
    const told = (await u.vendor.get('/notifications').expect(200)).body.map((n: { title: string }) => n.title);
    expect(told).toEqual(expect.arrayContaining(['Last lassi: only 1 left']));
  });

  it('does not deadlock when orders share items in a different order', async () => {
    const people = await Promise.all(Array.from({ length: 10 }, () => person('student', 20_000)));
    const quotes = await Promise.all(people.map((_, i) => quote(i % 2 ? [[chai, 1], [samosa, 1]] : [[samosa, 1], [chai, 1]])));
    const replies = await Promise.all(people.map((p, i) => pay(p, quotes[i]!.token, 4_500)));
    expect(replies.map((r) => r.status)).toEqual(Array(10).fill(201));
  });
});

describe('interrupted payments', () => {
  /** Holds the item, so the payment stops halfway through its transaction. */
  async function halfway(run: (release: () => Promise<void>) => Promise<void>) {
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM menu_items WHERE id = $1 FOR UPDATE', [chai]);
    let held = true;
    const release = async () => { if (held) { held = false; await holder.query('ROLLBACK'); holder.release(); } };
    try { await run(release); } finally { await release(); }
  }
  const stuck = async () => {
    for (let i = 0; i < 100; i++) {
      const row = await one(`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE OF m%'`);
      if (row) return row.pid as number;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('The payment never started');
  };

  it('leaves nothing behind when the database connection dies, and the same approval then works once', async () => {
    const asha = await person('student', 10_000);
    const q = await quote();
    const key = randomUUID();
    await halfway(async () => {
      const attempt = pay(asha, q.token, 2_000, { key }).then((r) => r);
      await pool.query('SELECT pg_terminate_backend($1)', [await stuck()]);
      expect((await attempt).status).toBeGreaterThanOrEqual(500);
    });
    expect([await balance(asha), (await orders(asha)).length]).toEqual([10_000, 0]);
    await asha.get(`/me/payments/${key}`).expect(404);
    expect((await u.vendor.get(`/vendor/quotes/${q.id}`)).body.status).toBe('open');
    const paid = (await pay(asha, q.token, 2_000, { key }).expect(201)).body;
    expect((await asha.get(`/me/payments/${key}`).expect(200)).body).toEqual(paid);
    expect(await balance(asha)).toBe(8_000);
  });

  it('finishes when only the phone loses its connection, and the phone can find out', async () => {
    const asha = await person('student', 10_000);
    const q = await quote();
    const key = randomUUID();
    await halfway(async (release) => {
      const cut = new AbortController();
      const attempt = fetch(`http://localhost:${(http.address() as AddressInfo).port}/api/v1/pay/quotes/${q.token}/confirm`, {
        method: 'POST', signal: cut.signal, headers: { Authorization: `Bearer ${asha.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ key, amountPaise: 2_000 }) });
      await stuck();
      cut.abort();
      await expect(attempt).rejects.toThrow();
      await release();
    });
    const again = await pay(asha, q.token, 2_000, { key }).expect(201); // waits for the first, then returns its result
    expect((await asha.get(`/me/payments/${key}`).expect(200)).body).toEqual(again.body);
    expect([await balance(asha), (await orders(asha)).length]).toEqual([8_000, 1]);
  });

  it('has no way to accept a payment made offline', async () => {
    const asha = await person('student', 10_000);
    const q = await quote();
    await pay(asha, q.token, 2_000, { capturedOffline: true, capturedAt: new Date().toISOString() }).expect(400);
    expect(await balance(asha)).toBe(10_000);
  });
});

describe('vendor isolation', () => {
  it('gives a stall no route to a wallet, and no sight of who paid', async () => {
    const asha = await person('student', 20_000);
    const q = await quote();
    for (const path of [`/pay/quotes/${q.token}/confirm`, '/pay/quotes', '/refills', '/shifts']) await u.vendor.post(path).send({ key: randomUUID(), amountPaise: 2_000 }).expect(403);
    for (const path of ['/me/wallet', `/wallet/lookup?account=${asha.email}`, '/finance/reconciliation', '/finance/transactions', '/refunds', '/pay/stalls/DEMO-CHAI']) await u.vendor.get(path).expect(403);
    // An attendee's identity cannot be attached to an order.
    await u.vendor.post('/vendor/quotes').send({ items: items([[chai, 1]]), attendeeId: asha.id }).expect(400);
    await u.vendor.post('/vendor/quotes').send({ items: items([[chai, 1]]), account: asha.email, amountPaise: 5 }).expect(400);
    await pay(asha, q.token, 2_000).expect(201);
    const seen = JSON.stringify(await Promise.all(['/vendor/orders', '/vendor/sales', '/vendor/transactions', `/vendor/quotes/${q.id}`, '/notifications']
      .map(async (p) => (await u.vendor.get(p).expect(200)).body)));
    for (const secret of [asha.id, asha.email, 'Zebulon', 'Quixote']) expect(seen).not.toContain(secret);
  });

  it('keeps each stall to its own orders, quotes, sales and transactions', async () => {
    const asha = await person('student', 20_000);
    const q = await quote([[dosa, 1]], u.vendor2);
    const before = (await u.vendor.get('/vendor/transactions')).body.owedPaise;
    const paid = (await pay(asha, q.token, 6_000).expect(201)).body;
    await u.vendor.get(`/vendor/quotes/${q.id}`).expect(404);
    await u.vendor.post(`/vendor/quotes/${q.id}/cancel`).expect(404);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/status`).send({ status: 'ready' }).expect(404);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/refund`).send({ reason: 'x' }).expect(404);
    await u.vendor.post('/vendor/quotes').send({ items: items([[dosa, 1]]) }).expect(404);
    expect((await u.vendor.get('/vendor/orders')).body.map((o: { id: string }) => o.id)).not.toContain(paid.orderId);
    expect((await u.vendor2.get('/vendor/orders')).body.map((o: { id: string }) => o.id)).toContain(paid.orderId);
    expect((await u.vendor.get('/vendor/transactions')).body.owedPaise).toBe(before);
    expect(JSON.stringify((await u.vendor.get('/vendor/sales')).body)).not.toContain('Pay dosa');
  });

  it('is enforced by the database: a stall’s account cannot debit or credit any wallet', async () => {
    const asha = await person('student', 20_000);
    const wallet = await lookup(pool, 'SELECT a.id FROM ledger_accounts a JOIN wallets w ON w.id = a.wallet_id WHERE w.user_id = $1', [asha.id]);
    const stall = await lookup(pool, `SELECT a.id FROM ledger_accounts a JOIN vendors v ON v.id = a.vendor_id WHERE v.stall_code = 'DEMO-CHAI'`);
    const cash = await lookup(pool, `SELECT id FROM ledger_accounts WHERE kind = 'cash_on_hand'`);
    const move = (actor: string, kind: string, from: string, to: string) => tx(pool, async (c) => {
      const id = await insert(c, 'ledger_transactions', { kind, actor_id: actor });
      await c.query('INSERT INTO ledger_entries (transaction_id, account_id, amount_paise) VALUES ($1,$2,-100),($1,$3,100)', [id, from, to]);
    });
    const refused = { constraint: 'ledger_entry_allowed' };
    await expect(move(u.vendor.id, 'purchase', wallet, stall)).rejects.toMatchObject(refused);
    await expect(move(u.vendor.id, 'refund', stall, wallet)).rejects.toMatchObject(refused);
    await expect(move(u.vendor.id, 'refill_cash', cash, wallet)).rejects.toMatchObject(refused);
    await expect(move(asha.id, 'refill_cash', cash, wallet)).rejects.toMatchObject(refused); // nor can you top up yourself
    await expect(move(u.dosm.id, 'purchase', wallet, stall)).rejects.toMatchObject(refused); // nor staff spend for you
    // An order needs a matching payment.
    const q = await quote();
    await expect(tx(pool, async (c) => {
      const id = await insert(c, 'ledger_transactions', { kind: 'purchase', actor_id: asha.id });
      await c.query('INSERT INTO ledger_entries (transaction_id, account_id, amount_paise) VALUES ($1,$2,-100),($1,$3,100)', [id, wallet, stall]);
      const v = (await c.query('SELECT vendor_id FROM payment_intents WHERE id = $1', [q.id])).rows[0].vendor_id;
      await insert(c, 'orders', { code: 'CHEAP', vendor_id: v, attendee_id: asha.id, intent_id: q.id, ledger_transaction_id: id, total_paise: 2_000 });
    })).rejects.toMatchObject({ constraint: 'order_paid' });
    expect(await balance(asha)).toBe(20_000);
  });

  it('does not let one attendee read another’s receipt, order or payment', async () => {
    const [a, b] = [await person('student', 5_000), await person('student', 5_000)];
    const key = randomUUID();
    const paid = (await pay(a, (await quote()).token, 2_000, { key }).expect(201)).body;
    await a.get(`/me/receipts/${paid.receiptId}`).expect(200);
    await b.get(`/me/receipts/${paid.receiptId}`).expect(404);
    await b.get(`/me/payments/${key}`).expect(404);
    expect(await orders(b)).toEqual([]);
  });
});

describe('orders, refunds and receipts', () => {
  const bought = async (paise = 10_000) => {
    const who = await person('student', paise);
    return { who, paid: (await pay(who, (await quote([[chai, 1], [samosa, 1]])).token, 4_500).expect(201)).body as { orderId: string; receiptId: string; code: string } };
  };
  const open = async (code: string) => (await u.dosm.get('/refunds').expect(200)).body.find((r: { code: string }) => r.code === code);

  it('moves an order forward only, and tells the attendee when it is ready', async () => {
    const { who, paid } = await bought();
    await u.vendor.post(`/vendor/orders/${paid.orderId}/status`).send({ status: 'ready' }).expect(204);
    expect((await who.get('/notifications').expect(200)).body[0].title).toBe(`Order ${paid.code} is ready at Demo Chai Stall`);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/status`).send({ status: 'collected' }).expect(204);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/status`).send({ status: 'ready' }).expect(422);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/status`).send({ status: 'refunded' }).expect(400);
  });

  it('refunds in full, once, only when DOSM approves the stall’s request', async () => {
    const { who, paid } = await bought();
    await u.vendor.post(`/vendor/orders/${paid.orderId}/refund`).send({ reason: '' }).expect(400);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/refund`).send({ reason: 'Ran out of milk' }).expect(204);
    await u.vendor.post(`/vendor/orders/${paid.orderId}/refund`).send({ reason: 'Again' }).expect(422);
    expect(await balance(who)).toBe(5_500);
    const r = await open(paid.code);
    await u.vendor.post(`/refunds/${r.id}/decision`).send({ decision: 'approve' }).expect(403);
    const replies = await Promise.all([u.dosm, u.admin, u.dosm].map((x) => x.post(`/refunds/${r.id}/decision`).send({ decision: 'approve' })));
    expect(replies.filter((x) => x.status === 204)).toHaveLength(1);
    expect(await balance(who)).toBe(10_000);
    expect((await orders(who))[0]!.status).toBe('refunded');
    const receipt = (await who.get(`/me/receipts/${paid.receiptId}`).expect(200)).body;
    expect((await who.get(`/me/receipts/${receipt.reversedBy}`).expect(200)).body).toMatchObject({ kind: 'refund', amountPaise: 4_500, reversesId: paid.receiptId });
  });

  it('keeps the money and the order when a refund is refused', async () => {
    const { who, paid } = await bought();
    await u.vendor.post(`/vendor/orders/${paid.orderId}/refund`).send({ reason: 'Customer changed their mind' }).expect(204);
    const r = await open(paid.code);
    await u.dosm.post(`/refunds/${r.id}/decision`).send({ decision: 'reject' }).expect(422);
    await u.dosm.post(`/refunds/${r.id}/decision`).send({ decision: 'reject', note: 'Already eaten' }).expect(204);
    expect([await balance(who), (await orders(who))[0]!.status]).toEqual([5_500, 'paid']);
  });

  it('gives receipts for purchases and refills', async () => {
    const { who, paid } = await bought();
    expect((await who.get(`/me/receipts/${paid.receiptId}`).expect(200)).body).toMatchObject({ kind: 'purchase', amountPaise: -4_500, refill: null,
      order: { code: paid.code, stall: 'Demo Chai Stall', items: [{ name: 'Pay chai', quantity: 1, unitPricePaise: 2_000 }, { name: 'Pay samosa', quantity: 1, unitPricePaise: 2_500 }] } });
    const history = (await who.get('/me/wallet').expect(200)).body.transactions;
    expect(history.map((t: { kind: string }) => t.kind)).toEqual(['purchase', 'refill_cash']);
    const refill = (await who.get(`/me/receipts/${history[1].id}`).expect(200)).body;
    expect(refill).toMatchObject({ kind: 'refill_cash', amountPaise: 10_000, order: null, refill: { method: 'cash', code: expect.stringMatching(/^R-/) } });
    expect(JSON.stringify(refill)).not.toContain('DOSM Demo'); // the operator's name stays with DOSM
  });

  it('counts sales without refunds, for every hour and day', async () => {
    const before = (await u.vendor.get('/vendor/sales?days=1').expect(200)).body;
    const { paid } = await bought();
    const sales = (await u.vendor.get('/vendor/sales?days=1').expect(200)).body;
    expect(sales.revenuePaise - before.revenuePaise).toBe(4_500);
    expect([sales.byHour.length, sales.byDay.length]).toEqual([24, 1]);
    const sum = (list: { revenuePaise: number }[]) => list.reduce((n, x) => n + x.revenuePaise, 0);
    expect([sum(sales.byHour), sum(sales.byItem), sum(sales.byDay)]).toEqual(Array(3).fill(sales.revenuePaise));
    await u.vendor.post(`/vendor/orders/${paid.orderId}/refund`).send({ reason: 'Wrong order' }).expect(204);
    await u.dosm.post(`/refunds/${(await open(paid.code)).id}/decision`).send({ decision: 'approve' }).expect(204);
    const after = (await u.vendor.get('/vendor/sales?days=1').expect(200)).body;
    expect([after.revenuePaise, after.refundedPaise - before.refundedPaise]).toEqual([before.revenuePaise, 4_500]);
    await u.vendor.get('/vendor/sales?days=1000').expect(400);
  });
});

describe('refills', () => {
  it('needs the exact permission: cash, SWD or neither', async () => {
    const asha = await person('student');
    const member = (await one(`SELECT id FROM department_memberships WHERE user_id = $1 AND revoked_at IS NULL`, [u.dosm.id])).id;
    const held = (await pool.query('SELECT permission_key FROM membership_permissions WHERE membership_id = $1', [member])).rows.map((r) => r.permission_key as string);
    const grant = (list: string[]) => u.admin.put(`/admin/memberships/department/${member}/permissions`).send({ permissions: list }).expect(204);
    const swd = () => refillBody(asha.email, 1_000, { method: 'swd', receiptCode: undefined });
    try {
      await grant(held.filter((k) => k !== 'refills.swd'));
      await u.dosm.post('/refills').send(swd()).expect(403);
      await u.dosm.post('/refills').send(refillBody(asha.email, 1_000)).expect(200);
      await grant(held.filter((k) => k !== 'refills.cash'));
      await u.dosm.post('/refills').send(refillBody(asha.email, 1_000)).expect(403);
      await u.dosm.post('/refills').send(swd()).expect(200);
      await grant([]);
      await u.dosm.post('/refills').send(swd()).expect(403);
    } finally { await grant(held); }
    await u.controlz.post('/refills').send(swd()).expect(403);
    expect(await balance(asha)).toBe(2_000);
    expect(departmentPermissions.controlz).not.toContain('refills.cash');
  });

  it('cannot be made to your own wallet', async () => {
    await u.dosm.post('/refills').send(refillBody(u.dosm.email, 1_000)).expect(422);
    const offline = refillBody(u.dosm.email, 1_000, { capturedOffline: true });
    expect((await u.dosm.post('/refills').send(offline).expect(200)).body.status).toBe('failed');
    await u.dosm.post(`/refills/${offline.id}/resolve`).send({ account: u.dosm.email }).expect(422);
    expect(await balance(u.dosm)).toBe(0);
  });

  it('taken offline cannot be spent until it syncs', async () => {
    const asha = await person('student');
    const q = await quote();
    const queued = refillBody(asha.email, 5_000, { capturedOffline: true, capturedAt: new Date(Date.now() - 60_000).toISOString() });
    await pay(asha, q.token, 2_000).expect(422); // still only on the counter's device
    const synced = await Promise.all(Array.from({ length: 5 }, () => u.dosm.post('/refills').send(queued)));
    expect(synced.map((r) => r.status)).toEqual(Array(5).fill(200));
    expect(await balance(asha)).toBe(5_000);
    await pay(asha, q.token, 2_000).expect(201);
  });

  it('can be taken back once, by someone else, only while the money is there', async () => {
    const asha = await person('student');
    const f = refillBody(asha.email, 5_000);
    await u.dosm.post('/refills').send(f).expect(200);
    await u.dosm.post(`/refills/${f.id}/reverse`).send({ reason: 'Typed an extra zero' }).expect(403);
    await pay(asha, (await quote()).token, 2_000).expect(201);
    expect((await u.admin.post(`/refills/${f.id}/reverse`).send({ reason: 'Typed an extra zero' }).expect(422)).body.error.message).toBe('The wallet balance is too low');
    await u.dosm.post('/refills').send(refillBody(asha.email, 2_000)).expect(200);
    const replies = await Promise.all([1, 2, 3].map(() => u.admin.post(`/refills/${f.id}/reverse`).send({ reason: 'Typed an extra zero' })));
    expect(replies.filter((r) => r.status === 204)).toHaveLength(1);
    expect(await balance(asha)).toBe(0);
  });
});

describe('reconciliation', () => {
  const report = async (who = u.dosm) => (await who.get('/finance/reconciliation').expect(200)).body;

  it('balances after everything above', async () => {
    const r = await report();
    expect(r.checks.filter((c: { problems: number }) => c.problems)).toEqual([]);
    // What we hold equals what we owe.
    const others = (await one(`SELECT coalesce(sum(e.amount_paise), 0)::int AS n FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id WHERE a.kind IN ('ticket_revenue','mock_gateway')`)).n;
    expect(r.money.cashPaise + r.money.swdPaise).toBe(r.money.walletsPaise + r.money.stallsPaise + others);
    const chaiStall = r.stalls.find((s: { name: string }) => s.name === 'Demo Chai Stall');
    expect(chaiStall.owedPaise).toBe(chaiStall.salesPaise - chaiStall.refundsPaise);
  });

  it('explains a shift: taken, returned, mistaken and missing cash', async () => {
    const current = (await u.dosm.get('/shifts/current')).body.shift;
    if (current) await u.dosm.post(`/shifts/${current.id}/close`).send({ countedPaise: current.openingFloatPaise + current.takenPaise }).expect(200);
    const shift = (await u.dosm.post('/shifts').send({ openingFloatPaise: 10_000 }).expect(201)).body.id;
    const asha = await person('student', 5_000);
    const mistake = refillBody(asha.email, 1_000);
    await u.dosm.post('/refills').send(mistake).expect(200);
    const lost = refillBody('nobody@students.atmos.example', 3_000, { capturedOffline: true });
    await u.dosm.post('/refills').send(lost).expect(200);
    const row = async () => (await report()).shifts.find((s: { id: string }) => s.id === shift);
    expect(await row()).toMatchObject({ expectedPaise: 19_000, countedPaise: null });
    expect((await report()).failed.some((f: { id: string }) => f.id === lost.id)).toBe(true);
    await u.dosm.post(`/shifts/${shift}/close`).send({ countedPaise: 15_000 }).expect(200);
    expect((await row()).differencePaise).toBe(-4_000);
    await u.admin.post(`/refills/${mistake.id}/reverse`).send({ reason: 'No cash was given' }).expect(204);
    await u.dosm.post(`/refills/${lost.id}/return`).send({ reason: 'Handed back' }).expect(403); // not by the person who took it
    await u.admin.post(`/refills/${lost.id}/return`).send({ reason: 'Handed back' }).expect(204);
    await u.dosm.post(`/refills/${lost.id}/resolve`).send({ account: asha.email }).expect(422);
    expect((await row()).differencePaise).toBe(0);
    await u.dosm.post('/shifts').send({ openingFloatPaise: 0 }).expect(201); // the tests below take more cash
  });

  it('raises one alert when a balance does not match its ledger', async () => {
    const asha = await person('student', 5_000);
    // Only the database owner could cause this, so do it as the owner, then put it back.
    const { Client } = await import('pg');
    const owner = new Client({ connectionString: process.env.TEST_MIGRATION_DATABASE_URL! });
    await owner.connect();
    const alerts = async () => (await pool.query(`SELECT resolved_at FROM alerts WHERE dedupe_key = 'ledger' ORDER BY created_at DESC`)).rows;
    try {
      await owner.query('UPDATE wallets SET balance_paise = balance_paise + 1 WHERE user_id = $1', [asha.id]);
      expect((await ledgerChecks(db))[0]!.problems).toBe(1);
      await checkLedger(db);
      await checkLedger(db);
      expect((await alerts()).filter((a) => !a.resolved_at)).toHaveLength(1);
      expect((await u.dosm.get('/notifications')).body.filter((n: { title: string }) => n.title.startsWith('The ledger does not reconcile'))).toHaveLength(1);
    } finally {
      await owner.query('UPDATE wallets SET balance_paise = balance_paise - 1 WHERE user_id = $1', [asha.id]);
      await owner.end();
    }
    await checkLedger(db);
    expect((await alerts()).filter((a) => !a.resolved_at)).toHaveLength(0);
  });

  it('finds a transaction by order code, and audits every step', async () => {
    const asha = await person('student', 5_000);
    const paid = (await pay(asha, (await quote()).token, 2_000).expect(201)).body;
    const found = (await u.dosm.get(`/finance/transactions?q=${paid.code}`).expect(200)).body;
    expect(found).toMatchObject([{ kind: 'purchase', amountPaise: 2_000, code: paid.code, stall: 'Demo Chai Stall' }]);
    const actions = (await pool.query('SELECT DISTINCT action FROM audit_logs')).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['payment.confirm', 'payment.refused', 'payment.password_failed', 'vendor.quote', 'vendor.quote_cancel',
      'order.ready', 'refund.request', 'refund.approve', 'refund.refuse', 'wallet.refill_reverse', 'wallet.cash_returned']));
  });
});
