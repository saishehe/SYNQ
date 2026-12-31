import { toBase64Url } from '@atmos/contracts';

export interface PassKey { privateKey: CryptoKey; publicKey: string }

const wait = <T,>(request: IDBRequest<T>) => new Promise<T>((done, fail) => { request.onsuccess = () => done(request.result); request.onerror = () => fail(request.error!); });

async function open() {
  const request = indexedDB.open('atmos-pass', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('keys');
  return wait(request);
}

/**
 * This phone's own signing key, made once for each account used on it.
 * The browser keeps the private half and will not reveal it, even to this app.
 */
export async function passKey(userId: string): Promise<PassKey> {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) throw new Error('This browser cannot hold a pass. Open the app over a secure (https) address in an up-to-date browser');
  const db = await open();
  try {
    const kept = await wait<PassKey | undefined>(db.transaction('keys').objectStore('keys').get(userId));
    if (kept) return kept;
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const made: PassKey = { privateKey: pair.privateKey, publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))) };
    // Another tab may have made one meanwhile. The first one saved wins, so both tabs use the same key.
    const store = db.transaction('keys', 'readwrite').objectStore('keys');
    const first = await wait<PassKey | undefined>(store.get(userId));
    if (first) return first;
    await wait(store.put(made, userId));
    return made;
  } finally { db.close(); }
}
