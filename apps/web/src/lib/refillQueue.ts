import { ApiError, noAnswer, request } from './api.ts';

/**
 * Cash refills taken without a connection. Each keeps the ID it was given here,
 * so sending one twice credits it once. Nothing in this queue can be spent.
 */
export interface QueuedRefill {
  id: string; operatorId: string; account: string; amountPaise: number; method: 'cash';
  capturedAt: string; capturedOffline: true; receiptCode: string; error?: string;
}

function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('atmos-counter', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('refills', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('refills', mode);
      const request = run(tx.objectStore('refills'));
      tx.oncomplete = () => { open.result.close(); resolve(request.result); };
      tx.onerror = () => { open.result.close(); reject(tx.error); };
    };
  });
}

export const queued = async (operatorId: string) =>
  (await store<QueuedRefill[]>('readonly', (s) => s.getAll())).filter((r) => r.operatorId === operatorId);
export const save = (refill: QueuedRefill) => store('readwrite', (s) => s.put(refill));
export const remove = (id: string) => store('readwrite', (s) => s.delete(id));

export function receiptCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `R-${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => letters[b % letters.length]).join('')}`;
}

/** Sends each waiting refill once. A record the server objects to is marked and does not hold up the rest. */
export async function sendRefills(operatorId: string): Promise<number> {
  let sent = 0;
  for (const { operatorId: _, error: __, ...body } of await queued(operatorId)) {
    try {
      await request('POST', '/refills', body);
      // Credited, or kept on the server as a failed refill to correct. Either way it is recorded there.
      await remove(body.id);
      sent++;
    } catch (err) {
      if (noAnswer(err) || !(err instanceof ApiError) || err.status === 401 || err.status === 429) throw err;
      await save({ ...body, operatorId, error: err.message });
    }
  }
  return sent;
}
