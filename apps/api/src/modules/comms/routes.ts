import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bulletinBody, commentBody, emergencyBody, ticketBody, ticketPatch } from '@atmos/contracts';
import express from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import { holds, type Principal } from '../../core/principal.ts';
import { route, type Route } from '../../core/routes.ts';
import type { Database } from '../../db/client.ts';
import type { ModuleDeps } from '../deps.ts';
import { broadcast, first, forbidden, found, idParam, log, notify, rows, rule, tx } from '../shared.ts';
import { teamOf } from '../workflow/engine.ts';
import { handledBy, readTicket, startTicketWorkflow, ticketColumns, ticketFrom, ticketHistory, updateTicket } from './tickets.ts';

const MAX_UPLOAD = 5 * 1024 * 1024;
const readUpload = express.raw({ type: ['image/*'], limit: MAX_UPLOAD });

/** Decided from the bytes, not from what the browser claims. */
function imageType(b: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Which area each kind of problem goes to. Its current owner handles it. */
const areaFor: Record<string, string> = {
  lost_found: 'lost_found', accommodation: 'accommodation', room: 'rooms', wallet: 'wallet',
  registration: 'registration', security: 'security', general: 'general',
};

const isHandler = (p: Principal) => holds(p, 'helpdesk.handle') || p.areas.size > 0 || p.permissions.has('helpdesk.manage');

export function commsRoutes({ db, config }: ModuleDeps): Route[] {
  const handlersOf = async (trx: Database, ticketId: string) => {
    const t = await found(trx, sql`SELECT area_id, club_id, assignee_id FROM helpdesk_tickets WHERE id = ${ticketId}`, 'Ticket');
    return t.assignee_id ? [t.assignee_id as string] : teamOf(trx, { area_id: t.area_id, club_id: t.club_id, completes_with: 'ticket_resolved' });
  };

  const visibleBulletins = (p: Principal) => {
    const departments = [...p.departments.values()].map((d) => d.id);
    return p.role === 'super_admin' ? sql`true` : sql`(b.audience = 'public' OR b.department_id = ANY(${departments}::uuid[]))`;
  };
  const bulletinColumns = sql`b.id, b.category, b.title, b.body, b.urgent, b.audience, b.emergency_kind AS "emergencyKind",
    b.published_at AS at, b.withdrawn_at AS "withdrawnAt", d.name AS department, u.full_name AS author, g.name AS gate, s.name AS place`;
  const bulletinFrom = sql`bulletins b JOIN users u ON u.id = b.published_by LEFT JOIN departments d ON d.id = b.department_id
    LEFT JOIN gates g ON g.id = b.gate_id LEFT JOIN spaces s ON s.id = b.space_id`;

  return [
    // ---- Bulletin
    route({
      method: 'get', path: '/bulletins', policy: { kind: 'self' }, query: z.object({ category: z.string().max(30).optional() }),
      handler: ({ query, principal }) => rows(db, sql`SELECT ${bulletinColumns} FROM ${bulletinFrom}
        WHERE b.withdrawn_at IS NULL AND ${visibleBulletins(principal)} AND (${query.category ?? null}::text IS NULL OR b.category = ${query.category ?? null})
        ORDER BY b.published_at DESC LIMIT 100`),
    }),
    route({
      method: 'get', path: '/bulletins/history', policy: { kind: 'permission', permission: 'bulletin.publish' },
      handler: ({ principal }) => rows(db, sql`SELECT ${bulletinColumns} FROM ${bulletinFrom}
        WHERE ${principal.role === 'super_admin' ? sql`true` : sql`b.published_by = ${principal.userId}`} ORDER BY b.published_at DESC LIMIT 100`),
    }),
    route({
      method: 'post', path: '/bulletins', policy: { kind: 'permission', permission: 'bulletin.publish' }, body: bulletinBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const admin = principal.role === 'super_admin';
        const mine = [...principal.departments.values()].filter((d) => d.permissions.has('bulletin.publish'));
        // A department publishes under its own name, never another's.
        const departmentId = body.departmentId ?? (admin ? null : mine[0]?.id ?? null);
        if (!admin && !mine.some((d) => d.id === departmentId)) throw forbidden();
        if ((body.audience === 'department' || body.category === 'department') && !departmentId) throw rule('Choose a department');
        const row = await found(trx, sql`INSERT INTO bulletins (category, department_id, title, body, urgent, audience, published_by)
          VALUES (${body.category}, ${departmentId}, ${body.title}, ${body.body}, ${body.urgent}, ${body.audience}, ${principal.userId}) RETURNING id`, 'Announcement');
        await log(trx, req, principal, 'bulletin.publish', 'bulletin', row.id, { urgent: body.urgent });
        const key = body.audience === 'department' ? await found(trx, sql`SELECT key FROM departments WHERE id = ${departmentId}`, 'Department') : null;
        await broadcast(trx, 'bulletin', key ? [`dept:${key.key}`, 'admin'] : ['members']);
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'post', path: '/bulletins/:id/withdraw', policy: { kind: 'permission', permission: 'bulletin.publish' }, params: idParam,
      handler: ({ params, principal, req }) => tx(db, async (trx) => {
        const own = principal.role === 'super_admin' ? sql`true` : sql`published_by = ${principal.userId}`;
        await found(trx, sql`UPDATE bulletins SET withdrawn_at = now() WHERE id = ${params.id} AND withdrawn_at IS NULL AND ${own} RETURNING id`, 'Announcement');
        await log(trx, req, principal, 'bulletin.withdraw', 'bulletin', params.id);
        await broadcast(trx, 'bulletin', ['members']);
      }),
    }),
    route({
      method: 'get', path: '/emergency/targets', policy: { kind: 'permission', permission: 'emergency.publish' },
      handler: async () => ({
        gates: await rows(db, sql`SELECT id, name FROM gates ORDER BY name`),
        places: await rows(db, sql`SELECT id, name FROM spaces WHERE active ORDER BY name`),
      }),
    }),
    route({
      method: 'post', path: '/emergency', policy: { kind: 'permission', permission: 'emergency.publish' }, body: emergencyBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        const row = await found(trx, sql`INSERT INTO bulletins (category, title, body, urgent, published_by, emergency_kind, gate_id, space_id)
          VALUES ('emergency', ${body.title}, ${body.body}, true, ${principal.userId}, ${body.kind}, ${body.gateId ?? null}, ${body.spaceId ?? null}) RETURNING id`, 'Alert');
        if (body.kind === 'gate_closure') await found(trx, sql`UPDATE gates SET status = 'closed' WHERE id = ${body.gateId} RETURNING id`, 'Gate');
        await log(trx, req, principal, 'emergency.broadcast', 'bulletin', row.id, { kind: body.kind });
        const everyone = await rows<{ id: string }>(trx, sql`SELECT id FROM users WHERE status = 'active'`);
        await notify(trx, everyone.map((u) => u.id), { kind: 'emergency', title: body.title, body: body.body, link: '/bulletin' });
        await broadcast(trx, 'bulletin', ['members']);
        await broadcast(trx, 'gates', ['dept:dosh', 'admin']);
        res.status(201);
        return row;
      }),
    }),

    // ---- Notifications
    route({
      method: 'get', path: '/notifications', policy: { kind: 'self' },
      handler: ({ principal }) => rows(db, sql`SELECT id, kind, title, body, link, created_at AS at, read_at IS NOT NULL AS read
        FROM notifications WHERE user_id = ${principal.userId} ORDER BY created_at DESC LIMIT 100`),
    }),
    route({
      method: 'post', path: '/notifications/read', policy: { kind: 'self' },
      handler: async ({ principal }) => {
        await sql`UPDATE notifications SET read_at = now() WHERE user_id = ${principal.userId} AND read_at IS NULL`.execute(db);
      },
    }),

    // ---- Attachments
    route({
      method: 'post', path: '/attachments', policy: { kind: 'self' },
      handler: async ({ principal, req, res }) => {
        // Read only after the caller is known, so strangers cannot make the server buffer files.
        await new Promise<void>((resolve, reject) => readUpload(req, res, (err?: unknown) => (err ? reject(err) : resolve())));
        const bytes: unknown = req.body;
        const type = Buffer.isBuffer(bytes) ? imageType(bytes) : null;
        if (!type) throw new AppError(400, 'invalid_file', 'Choose a PNG, JPEG or WebP image up to 5 MB');
        const key = randomUUID();
        await mkdir(config.UPLOAD_DIR, { recursive: true });
        await writeFile(join(config.UPLOAD_DIR, key), bytes as Buffer);
        res.status(201);
        return found(db, sql`INSERT INTO attachments (uploaded_by, storage_key, media_type, size_bytes)
          VALUES (${principal.userId}, ${key}, ${type}, ${(bytes as Buffer).length}) RETURNING id`, 'File');
      },
    }),
    route({
      method: 'get', path: '/attachments/:id', policy: { kind: 'self' }, params: idParam,
      handler: async ({ params, principal, res }) => {
        const file = await found(db, sql`SELECT f.storage_key, f.media_type FROM attachments f WHERE f.id = ${params.id} AND (
          f.uploaded_by = ${principal.userId}
          OR EXISTS (SELECT 1 FROM events e WHERE e.poster_id = f.id AND (e.status = 'published'
            OR e.club_id = ANY(${[...principal.clubs.keys()]}::uuid[]) OR ${holds(principal, 'events.review')} OR ${holds(principal, 'proshows.manage')}))
          OR EXISTS (SELECT 1 FROM ${ticketFrom} WHERE t.attachment_id = f.id AND ${handledBy(principal)}))`, 'File');
        res.type(file.media_type).set('Content-Disposition', 'inline').send(await readFile(join(config.UPLOAD_DIR, file.storage_key)));
      },
    }),

    // ---- Helpdesk
    route({
      method: 'get', path: '/helpdesk/tickets', policy: { kind: 'permission', permission: 'helpdesk.create' },
      handler: ({ principal }) => rows(db, sql`SELECT ${ticketColumns} FROM ${ticketFrom} WHERE t.created_by = ${principal.userId} ORDER BY t.created_at DESC`),
    }),
    // Open to any signed-in user because delegates handle areas too; the query returns only what is theirs.
    route({
      method: 'get', path: '/helpdesk/queue', policy: { kind: 'self' },
      handler: async ({ principal }) => {
        if (!isHandler(principal)) throw forbidden();
        return rows(db, sql`SELECT ${ticketColumns} FROM ${ticketFrom} WHERE ${handledBy(principal)}
          ORDER BY t.status IN ('resolved','closed'), array_position(ARRAY['urgent','high','normal','low'], t.priority), t.created_at LIMIT 200`);
      },
    }),
    route({
      method: 'post', path: '/helpdesk/tickets', policy: { kind: 'permission', permission: 'helpdesk.create' }, body: ticketBody,
      handler: ({ body, principal, req, res }) => tx(db, async (trx) => {
        let area = areaFor[body.category];
        let clubId: string | null = null;
        if (body.category === 'event') {
          const event = body.eventId
            ? await found(trx, sql`SELECT kind, club_id FROM events WHERE id = ${body.eventId} AND status = 'published'`, 'Event') : null;
          area = event?.kind === 'proshow' ? 'proshows' : 'cultural';
          clubId = event?.club_id ?? null;
        }
        if (body.attachmentId) await found(trx, sql`SELECT id FROM attachments WHERE id = ${body.attachmentId} AND uploaded_by = ${principal.userId}`, 'Attachment');
        const row = await found(trx, sql`INSERT INTO helpdesk_tickets (created_by, category, area_id, club_id, event_id, subject, description, priority, attachment_id)
          VALUES (${principal.userId}, ${body.category}, (SELECT id FROM operational_areas WHERE key = ${area}), ${clubId},
            ${body.category === 'event' ? body.eventId ?? null : null}, ${body.subject}, ${body.description}, ${body.priority}, ${body.attachmentId ?? null})
          RETURNING id, number::int AS number`, 'Ticket');
        await ticketHistory(trx, row.id, principal, 'Raised');
        await log(trx, req, principal, 'helpdesk.create', 'helpdesk_ticket', row.id);
        await startTicketWorkflow(trx, principal.userId, { id: row.id, number: row.number, subject: body.subject });
        res.status(201);
        return row;
      }),
    }),
    route({
      method: 'get', path: '/helpdesk/tickets/:id', policy: { kind: 'self' }, params: idParam,
      handler: async ({ params, principal }) => {
        const { created_by: _, assignee_id, area_id: __, club_id: ___, ...t } = await readTicket(db, principal, params.id);
        const work = t.handler ? await first(db, sql`SELECT i.id AS "workflowId", (SELECT x.id FROM workflow_tasks x WHERE x.instance_id = i.id
            AND x.status IN ('ready','in_progress') AND x.completes_with LIKE 'ticket_%' LIMIT 1) AS "taskId"
          FROM workflow_instances i WHERE i.subject_type = 'ticket' AND i.subject_id = ${params.id} ORDER BY i.created_at DESC LIMIT 1`) : null;
        return {
          ...t, ...work,
          assignee: t.handler && assignee_id ? (await first(db, sql`SELECT full_name FROM users WHERE id = ${assignee_id}`))?.full_name : null,
          // Internal notes are for those handling the ticket.
          comments: await rows(db, sql`SELECT m.id, m.body, m.internal, m.created_at AS at, u.full_name AS author FROM ticket_comments m
            JOIN users u ON u.id = m.author_id WHERE m.ticket_id = ${params.id} AND (NOT m.internal OR ${t.handler}) ORDER BY m.created_at`),
          history: await rows(db, sql`SELECT h.id, h.change, h.created_at AS at, u.full_name AS actor FROM helpdesk_history h
            JOIN users u ON u.id = h.actor_id WHERE h.ticket_id = ${params.id} ORDER BY h.id`),
        };
      },
    }),
    route({
      method: 'post', path: '/helpdesk/tickets/:id/comments', policy: { kind: 'self' }, params: idParam, body: commentBody,
      handler: ({ params, body, principal, req }) => tx(db, async (trx) => {
        const t = await readTicket(trx, principal, params.id);
        const internal = !!body.internal && t.handler;
        await sql`INSERT INTO ticket_comments (ticket_id, author_id, body, internal) VALUES (${params.id}, ${principal.userId}, ${body.body}, ${internal})`.execute(trx);
        await log(trx, req, principal, 'helpdesk.comment', 'helpdesk_ticket', params.id);
        const tell = t.mine ? await handlersOf(trx, params.id) : internal ? [] : [t.created_by];
        await notify(trx, tell.filter((u) => u !== principal.userId), { kind: 'helpdesk', title: `New reply on ticket #${t.number}`, link: `/help/${params.id}` });
        await broadcast(trx, 'helpdesk', [`user:${principal.userId}`]);
      }),
    }),
    route({
      method: 'patch', path: '/helpdesk/tickets/:id', policy: { kind: 'self' }, params: idParam, body: ticketPatch,
      handler: ({ params, body, principal, req }) => tx(db, (trx) => updateTicket(trx, req, principal, params.id, body)),
    }),
  ];
}
