import type { Config } from '../core/config.ts';
import type { Database } from '../db/client.ts';

/** Tells open live connections that someone's access changed. */
export interface AccessNotifier {
  changed(userId: string): Promise<void>;
  signedOut(sessionId: string): void;
}
export interface ModuleDeps { db: Database; config: Config; access: AccessNotifier }
