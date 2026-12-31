/**
 * Where a scanned code leads, or null if it is not one of ours.
 * Only this site's two payment paths are accepted, so a code can never send someone anywhere else.
 */
export function payPath(text: string, origin = window.location.origin): string | null {
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.origin !== origin) return null;
  return /^\/pay\/(s\/[A-Za-z0-9-]{1,40}|o\/[\w-]{43})$/.test(url.pathname) ? url.pathname : null;
}
export const stallLink = (code: string) => `${window.location.origin}/pay/s/${code}`;
export const orderLink = (token: string) => `${window.location.origin}/pay/o/${token}`;

/**
 * One ID per order on this device. Sending the same approval again, after a lost connection
 * or a reload, reuses it, and the server charges once for each ID.
 */
export function approvalKey(token: string): string {
  const name = `atmos-pay:${token}`;
  const key = sessionStorage.getItem(name) ?? crypto.randomUUID();
  sessionStorage.setItem(name, key);
  return key;
}
