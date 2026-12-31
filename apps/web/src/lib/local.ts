/** What this device remembers for one person, so the app can open without a connection. Removed when they sign out. */
import type { Me } from '@atmos/contracts';

const ME = 'atmos-me';
const KEEP_DAYS = 3;
export function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}
/** A full or blocked store must not break the screen that is working now. */
export function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* it will not be there offline */ }
}

/** Shows the right screens offline. It grants nothing: the server checks every request. */
export const rememberMe = (me: Me) => write(ME, { me, at: Date.now() });
export function rememberedMe(): Me | null {
  const kept = read<{ me: Me; at: number }>(ME);
  return kept && Date.now() - kept.at < KEEP_DAYS * 86_400_000 ? kept.me : null;
}

export const passesKey = (userId: string) => `atmos-passes:${userId}`;
export const scannerKey = (userId: string) => `atmos-scanner:${userId}`;
export function forgetMe() {
  const id = read<{ me: Me }>(ME)?.me.id;
  localStorage.removeItem(ME);
  if (id) localStorage.removeItem(passesKey(id));
  return id;
}
