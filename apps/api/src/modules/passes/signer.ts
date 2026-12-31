import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { encodeCertificate, listBytes, type PassCertificate, toBase64Url } from '@atmos/contracts';
import { sql } from 'kysely';
import type { Config } from '../../core/config.ts';
import { AppError } from '../../core/errors.ts';
import type { Database } from '../../db/client.ts';
import { first, rows, tx } from '../shared.ts';

/** The only code that touches the private key. It never leaves this closure: not to the database, a log or a response. */
export function createSigner(config: Pick<Config, 'PASS_SIGNING_KEY' | 'PASS_KEY_VERSION'>) {
  if (!config.PASS_SIGNING_KEY) return null;
  const version = config.PASS_KEY_VERSION;
  const privateKey = createPrivateKey({ key: Buffer.from(config.PASS_SIGNING_KEY, 'base64'), format: 'der', type: 'pkcs8' });
  const publicKey = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x!, 'base64url');
  let registered = false;

  return {
    version,
    /** Publishes the public half. A changed key under an old version number would make every issued pass look forged, so it is refused. */
    async register(db: Database) {
      if (registered) return;
      await tx(db, async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext('signing_keys'))`.execute(trx);
        const known = await first(trx, sql`SELECT public_key, status FROM signing_keys WHERE version = ${version}`);
        if (known && !publicKey.equals(known.public_key)) throw new Error(`PASS_SIGNING_KEY changed but PASS_KEY_VERSION is still ${version}. Raise it by one`);
        if (known?.status === 'revoked') throw new Error(`Signing key ${version} was revoked. Create a new key and raise PASS_KEY_VERSION`);
        if (known?.status === 'active') return;
        await sql`UPDATE signing_keys SET status = 'retired' WHERE status = 'active'`.execute(trx);
        if (known) await sql`UPDATE signing_keys SET status = 'active' WHERE version = ${version}`.execute(trx);
        else await sql`INSERT INTO signing_keys (version, public_key) VALUES (${version}, ${publicKey})`.execute(trx);
      });
      registered = true;
    },
    /** "certificate.signature", which the attendee's phone puts inside every code it shows. */
    issue(certificate: Omit<PassCertificate, 'keyVersion'>): string {
      const bytes = encodeCertificate({ ...certificate, keyVersion: version });
      return `${toBase64Url(bytes)}.${toBase64Url(sign(null, bytes, privateKey))}`;
    },
    /** Signs a gate list, so a phone can tell if its copy was altered. */
    signList: (list: string) => sign(null, listBytes(list), privateKey),
  };
}
export type Signer = NonNullable<ReturnType<typeof createSigner>>;
export const signerMissing = () => new AppError(503, 'passes_unavailable', 'Passes are not set up on this server yet');

/** What guards receive. Retired keys stay trusted for passes signed before a rotation; revoked ones do not. */
export const publicKeys = async (db: Database) => (await rows(db, sql`SELECT version, public_key FROM signing_keys WHERE status <> 'revoked' ORDER BY version`))
  .map((k) => ({ version: k.version as number, publicKey: toBase64Url(k.public_key) }));
