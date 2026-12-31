import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/core/config.ts';
import { createDatabase } from '../src/db/client.ts';
import { DEMO_PASSWORD } from '../src/db/demo.ts';
import { escalateOverdue } from '../src/modules/workflow/engine.ts';
import { createGateway } from '../src/realtime/gateway.ts';
import { appPool } from './helpers.ts';

const log = pino({ level: 'silent' });
const config = loadConfig({ NODE_ENV: 'test', STUDENT_EMAIL_DOMAIN: 'students.atmos.example', DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: 'test-secret-that-is-at-least-32-chars', RATE_LIMIT_PER_MINUTE: '100000' });
const pool = appPool();
const db = createDatabase(pool);
const http = createServer();
const gateway = createGateway(http, { webOrigin: config.WEB_ORIGIN, secret: config.JWT_SECRET, db, log });
http.on('request', createApp({ config, log, pool, migrations: [], access: gateway.access }));

const client = (token: string) => {
  const send = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string) => request(http)[m](`/api/v1${p}`).set('Authorization', `Bearer ${token}`);
  return { get: send('get'), post: send('post'), put: send('put'), patch: send('patch'), delete: send('delete') };
};
const NAMES = ['admin', 'student', 'guest', 'vendor', 'controlz', 'dosh', 'dosm', 'dora', 'dope', 'club', 'club2'] as const;
type Api = ReturnType<typeof client> & { id: string };
const u = {} as Record<typeof NAMES[number], Api>;
const one = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0];
const day = (days: number, hour = 10) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); };

interface TaskView { id: string; stepKey: string; status: string; assigneeId: string | null; canAct: boolean; here: boolean; escalationLevel: number; note: string | null; decidedBy: string | null; title: string; instanceId: string }
interface Tracker { id: string; status: string; round: number; tasks: TaskView[]; history: { action: string; task: string | null; actor: string | null; note: string | null }[] }

/** The newest workflow on a record, as Super Admin sees it. */
const tracker = async (subjectId: string): Promise<Tracker> => {
  const row = await one('SELECT id FROM workflow_instances WHERE subject_id = $1 ORDER BY round DESC LIMIT 1', [subjectId]);
  return (await u.admin.get(`/workflow/instances/${row.id}`).expect(200)).body;
};
const statuses = async (subjectId: string) => Object.fromEntries((await tracker(subjectId)).tasks.map((t) => [t.stepKey, t.status]));
const task = async (subjectId: string, step: string) => (await tracker(subjectId)).tasks.find((t) => t.stepKey === step)!;
const decide = async (who: Api, subjectId: string, step: string, decision: string, note?: string) =>
  who.post(`/workflow/tasks/${(await task(subjectId, step)).id}/decision`).send({ decision, note });
const inbox = async (who: Api) => (await who.get('/workflow/tasks').expect(200)).body as TaskView[];
const notices = async (who: Api) => (await who.get('/notifications').expect(200)).body as { title: string; body: string | null; link: string | null }[];

let music: string; let auditorium: string; let room: string; let gate: string; let projector: string;
const departments = {} as Record<'controlz' | 'dosh' | 'dora' | 'dope', string>;
let slot = 20; // each test gets its own day, so bookings never clash by accident

beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, done));
  for (const name of NAMES) {
    const email = `${name}@${['admin', 'guest', 'vendor'].includes(name) ? 'atmos.example' : 'students.atmos.example'}`;
    const { body } = await request(http).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD }).expect(200);
    u[name] = { ...client(body.accessToken), id: body.me.id };
  }
  music = (await one(`SELECT id FROM clubs WHERE name = 'Demo Music Club'`)).id;
  for (const key of ['controlz', 'dosh', 'dora', 'dope'] as const) departments[key] = (await one('SELECT id FROM departments WHERE key = $1', [key])).id;
  auditorium = (await u.admin.post('/spaces').send({ name: 'Flow Hall', kind: 'auditorium', capacity: 500 }).expect(201)).body.id;
  room = (await u.controlz.post('/spaces').send({ name: 'Flow Room', kind: 'room', capacity: 40 }).expect(201)).body.id;
  gate = (await u.dosh.post('/gates').send({ name: 'Flow Gate', categories: ['student', 'gold'] }).expect(201)).body.id;
  projector = (await u.controlz.post('/resources').send({ name: 'Flow projector', category: 'AV', totalQuantity: 5, lowStockThreshold: 0 }).expect(201)).body.id;
});
afterAll(async () => { await gateway.close(); await pool.end(); });

async function clubEvent(spaceId: string | null, extra: { submit?: boolean } = {}) {
  const on = slot++;
  const body = { title: `Flow event ${on}`, from: day(on, 10), to: day(on, 12), ...(spaceId && { spaceId }) };
  const id = (await u.club.post(`/clubs/${music}/events`).send(body).expect(201)).body.id as string;
  if (extra.submit !== false) await u.club.post(`/clubs/${music}/events/${id}/submit`).expect(204);
  return { id, body, on };
}
async function proshow() {
  const on = slot++;
  const body = { title: `Flow show ${on}`, from: day(on, 13), to: day(on, 16), goldEligible: true, needsWallet: true, spaceId: auditorium };
  return { id: (await u.dope.post('/proshows').send(body).expect(201)).body.id as string, body, on };
}
const steps = (...list: object[]) => list.map((s) => ({ kind: 'action', areaKey: 'rooms', condition: null, priority: 'normal', dueMinutes: 60, dueFrom: 'ready', blocking: true, onReject: null, dependsOn: [], ...s }));
/** Starts a small workflow made only of steps that people complete. */
async function custom(list: object[]) {
  const key = `flow_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  await u.admin.post('/workflow/templates').send({ key, name: 'Custom', steps: steps(...list) }).expect(201);
  const id = (await u.admin.post('/workflow/instances').send({ templateKey: key, title: `Run of ${key}` }).expect(201)).body.id as string;
  const view = async (): Promise<Tracker> => (await u.admin.get(`/workflow/instances/${id}`).expect(200)).body;
  const find = async (step: string) => (await view()).tasks.find((t) => t.stepKey === step)!;
  return { id, key, view, find, act: async (who: Api, step: string, decision: string, note?: string) => who.post(`/workflow/tasks/${(await find(step)).id}/decision`).send({ decision, note }) };
}

describe('cultural event workflow', () => {
  it('runs from the club to attendees, through every department in order', async () => {
    const { id } = await clubEvent(auditorium, { submit: false });
    await u.club.post('/resource-requests').send({ resourceId: projector, quantity: 1, teamKind: 'club', teamId: music, from: day(slot), to: day(slot, 12), eventId: id }).expect(201);
    await pool.query(`INSERT INTO favourites (user_id, club_id) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM favourites WHERE user_id = $1 AND club_id = $2)`, [u.student.id, music]);
    await u.club.post(`/clubs/${music}/events/${id}/submit`).expect(204);
    expect(await statuses(id)).toMatchObject({ review: 'ready', room: 'skipped', equipment: 'blocked', auditorium: 'blocked', security: 'blocked', publish: 'blocked' });
    expect((await notices(u.dora))[0]).toMatchObject({ title: 'To do: Review the event' });

    expect((await decide(u.dora, id, 'review', 'approve')).status).toBe(204);
    expect(await statuses(id)).toMatchObject({ review: 'completed', room: 'skipped', equipment: 'ready', auditorium: 'ready', security: 'blocked' });

    // Controlz allocates equipment, but the auditorium is Super Admin's alone.
    expect((await decide(u.controlz, id, 'auditorium', 'approve')).status).toBe(404);
    const request = (await one('SELECT id FROM resource_requests WHERE event_id = $1', [id])).id;
    await u.controlz.post(`/resource-requests/${request}/decision`).send({ decision: 'approve' }).expect(204);
    expect((await statuses(id)).equipment).toBe('completed');
    expect((await decide(u.dosh, id, 'security', 'complete')).status).toBe(422);
    expect((await decide(u.admin, id, 'auditorium', 'approve')).status).toBe(204);
    expect((await one('SELECT status FROM reservations WHERE event_id = $1', [id])).status).toBe('confirmed');

    await u.dora.post(`/review/events/${id}/publish`).expect(422);
    await u.student.get(`/events/${id}`).expect(404);
    expect((await decide(u.dosh, id, 'security', 'complete', 'Two guards at the door')).status).toBe(204);
    expect((await decide(u.dora, id, 'publish', 'complete')).status).toBe(204);

    const done = await tracker(id);
    expect(done).toMatchObject({ status: 'completed', round: 1 });
    await u.student.get(`/events/${id}`).expect(200);
    expect((await notices(u.student)).some((n) => n.link === `/events/${id}` && n.title.endsWith('is confirmed'))).toBe(true);
    expect((await notices(u.guest)).some((n) => n.link === `/events/${id}`)).toBe(false);
  });

  it('gives an ordinary room to Controlz, and needs no venue step without a venue', async () => {
    const a = await clubEvent(room);
    await decide(u.dora, a.id, 'review', 'approve');
    expect(await statuses(a.id)).toMatchObject({ room: 'ready', auditorium: 'skipped', equipment: 'skipped' });
    expect((await decide(u.controlz, a.id, 'room', 'approve')).status).toBe(204);
    expect((await statuses(a.id)).security).toBe('ready');
    const b = await clubEvent(null);
    await decide(u.dora, b.id, 'review', 'approve');
    expect(await statuses(b.id)).toMatchObject({ room: 'skipped', auditorium: 'skipped', security: 'ready' });
  });

  it('ends when DoRA refuses, tells the club why, and starts a new round on resubmission', async () => {
    const { id, body } = await clubEvent(room);
    expect((await decide(u.dora, id, 'review', 'reject')).status).toBe(422);
    expect((await decide(u.dora, id, 'review', 'reject', 'Clashes with the parade')).status).toBe(204);
    const refused = await tracker(id);
    expect(refused).toMatchObject({ status: 'rejected' });
    expect(refused.tasks.find((t) => t.stepKey === 'review')).toMatchObject({ status: 'rejected', note: 'Clashes with the parade' });
    expect(refused.tasks.filter((t) => t.stepKey !== 'review').every((t) => ['cancelled', 'skipped'].includes(t.status))).toBe(true);
    expect((await notices(u.club)).some((n) => n.body === 'Clashes with the parade')).toBe(true);
    await u.club.put(`/clubs/${music}/events/${id}`).send({ ...body, title: 'Quieter version' }).expect(204);
    await u.club.post(`/clubs/${music}/events/${id}/submit`).expect(204);
    expect(await tracker(id)).toMatchObject({ status: 'running', round: 2 });
  });

  it('returns the event to the club when the venue is refused', async () => {
    const { id } = await clubEvent(room);
    await decide(u.dora, id, 'review', 'approve');
    expect((await decide(u.controlz, id, 'room', 'reject', 'Under repair')).status).toBe(204);
    expect((await tracker(id)).status).toBe('rejected');
    expect((await one('SELECT status, review_note FROM events WHERE id = $1', [id]))).toMatchObject({ status: 'changes_requested' });
  });

  it('discards every approval when the club changes an approved event', async () => {
    const { id, body } = await clubEvent(room);
    await decide(u.dora, id, 'review', 'approve');
    await decide(u.controlz, id, 'room', 'approve');
    await u.club.put(`/clubs/${music}/events/${id}`).send({ ...body, title: 'Changed after approval' }).expect(204);
    expect(await statuses(id)).toMatchObject({ review: 'ready', room: 'blocked', security: 'blocked' });
    expect((await tracker(id)).round).toBe(2);
  });

  it('stops with the event', async () => {
    const { id } = await clubEvent(room);
    await decide(u.dora, id, 'review', 'approve');
    await u.club.post(`/clubs/${music}/events/${id}/cancel`).expect(204);
    expect((await tracker(id)).status).toBe('cancelled');
    expect((await inbox(u.controlz)).some((t) => t.title === `Flow event ${slot - 1}`)).toBe(false);
  });
});

describe('pro-show workflow', () => {
  it('goes from DoPE to Super Admin to DOSH, then eligibility and publication', async () => {
    const { id, on } = await proshow();
    expect((await task(id, 'plan')).status).toBe('ready');
    await u.dope.post(`/proshows/${id}/submit`).expect(204);
    expect((await decide(u.dope, id, 'approval', 'approve')).status).toBe(404);
    await u.dope.post(`/proshows/${id}/decision`).send({ decision: 'approve' }).expect(403);

    // Refused: back to planning, in the same workflow, with the reason kept.
    expect((await decide(u.admin, id, 'approval', 'reject', 'Budget missing')).status).toBe(204);
    expect(await statuses(id)).toMatchObject({ plan: 'ready', approval: 'blocked' });
    expect((await tracker(id)).history.some((h) => h.action === 'rejected' && h.note === 'Budget missing')).toBe(true);
    expect((await decide(u.dope, id, 'plan', 'complete')).status).toBe(204);
    expect((await decide(u.admin, id, 'approval', 'approve')).status).toBe(204);
    expect(await statuses(id)).toMatchObject({ approval: 'completed', wallet: 'completed', auditorium: 'ready', gates: 'blocked', security: 'blocked' });
    expect((await notices(u.dosm))[0]).toMatchObject({ title: 'Wallet arrangements needed' });
    expect((await decide(u.admin, id, 'auditorium', 'approve')).status).toBe(204);

    // Gate times are entered on DOSH's own screen; the task cannot simply be ticked off.
    expect(await task(id, 'gates')).toMatchObject({ status: 'ready', here: false });
    expect((await decide(u.dosh, id, 'gates', 'complete')).status).toBe(422);
    const festDay = (await u.dosh.post('/fest-days').send({ label: `Flow day ${on}`, from: day(on, 0), to: day(on, 23) }).expect(201)).body.id;
    await u.dosh.post('/entry-windows').send({ gateId: gate, festDayId: festDay, eventId: id, from: day(on, 11), to: day(on, 16) }).expect(201);
    expect(await statuses(id)).toMatchObject({ gates: 'completed', eligibility: 'blocked' });
    expect((await decide(u.dosh, id, 'security', 'complete')).status).toBe(204);

    await u.dope.post(`/proshows/${id}/publish`).expect(422);
    await u.dope.put(`/proshows/${id}/quota`).send({ venueLimit: 100, goldQuota: 20, studentQuota: 80 }).expect(204);
    expect((await decide(u.dope, id, 'publish', 'complete')).status).toBe(204);
    expect((await tracker(id)).status).toBe('completed');
    expect((await notices(u.student)).some((n) => n.link === `/events/${id}`)).toBe(true);
    expect((await notices(u.vendor)).some((n) => n.link === `/events/${id}`)).toBe(false);
  });

  it('returns to planning when the venue is refused', async () => {
    const { id } = await proshow();
    await u.dope.post(`/proshows/${id}/submit`).expect(204);
    await u.admin.post(`/proshows/${id}/decision`).send({ decision: 'approve' }).expect(204);
    expect((await decide(u.admin, id, 'auditorium', 'reject', 'Convocation that day')).status).toBe(204);
    expect(await tracker(id)).toMatchObject({ status: 'running' });
    expect(await statuses(id)).toMatchObject({ plan: 'ready', approval: 'blocked', auditorium: 'blocked' });
  });
});

describe('room and equipment workflows', () => {
  const book = async (spaceId: string) => {
    const on = slot++;
    return (await u.student.post('/reservations').send({ spaceId, purpose: 'Rehearsal', headcount: 5, teamKind: 'self', from: day(on), to: day(on, 12) }).expect(201)).body.id as string;
  };

  it('takes a room request from review to closure', async () => {
    const id = await book(room);
    expect(await statuses(id)).toEqual({ review: 'ready', auditorium: 'skipped', close: 'blocked', close_auditorium: 'skipped' });
    expect((await decide(u.controlz, id, 'review', 'approve')).status).toBe(204);
    expect((await decide(u.controlz, id, 'close', 'complete')).status).toBe(422); // the booking has not ended
    await pool.query(`UPDATE reservations SET during = tstzrange(now() - interval '3 hours', now() - interval '1 hour') WHERE id = $1`, [id]);
    expect((await decide(u.controlz, id, 'close', 'complete')).status).toBe(204);
    expect((await tracker(id)).status).toBe('completed');
  });

  it('records a refusal and allocates nothing', async () => {
    const id = await book(room);
    expect((await decide(u.controlz, id, 'review', 'reject')).status).toBe(422);
    expect((await decide(u.controlz, id, 'review', 'reject', 'Reserved for exams')).status).toBe(204);
    expect((await tracker(id)).status).toBe('rejected');
    expect((await one('SELECT status FROM reservations WHERE id = $1', [id])).status).toBe('rejected');
  });

  it('sends an auditorium request to Super Admin only', async () => {
    const id = await book(auditorium);
    expect(await statuses(id)).toMatchObject({ review: 'skipped', auditorium: 'ready' });
    expect((await inbox(u.controlz)).some((t) => t.stepKey === 'auditorium')).toBe(false);
    expect((await decide(u.controlz, id, 'auditorium', 'approve')).status).toBe(404);
    expect((await decide(u.admin, id, 'auditorium', 'approve')).status).toBe(204);
  });

  it('takes equipment through review, issue and return', async () => {
    const on = slot++;
    const id = (await u.dosh.post('/resource-requests').send({ resourceId: projector, quantity: 1, teamKind: 'department', teamId: departments.dosh, from: day(on), to: day(on, 12) }).expect(201)).body.id;
    expect(await statuses(id)).toEqual({ review: 'ready', issue: 'blocked', return: 'blocked' });
    expect((await decide(u.controlz, id, 'return', 'complete')).status).toBe(422);
    for (const [step, decision] of [['review', 'approve'], ['issue', 'complete'], ['return', 'complete']] as const) {
      expect((await decide(u.controlz, id, step, decision)).status).toBe(204);
    }
    expect((await tracker(id)).status).toBe('completed');
    expect((await one('SELECT status FROM resource_allocations WHERE request_id = $1', [id])).status).toBe('returned');
  });

  it('approves once when two people press the button together', async () => {
    const id = await book(room);
    const t = (await task(id, 'review')).id;
    const replies = await Promise.all([u.controlz, u.admin, u.controlz].map((who) => who.post(`/workflow/tasks/${t}/decision`).send({ decision: 'approve' })));
    expect(replies.filter((r) => r.status === 204)).toHaveLength(1);
    expect((await tracker(id)).history.filter((h) => h.action === 'approved')).toHaveLength(1);
  });
});

describe('help ticket workflow', () => {
  const raise = async (category = 'room') => (await u.student.post('/helpdesk/tickets').send({ category, subject: 'Flow help', description: 'Details', priority: 'high' }).expect(201)).body.id as string;

  it('routes, assigns, resolves and tells the attendee', async () => {
    const id = await raise();
    expect((await inbox(u.controlz)).some((t) => t.id && t.stepKey === 'assign' && t.title.includes('Flow help'))).toBe(true);
    expect((await decide(u.dosm, id, 'assign', 'complete')).status).toBe(404);
    expect((await decide(u.controlz, id, 'resolve', 'complete', 'x')).status).toBe(422);
    expect((await decide(u.controlz, id, 'assign', 'complete')).status).toBe(204);
    expect(await task(id, 'resolve')).toMatchObject({ status: 'ready', assigneeId: u.controlz.id });
    expect((await decide(u.controlz, id, 'resolve', 'complete')).status).toBe(422); // needs to say how
    expect((await decide(u.controlz, id, 'resolve', 'complete', 'Key left at the desk')).status).toBe(204);
    expect((await tracker(id)).status).toBe('completed');
    expect((await notices(u.student))[0]).toMatchObject({ title: 'Your help ticket was resolved', link: `/help/${id}` });
  });

  it('shows the attendee progress without staff names', async () => {
    const id = await raise();
    await decide(u.controlz, id, 'assign', 'complete');
    const instance = (await tracker(id)).id;
    const seen = (await u.student.get(`/workflow/instances/${instance}`).expect(200)).body as Tracker;
    expect(seen.tasks.every((t) => !t.canAct && t.assigneeId === null && t.decidedBy === null)).toBe(true);
    expect(seen.history.every((h) => h.actor === null)).toBe(true);
    await u.guest.get(`/workflow/instances/${instance}`).expect(404);
  });

  it('reassigns only to someone who handles these tickets', async () => {
    const id = await raise();
    await decide(u.controlz, id, 'assign', 'complete');
    const t = (await task(id, 'resolve')).id;
    await u.controlz.post(`/workflow/tasks/${t}/assign`).send({ userId: u.dosm.id }).expect(422);
    await u.controlz.post(`/workflow/tasks/${t}/assign`).send({ userId: u.admin.id }).expect(204);
    expect((await one('SELECT assignee_id FROM helpdesk_tickets WHERE id = $1', [id])).assignee_id).toBe(u.admin.id);
    expect((await notices(u.admin))[0]!.title).toMatch(/^Assigned to you/);
    expect((await tracker(id)).history.some((h) => h.action === 'reassigned')).toBe(true);
  });

  it('opens a new round when a resolved ticket is reopened', async () => {
    const id = await raise();
    await decide(u.controlz, id, 'assign', 'complete');
    await decide(u.controlz, id, 'resolve', 'complete', 'Done');
    await u.controlz.patch(`/helpdesk/tickets/${id}`).send({ status: 'open' }).expect(204);
    expect(await tracker(id)).toMatchObject({ status: 'running', round: 2 });
  });
});

describe('dependencies', () => {
  it('waits for every earlier step, and starts independent steps together', async () => {
    const flow = await custom([{ key: 'first', name: 'First' }, { key: 'left', name: 'Left', dependsOn: ['first'] },
      { key: 'right', name: 'Right', areaKey: 'security', dependsOn: ['first'] }, { key: 'last', name: 'Last', dependsOn: ['left', 'right'] }]);
    expect((await flow.act(u.admin, 'last', 'complete')).status).toBe(422);
    await flow.act(u.controlz, 'first', 'complete');
    expect((await flow.view()).tasks.map((t) => t.status)).toEqual(['completed', 'ready', 'ready', 'blocked']);
    await flow.act(u.controlz, 'left', 'complete');
    expect((await flow.find('last')).status).toBe('blocked');
    await flow.act(u.dosh, 'right', 'complete');
    expect((await flow.find('last')).status).toBe('ready');
    await flow.act(u.controlz, 'last', 'complete');
    expect((await flow.view()).status).toBe('completed');
    expect((await flow.act(u.controlz, 'last', 'complete')).status).toBe(422);
  });

  it('is enforced by the database too', async () => {
    const flow = await custom([{ key: 'first', name: 'First' }, { key: 'last', name: 'Last', dependsOn: ['first'] }]);
    const set = async (step: string, status: string) => pool.query('UPDATE workflow_tasks SET status = $2 WHERE id = $1', [(await flow.find(step)).id, status]);
    await expect(set('last', 'ready')).rejects.toMatchObject({ constraint: 'task_dependencies' });
    await expect(set('last', 'completed')).rejects.toMatchObject({ constraint: 'task_transition' });
    await flow.act(u.controlz, 'first', 'complete');
    await expect(set('first', 'ready')).rejects.toMatchObject({ constraint: 'task_transition' });
  });

  it('returns a refused approval to the chosen step and repeats the work after it', async () => {
    const flow = await custom([{ key: 'draft', name: 'Draft' }, { key: 'check', name: 'Check', kind: 'approval', areaKey: 'security', dependsOn: ['draft'], onReject: 'draft' }]);
    await flow.act(u.controlz, 'draft', 'complete');
    expect((await flow.act(u.dosh, 'check', 'complete')).status).toBe(422); // an approval needs a decision
    expect((await flow.act(u.dosh, 'check', 'reject')).status).toBe(422); // and a refusal needs a reason
    expect((await flow.act(u.dosh, 'check', 'reject', 'No floor plan')).status).toBe(204);
    expect((await flow.view()).tasks.map((t) => t.status)).toEqual(['ready', 'blocked']);
    await flow.act(u.controlz, 'draft', 'complete');
    await flow.act(u.dosh, 'check', 'approve');
    expect((await flow.view()).status).toBe('completed');
  });
});

describe('permissions', () => {
  it('lets only the owning team act, and hides the task from the rest', async () => {
    const flow = await custom([{ key: 'only', name: 'Only Controlz' }]);
    const t = (await flow.find('only')).id;
    for (const who of [u.dosh, u.dosm, u.dora, u.dope, u.club, u.student, u.guest, u.vendor]) {
      await who.post(`/workflow/tasks/${t}/decision`).send({ decision: 'complete' }).expect(404);
      await who.post(`/workflow/tasks/${t}/assign`).send({ userId: u.student.id }).expect(404);
      await who.get(`/workflow/tasks/${t}/people`).expect(404);
      await who.get(`/workflow/instances/${flow.id}`).expect(404);
      expect((await who.get('/workflow/instances').expect(200)).body.some((i: { id: string }) => i.id === flow.id)).toBe(false);
    }
    for (const who of [u.student, u.guest, u.vendor]) await who.get('/workflow/tasks').expect(403);
    expect((await inbox(u.dosh)).some((x) => x.id === t)).toBe(false);
    expect((await inbox(u.controlz)).some((x) => x.id === t)).toBe(true);
    await u.controlz.patch(`/workflow/tasks/${t}`).send({ dueAt: day(300) }).expect(403); // teams cannot move their own deadlines
  });

  it('lets those further along follow a workflow without acting on others’ steps', async () => {
    const { id } = await clubEvent(room);
    const seen = (await u.dosh.get(`/workflow/instances/${(await tracker(id)).id}`).expect(200)).body as Tracker;
    expect(seen.tasks.filter((t) => t.canAct).map((t) => t.stepKey)).toEqual(['security']);
    expect((await u.club.get(`/workflow/instances/${seen.id}`).expect(200)).body.tasks.some((t: TaskView) => t.canAct)).toBe(false);
    await u.club2.get(`/workflow/instances/${seen.id}`).expect(404);
  });

  it('needs the matching permission inside the department, not only membership', async () => {
    const id = (await u.student.post('/reservations').send({ spaceId: room, purpose: 'x', headcount: 1, teamKind: 'self', from: day(slot), to: day(slot++, 11) }).expect(201)).body.id;
    const member = await one(`SELECT m.id FROM department_memberships m WHERE m.user_id = $1 AND m.revoked_at IS NULL`, [u.controlz.id]);
    const held = (await pool.query('SELECT permission_key FROM membership_permissions WHERE membership_id = $1', [member.id])).rows.map((r) => r.permission_key as string);
    const url = `/admin/memberships/department/${member.id}/permissions`;
    await u.admin.put(url).send({ permissions: held.filter((k) => k !== 'rooms.manage') }).expect(204);
    try {
      expect((await decide(u.controlz, id, 'review', 'approve')).status).toBe(403);
    } finally {
      await u.admin.put(url).send({ permissions: held }).expect(204);
    }
    expect((await decide(u.controlz, id, 'review', 'approve')).status).toBe(204);
  });
});

describe('reassignment', () => {
  it('moves a task between people who can do it, and tells both', async () => {
    const flow = await custom([{ key: 'job', name: 'Carry chairs' }]);
    const t = (await flow.find('job')).id;
    await u.controlz.post(`/workflow/tasks/${t}/start`).expect(204);
    expect(await flow.find('job')).toMatchObject({ status: 'in_progress', assigneeId: u.controlz.id });
    await u.admin.post(`/workflow/tasks/${t}/assign`).send({ userId: u.dosh.id }).expect(422);
    await u.admin.post(`/workflow/tasks/${t}/assign`).send({ userId: u.admin.id }).expect(204);
    expect((await notices(u.controlz))[0]!.title).toBe('No longer yours: Carry chairs');
    expect((await flow.view()).history.map((h) => h.action)).toEqual(['started', 'ready', 'assigned', 'started', 'reassigned']);
    await flow.act(u.controlz, 'job', 'complete');
    await u.admin.post(`/workflow/tasks/${t}/assign`).send({ userId: u.controlz.id }).expect(422);
  });
});

describe('deadlines and escalation', () => {
  const late = (id: string, minutes: number) => pool.query(`UPDATE workflow_tasks SET due_at = now() - make_interval(mins => $2) WHERE id = $1`, [id, minutes]);
  const alerts = async (id: string) => (await pool.query('SELECT severity, resolved_at FROM alerts WHERE dedupe_key = $1', [`task:${id}`])).rows;

  it('tells the team, then each level in turn, and never decides anything', async () => {
    const area = await one(`SELECT id FROM operational_areas WHERE key = 'rooms'`);
    const path = `/workflow/areas/${area.id}/escalation`;
    await u.admin.put(path).send({ levels: [{ departmentId: null, afterMinutes: 60 }, { departmentId: null, afterMinutes: 30 }] }).expect(422);
    await u.admin.put(path).send({ levels: [{ departmentId: departments.dora, afterMinutes: 30 }] }).expect(422);
    await u.admin.put(path).send({ levels: [{ departmentId: departments.dora, afterMinutes: 30 }, { departmentId: null, afterMinutes: 60 }] }).expect(204);
    try {
      const flow = await custom([{ key: 'sign', name: 'Sign off', kind: 'approval' }]);
      const t = (await flow.find('sign')).id;
      const count = async (who: Api, title: string) => (await notices(who)).filter((n) => n.title === title && n.link === `/work/${flow.id}`).length;

      await late(t, 5);
      await escalateOverdue(db);
      await escalateOverdue(db);
      expect(await count(u.controlz, 'Overdue: Sign off')).toBe(1);
      expect(await count(u.dora, 'Escalated: Sign off')).toBe(0);
      expect(await alerts(t)).toMatchObject([{ severity: 'warning', resolved_at: null }]);

      await late(t, 40);
      await escalateOverdue(db);
      await escalateOverdue(db);
      expect(await count(u.dora, 'Escalated: Sign off')).toBe(1);
      expect(await count(u.admin, 'Escalated: Sign off')).toBe(0);
      // The level it reached can see it, but it stays Controlz's to decide.
      expect((await inbox(u.dora)).find((x) => x.id === t)).toMatchObject({ escalatedToMe: true, canAct: false });
      await u.dora.post(`/workflow/tasks/${t}/decision`).send({ decision: 'approve' }).expect(403);

      await late(t, 90);
      await escalateOverdue(db);
      expect(await count(u.admin, 'Escalated: Sign off')).toBe(1);
      expect(await flow.find('sign')).toMatchObject({ status: 'ready', escalationLevel: 2 });
      const centre = (await u.admin.get('/command-centre/work').expect(200)).body;
      expect(centre.overdue.some((x: TaskView) => x.id === t)).toBe(true);
      expect(centre.approvals.some((x: TaskView) => x.id === t)).toBe(true);
      const snapshot = (await u.admin.get('/command-centre/snapshot').expect(200)).body;
      expect(snapshot.alerts.some((a: { entityId: string; severity: string }) => a.entityId === flow.id && a.severity === 'critical')).toBe(true);

      await flow.act(u.controlz, 'sign', 'approve');
      expect((await alerts(t))[0].resolved_at).not.toBeNull();
      expect((await flow.view()).history.map((h) => h.action)).toEqual(['started', 'ready', 'overdue', 'escalated', 'escalated', 'approved', 'completed']);
    } finally {
      await u.admin.put(path).send({ levels: [{ departmentId: null, afterMinutes: 60 }] }).expect(204);
    }
  });

  it('clears the alert when Super Admin gives more time', async () => {
    const flow = await custom([{ key: 'job', name: 'Slow job' }]);
    const t = (await flow.find('job')).id;
    await late(t, 5);
    await escalateOverdue(db);
    await u.admin.patch(`/workflow/tasks/${t}`).send({ dueAt: day(2), priority: 'urgent' }).expect(204);
    expect((await alerts(t))[0].resolved_at).not.toBeNull();
    expect(await flow.find('job')).toMatchObject({ priority: 'urgent', overdue: false });
  });

  it('sees that nobody escalates work that is waiting its turn', async () => {
    const flow = await custom([{ key: 'one', name: 'One' }, { key: 'two', name: 'Two', dependsOn: ['one'] }]);
    expect(await flow.find('two')).toMatchObject({ status: 'blocked', dueAt: null });
  });
});

describe('definitions', () => {
  interface Template { key: string; version: number; name: string; steps: Record<string, unknown>[] }
  const template = async (key: string) => ((await u.admin.get('/workflow/templates').expect(200)).body.templates as Template[]).find((t) => t.key === key)!;
  const save = ({ key, name }: Template, list: Record<string, unknown>[]) =>
    u.admin.post('/workflow/templates').send({ key, name, steps: list.map(({ record: _, locked: __, owner: ___, ...s }) => s) });

  it('saves a change as a new version and leaves running work alone', async () => {
    const running = await clubEvent(room);
    const now = await template('cultural_event');
    const poster = steps({ key: 'poster', name: 'Check the poster', areaKey: 'cultural', dependsOn: ['review'] })[0] as Record<string, unknown>;
    const changed = [...now.steps.map((s) => (s.key === 'publish' ? { ...s, dependsOn: [...s.dependsOn as string[], 'poster'] } : s)), poster];
    await save(now, changed).expect(201);
    try {
      expect((await template('cultural_event')).version).toBe(now.version + 1);
      expect(Object.keys(await statuses(running.id))).not.toContain('poster');
      const later = await clubEvent(null);
      await decide(u.dora, later.id, 'review', 'approve');
      await decide(u.dosh, later.id, 'security', 'complete');
      const early = await u.dora.post(`/review/events/${later.id}/publish`).expect(422);
      expect(early.body.error.message).toContain('Check the poster');
      expect((await decide(u.dora, later.id, 'poster', 'complete')).status).toBe(204);
      await u.dora.post(`/review/events/${later.id}/publish`).expect(204);
    } finally {
      await save(now, now.steps).expect(201);
    }
  });

  it('keeps required approvals in place', async () => {
    const now = await template('cultural_event');
    await save(now, now.steps.filter((s) => s.key !== 'review').map((s) => ({ ...s, dependsOn: (s.dependsOn as string[]).filter((d) => d !== 'review') }))).expect(422);
    await save(now, now.steps.map((s) => (s.key === 'auditorium' ? { ...s, areaKey: 'rooms' } : s))).expect(422);
    await save(now, now.steps.map((s) => (s.key === 'publish' ? { ...s, dependsOn: [] } : s))).expect(422);
    await u.dora.post('/workflow/templates').send({}).expect(403);
  });

  it('refuses steps that could never finish or make no sense', async () => {
    const bad = (...list: object[]) => u.admin.post('/workflow/templates').send({ key: 'bad_flow', name: 'Bad', steps: steps(...list) }).expect(422);
    await bad({ key: 'aa', name: 'A', dependsOn: ['bb'] }, { key: 'bb', name: 'B', dependsOn: ['aa'] });
    await bad({ key: 'aa', name: 'A', dependsOn: ['zz'] });
    await bad({ key: 'aa', name: 'A' }, { key: 'aa', name: 'Again' });
    await bad({ key: 'aa', name: 'A', areaKey: null });
    await bad({ key: 'aa', name: 'A', condition: 'needs_room' });
    await bad({ key: 'aa', name: 'A', kind: 'approval', onReject: 'bb' }, { key: 'bb', name: 'B', dependsOn: ['aa'] });
    await u.admin.post('/workflow/instances').send({ templateKey: 'cultural_event', title: 'No event' }).expect(422);
  });
});

describe('history', () => {
  it('names who did what, cannot be altered, and is audited', async () => {
    const flow = await custom([{ key: 'job', name: 'Job' }]);
    await flow.act(u.controlz, 'job', 'complete', 'All set');
    expect((await flow.view()).history.find((h) => h.action === 'completed' && h.task === 'Job')).toMatchObject({ note: 'All set', actor: expect.any(String) });
    await expect(pool.query('UPDATE workflow_history SET note = $1 WHERE instance_id = $2', ['x', flow.id])).rejects.toThrow();
    await expect(pool.query('DELETE FROM workflow_history WHERE instance_id = $1', [flow.id])).rejects.toThrow();
    expect((await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'workflow.complete' AND actor_id = $1`, [u.controlz.id])).n).toBeGreaterThan(0);
  });
});
