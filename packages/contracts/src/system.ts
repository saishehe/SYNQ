import { z } from 'zod';

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.array(z.string())).optional(),
    requestId: z.string(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

export const systemStatusSchema = z.object({
  api: z.literal('up'),
  database: z.discriminatedUnion('state', [
    z.object({
      state: z.literal('up'),
      latencyMs: z.number(),
      migrations: z.object({ applied: z.number().int(), pending: z.number().int() }),
    }),
    z.object({ state: z.literal('down') }),
  ]),
  time: z.iso.datetime(),
});
export type SystemStatus = z.infer<typeof systemStatusSchema>;

/** Socket.IO events. Private rooms are joined by the server only, once sign-in exists. */
export interface ServerToClientEvents {
  'system:hello': (message: { time: string }) => void;
  /** Permissions or memberships changed: reload them. Carries no data. */
  'access:changed': () => void;
  /** Something this connection may see has changed: fetch it again. Carries no data. */
  changed: (message: { topic: string }) => void;
}
export interface ClientToServerEvents {
  'system:ping': (reply: (message: { time: string }) => void) => void;
}
