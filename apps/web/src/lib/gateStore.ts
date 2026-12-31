/** What a guard's phone keeps so it can go on scanning without a connection. */
import type { ScanReason, SignedList } from '@atmos/contracts';

export interface StoredList extends SignedList {
  key: string; userId: string; scannerGroupId: string; keys: { version: number; publicKey: string }[];
  /** Server clock minus this phone's, in milliseconds */
  ahead: number;
}
export interface StoredScan {
  scanId: string; userId: string; deviceId: string; credential: string; scannerGroupId: string; listId: string | null; windowId: string | null;
  code: string; passId: string; accepted: boolean; reason: ScanReason | null;
  /** Milliseconds by the server's clock */
  scannedAt: number;
  state: 'waiting' | 'synced' | 'rejected'; syncedAt?: number; message?: string;
}

function open() {
  return new Promise<IDBDatabase>((done, fail) => {
    const request = indexedDB.open('atmos-gate', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('lists', { keyPath: 'key' });
      const scans = request.result.createObjectStore('scans', { keyPath: 'scanId' });
      scans.createIndex('pass', 'passId');
      scans.createIndex('state', 'state');
    };
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error);
  });
}
/** Resolves only once the change is safely stored. */
async function use<T>(name: 'lists' | 'scans', mode: IDBTransactionMode, run: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode, mode === 'readwrite' ? { durability: 'strict' } : {});
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Not saved'));
      run(tx.objectStore(name), (v) => { value = v; });
    });
  } finally { db.close(); }
}
const ask = <T,>(name: 'lists' | 'scans', query: (store: IDBObjectStore) => IDBRequest<T>) =>
  use<T>(name, 'readonly', (store, done) => { const request = query(store); request.onsuccess = () => done(request.result); });

const listKey = (userId: string, scannerGroupId: string) => `${userId}:${scannerGroupId}`;
export const saveList = (list: Omit<StoredList, 'key'>) => use<void>('lists', 'readwrite', (s) => { s.put({ ...list, key: listKey(list.userId, list.scannerGroupId) }); });
export const lists = async (userId: string) => (await ask<StoredList[]>('lists', (s) => s.getAll())).filter((l) => l.userId === userId);

/**
 * Reads this pass's earlier scans, decides, and records the result in one step.
 * Two codes read at the same moment, or in two tabs, therefore cannot both use the last entry.
 */
export const decide = (passId: string, judge: (earlier: StoredScan[]) => StoredScan) => use<StoredScan>('scans', 'readwrite', (store, done) => {
  const request = store.index('pass').getAll(passId);
  request.onsuccess = () => { const scan = judge(request.result as StoredScan[]); store.put(scan); done(scan); };
});

/** Oldest first. */
export const scansIn = async (state: StoredScan['state']) => (await ask<StoredScan[]>('scans', (s) => s.index('state').getAll(state))).sort((a, b) => a.scannedAt - b.scannedAt);
export const settle = (changes: { scanId: string; state: StoredScan['state']; message?: string | undefined }[], at: number) => use<void>('scans', 'readwrite', (store) => {
  for (const { scanId, state, message } of changes) {
    const request = store.get(scanId);
    request.onsuccess = () => { if (request.result) store.put({ ...request.result, state, syncedAt: at, ...(message && { message }) }); };
  }
});
const removeScans = (gone: (scan: StoredScan) => boolean) => use<void>('scans', 'readwrite', (store) => {
  const request = store.openCursor();
  request.onsuccess = () => { const cursor = request.result; if (!cursor) return; if (gone(cursor.value as StoredScan)) cursor.delete(); cursor.continue(); };
});
export const dismiss = (scanId: string) => removeScans((s) => s.scanId === scanId && s.state === 'rejected');
/** Synced scans are kept for a day, because they stop the same pass being used again at this phone. */
export const prune = (now: number) => removeScans((s) => s.state === 'synced' && now - s.scannedAt > 86_400_000);
/** On sign-out. Scans the server has not taken stay, for this guard to sign in and send. */
export async function clearGate(userId: string) {
  await use<void>('lists', 'readwrite', (store) => {
    const kept = store.getAll();
    kept.onsuccess = () => { for (const l of kept.result as StoredList[]) if (l.userId === userId) store.delete(l.key); };
  });
  await removeScans((s) => s.userId === userId && s.state === 'synced');
}
