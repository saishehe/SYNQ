import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';

export const ACCESS_SECONDS = 15 * 60;
export const REFRESH_MS = 7 * 24 * 60 * 60 * 1000;

const key = (secret: string) => new TextEncoder().encode(secret);

export const signAccessToken = (secret: string, userId: string, sessionId: string) =>
  new SignJWT({ sid: sessionId }).setProtectedHeader({ alg: 'HS256' }).setSubject(userId)
    .setAudience('atmos').setIssuedAt().setExpirationTime(`${ACCESS_SECONDS}s`).sign(key(secret));

export async function verifyAccessToken(secret: string, token: string) {
  try {
    const { payload } = await jwtVerify(token, key(secret), { algorithms: ['HS256'], audience: 'atmos' });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || !payload.exp) return null;
    return { userId: payload.sub, sessionId: payload.sid, expiresAt: payload.exp * 1000 };
  } catch { return null; }
}

export const newRefreshToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest();
