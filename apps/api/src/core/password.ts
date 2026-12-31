import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(argon2);
const PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 };

/** Argon2id in the standard PHC string form, so parameters can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const hash = await derive('argon2id', { message: password, nonce, ...PARAMS });
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${nonce.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored);
  if (!match) return false;
  const [, memory, passes, parallelism, nonce, expected] = match;
  const want = Buffer.from(expected!, 'base64url');
  const got = await derive('argon2id', {
    message: password, nonce: Buffer.from(nonce!, 'base64url'),
    memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism), tagLength: want.length,
  });
  return timingSafeEqual(got, want);
}

export const temporaryPassword = () => randomBytes(12).toString('base64url');
