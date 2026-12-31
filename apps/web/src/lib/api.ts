import { apiErrorSchema, type Session } from '@atmos/contracts';
import { z } from 'zod';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string[]> | undefined;
  constructor(status: number, code: string, message: string, fields?: Record<string, string[]>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** The access token lives in memory only. The refresh token is a cookie scripts cannot read. */
let accessToken: string | null = null;
export const getToken = () => accessToken;
export const setToken = (token: string | null) => { accessToken = token; };

/** On a weak signal a request can hang for minutes. After this long it counts as no answer. */
const TIMEOUT = 15_000;
/** The server gave no usable answer, so whether it acted is unknown. */
export const noAnswer = (err: unknown) => err instanceof ApiError && (err.status === 0 || err.status >= 500);

async function send(method: string, path: string, body?: unknown, timeout = TIMEOUT): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      signal: AbortSignal.timeout(timeout),
      headers: {
        Accept: 'application/json',
        ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'unreachable', 'The server could not be reached');
  }
  if (res.status === 204) return undefined;
  let data: unknown = null;
  let whole = true;
  try { data = await res.json(); } catch { whole = false; }
  if (res.ok && !whole) throw new ApiError(0, 'unreachable', 'The connection dropped before the answer arrived');
  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(data);
    if (!parsed.success) throw new ApiError(res.status, 'unexpected', 'The server could not be reached');
    const { code, message, fields } = parsed.data.error;
    throw new ApiError(res.status, code, message, fields);
  }
  return data;
}

let refreshing: Promise<Session | null> | null = null;
/**
 * One refresh at a time, across tabs too: each refresh token works once,
 * and presenting a used one ends the session.
 */
export function refreshSession(): Promise<Session | null> {
  const run = async () => {
    try {
      const session = await send('POST', '/auth/refresh') as Session;
      setToken(session.accessToken);
      return session;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) { setToken(null); return null; }
      throw err;
    }
  };
  refreshing ??= (navigator.locks ? navigator.locks.request('atmos-refresh', run) : run()).finally(() => { refreshing = null; });
  return refreshing;
}

export async function request<T>(method: string, path: string, body?: unknown, timeout?: number): Promise<T> {
  try {
    return await send(method, path, body, timeout) as T;
  } catch (err) {
    const expired = err instanceof ApiError && err.code === 'unauthenticated' && !path.startsWith('/auth/');
    if (!expired || !await refreshSession()) throw err;
    return await send(method, path, body, timeout) as T;
  }
}

/** Fetches and checks the response against a shared contract. */
export async function get<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S>> {
  return schema.parse(await request('GET', path));
}

/** Files need the access token too, so they are fetched rather than linked. */
export async function file(path: string, upload?: Blob): Promise<Response> {
  const attempt = () => fetch(`/api/v1${path}`, {
    ...(upload && { method: 'POST', body: upload }),
    headers: { ...(accessToken && { Authorization: `Bearer ${accessToken}` }), ...(upload && { 'Content-Type': upload.type || 'image/png' }) },
  });
  let res = await attempt();
  if (res.status === 401 && await refreshSession()) res = await attempt();
  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null));
    throw new ApiError(res.status, 'file', parsed.success ? parsed.data.error.message : 'The file could not be transferred');
  }
  return res;
}
export const uploadImage = async (image: Blob) => ((await (await file('/attachments', image)).json()) as { id: string }).id;
