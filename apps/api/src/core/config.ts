import { createPrivateKey } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';

function isSigningKey(value: string) {
  try { return createPrivateKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'pkcs8' }).asymmetricKeyType === 'ed25519'; } catch { return false; }
}
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** For each signed-in person, and for each network address before sign-in. A whole campus can share one address. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(1200),
  /** New accounts from one network address. */
  REGISTRATIONS_PER_HOUR: z.coerce.number().int().positive().default(1000),
  WEB_ORIGIN: z.url().default('http://localhost:5173'),
  DATABASE_URL: postgresUrl,
  /** Payments above this ask for the account password. 50000 paise is ₹500. */
  PAYMENT_PASSWORD_ABOVE_PAISE: z.coerce.number().int().min(0).default(50_000),
  JWT_SECRET: z.string().min(32),
  /** Signs entry passes: an Ed25519 private key (PKCS#8, base64). It stays on the server; guards receive only the public half. */
  PASS_SIGNING_KEY: z.string().refine(isSigningKey, 'Not an Ed25519 private key').optional(),
  /** Raise by one whenever the key changes. Earlier public keys stay trusted until revoked. */
  PASS_KEY_VERSION: z.coerce.number().int().min(1).max(65535).default(1),
  UPLOAD_DIR: z.string().default(join(import.meta.dirname, '../../../../uploads')),
  /** Number of proxies in front of the app, so rate limits see the visitor's address. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  STUDENT_EMAIL_DOMAIN: z.string().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]+$/).default('hyderabad.bits-pilani.ac.in'),
}).refine((c) => c.NODE_ENV !== 'production' || c.PASS_SIGNING_KEY, { path: ['PASS_SIGNING_KEY'], message: 'Required in production' });
export type Config = z.infer<typeof schema>;

/** Reports which settings are wrong, never their values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration. Check .env against .env.example:\n${problems}`);
  }
  return result.data;
}
