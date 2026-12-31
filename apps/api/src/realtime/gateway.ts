import type { Server as HttpServer } from 'node:http';
import type { ClientToServerEvents, ServerToClientEvents } from '@atmos/contracts';
import type { Logger } from 'pino';
import { Server, type Socket } from 'socket.io';
import { holds, loadPrincipal, type Principal } from '../core/principal.ts';
import { verifyAccessToken } from '../core/tokens.ts';
import type { Database } from '../db/client.ts';
import type { AccessNotifier } from '../modules/deps.ts';

interface SocketData { userId?: string; sessionId?: string; expiresAt?: number }
type Events = Record<string, never>;
export type Gateway = Server<ClientToServerEvents, ServerToClientEvents, Events, SocketData>;
type Client = Socket<ClientToServerEvents, ServerToClientEvents, Events, SocketData>;

/** Rooms are chosen here from the database. Clients cannot ask to join one. */
export function roomsFor(p: Principal): string[] {
  const rooms = [`user:${p.userId}`, `session:${p.sessionId}`];
  if (p.mustChangePassword) return rooms;
  rooms.push('members');
  if (p.role === 'super_admin') rooms.push('admin');
  for (const [key, d] of p.departments) if (d.permissions.size) rooms.push(`dept:${key}`);
  for (const [id, c] of p.clubs) if (c.permissions.size) rooms.push(`club:${id}`);
  // Areas can be handed to any department or person (decision D7).
  if (holds(p, 'accommodation.manage')) rooms.push('area:accommodation');
  if (holds(p, 'vendors.manage')) rooms.push('area:vendors');
  if (p.vendor) rooms.push(`vendor:${p.vendor.id}`);
  return rooms;
}

export function createGateway(
  http: HttpServer, opts: { webOrigin: string; secret: string; db: Database; log: Logger },
): Gateway & { access: AccessNotifier } {
  const { webOrigin, secret, db, log } = opts;
  const io: Gateway = new Server(http, {
    cors: { origin: webOrigin },
    maxHttpBufferSize: 100_000,
    // CORS does not cover WebSocket connections, so check their origin here.
    allowRequest: (req, done) => {
      const { origin, host } = req.headers;
      done(null, !origin || origin === webOrigin || URL.parse(origin)?.host === host);
    },
  });

  async function join(socket: Client) {
    const { userId, sessionId } = socket.data;
    if (!userId || !sessionId) return;
    const principal = await loadPrincipal(db, userId, sessionId);
    if (!principal) return void socket.disconnect(true);
    const wanted = new Set(roomsFor(principal));
    for (const room of socket.rooms) if (room !== socket.id && !wanted.has(room)) await socket.leave(room);
    await socket.join([...wanted]);
  }

  // No token: an anonymous connection that can only ping. A bad token is refused.
  io.use(async (socket, next) => {
    const token: unknown = socket.handshake.auth?.token;
    if (!token) return next();
    const claims = typeof token === 'string' ? await verifyAccessToken(secret, token) : null;
    if (!claims) return next(new Error('unauthenticated'));
    socket.data = claims;
    try { await join(socket); next(); } catch (err) { next(err as Error); }
  });

  io.on('connection', (socket) => {
    log.debug({ socketId: socket.id }, 'socket connected');
    if (socket.data.expiresAt) {
      const timer = setTimeout(() => socket.disconnect(true), socket.data.expiresAt - Date.now());
      socket.on('disconnect', () => clearTimeout(timer));
    }
    socket.emit('system:hello', { time: new Date().toISOString() });
    socket.on('system:ping', (reply) => {
      if (typeof reply === 'function') reply({ time: new Date().toISOString() });
    });
  });

  const access: AccessNotifier = {
    async changed(userId) {
      for (const socket of io.sockets.sockets.values()) {
        if (socket.data.userId !== userId) continue;
        await join(socket);
        if (socket.connected) socket.emit('access:changed');
      }
    },
    signedOut: (sessionId) => io.in(`session:${sessionId}`).disconnectSockets(true),
  };
  return Object.assign(io, { access });
}
