import { useCallback, useEffect, useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { rupees, toPaise, when } from '../../lib/format.ts';
import { SyncStatus } from '../../design/SyncStatus.tsx';
import { ApiError, noAnswer, request } from '../../lib/api.ts';
import { keepStorage } from '../../lib/pwa.ts';
import { useLiveState } from '../../lib/realtime.ts';
import { useSync } from '../../lib/useSync.ts';
import { useOnline } from '../../lib/online.ts';
import { queued, type QueuedRefill, receiptCode, save, sendRefills } from '../../lib/refillQueue.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';

interface Refill { id: string; account: string; accountName: string | null; amountPaise: number; method: string; status: string; failureReason: string | null; receiptCode: string | null; offline: boolean; capturedAt: string; operator: string; returnedAt: string | null; reversed: boolean }
interface Shift { id: string; openedAt: string; openingFloatPaise: number; takenPaise: number }

export function Counter() {
  const { me } = useAuth();
  const operator = me!.id;
  const online = useOnline();
  const live = useLiveState();
  const change = useChange();
  const current = useGet<{ shift: Shift | null }>('/shifts/current');
  const shift = current.data?.shift;
  const recent = useGet<Refill[]>('/refills');
  const [queue, setQueue] = useState<QueuedRefill[]>([]);
  const [message, setMessage] = useState('');
  const reload = useCallback(() => queued(operator).then(setQueue), [operator]);

  const refetch = recent.refetch;
  useEffect(() => { void reload(); }, [reload]);
  const sync = useSync(`refills:${operator}`, queue.length, useCallback(() => sendRefills(operator).finally(async () => { await reload(); await refetch(); }), [operator, reload, refetch]));

  async function take(v: Record<string, string>) {
    setMessage('');
    const amountPaise = toPaise(v.amount);
    if (!v.account || !(amountPaise > 0)) throw new Error('Enter the student ID or email and an amount');
    const base = { id: crypto.randomUUID(), account: v.account, amountPaise, capturedAt: new Date().toISOString() };
    if (v.method === 'swd') {
      if (!navigator.onLine) throw new Error('SWD deductions do not work offline');
      await request('POST', '/refills', { ...base, method: 'swd', capturedOffline: false });
      setMessage(`SWD refill of ${rupees(amountPaise)} recorded (mock: no real deduction).`);
    } else {
      const cash = { ...base, method: 'cash' as const, receiptCode: receiptCode() };
      try {
        if (!navigator.onLine) throw new ApiError(0, 'unreachable', 'Offline');
        await request('POST', '/refills', { ...cash, capturedOffline: false });
        setMessage(`${rupees(amountPaise)} added. Receipt ${cash.receiptCode}.`);
      } catch (err) {
        if (!noAnswer(err)) throw err;
        // Same ID as the attempt above, in case that one did reach the server.
        await save({ ...cash, capturedOffline: true, operatorId: operator });
        keepStorage();
        await reload();
        setMessage(`Saved on this device. Receipt ${cash.receiptCode}. NOT spendable until it syncs.`);
        return;
      }
    }
    await recent.refetch();
  }

  return (
    <>
      <SyncStatus live={live} waiting={queue.length} held={queue.filter((q) => q.error).length} sync={sync} />
      {live === 'offline' && <p className="text-warn">Offline. Cash refills are saved on this device, even if you close the app. They are sent once it is open with a connection. SWD deductions are unavailable.</p>}
      <Problem message={change.error} />
      <Block title="Cash shift">
        {shift ? (
          <>
            <p className="mb-3 text-sm">Open since {when(shift.openedAt)}. Float {rupees(shift.openingFloatPaise)}, taken {rupees(shift.takenPaise)}.</p>
            <Form submit="Close shift" reset onSubmit={async (v) => {
              if (queue.length) throw new Error('Sync the queued refills before closing the shift');
              const result = await change.run<{ expectedPaise: number; countedPaise: number }>('POST', `/shifts/${shift.id}/close`, { countedPaise: toPaise(v.counted) });
              setMessage(`Shift closed. Expected ${rupees(result.expectedPaise)}, counted ${rupees(result.countedPaise)}.`);
            }}>
              <Field label="Cash counted, in rupees" name="counted" inputMode="decimal" />
            </Form>
          </>
        ) : !current.data ? (
          <p className="text-sm text-muted">{current.error ? 'Your shift cannot be checked without a connection. If you had opened one, you can go on taking cash.' : 'Loading'}</p>
        ) : (
          <Form submit="Open shift" onSubmit={(v) => change.run('POST', '/shifts', { openingFloatPaise: toPaise(v.float ?? '0') })}>
            <Field label="Opening float, in rupees" name="float" inputMode="decimal" defaultValue="0" />
          </Form>
        )}
      </Block>
      <Block title="Add money to a wallet">
        <Form submit="Record refill" reset onSubmit={take}>
          <Field label="Student ID or email" name="account" autoComplete="off" />
          <Field label="Amount in rupees" name="amount" inputMode="decimal" />
          <Select label="Paid by" name="method" options={[['cash', 'Cash'], ...(online ? [['swd', 'SWD (students only, mock)'] as const] : [])]} />
        </Form>
        {message && <p role="status" className="mt-3 text-good">{message}</p>}
      </Block>
      {queue.length > 0 && (
        <Block title={`Waiting to sync (${queue.length})`}>
          <ul className="mb-3 space-y-1 text-sm">
            {queue.map((q) => <li key={q.id}>{q.receiptCode}: {rupees(q.amountPaise)} for {q.account}{q.error && <span className="text-bad">. {q.error}</span>}</li>)}
          </ul>
          <Button disabled={!online || sync.phase === 'syncing'} onClick={sync.again}>Sync now</Button>
        </Block>
      )}
      <Block title="Recent refills">
        <Table query={recent} rowKey={(r) => r.id} empty="No refills yet." columns={[
          { head: 'Account', cell: (r) => r.accountName ?? r.account }, { head: 'Amount', cell: (r) => rupees(r.amountPaise) },
          { head: 'Method', cell: (r) => `${r.method}${r.offline ? ' (taken offline)' : ''}` },
          { head: 'Status', cell: (r) => (r.returnedAt ? 'Cash returned' : r.reversed ? 'Reversed' : r.status === 'failed' ? <span className="text-bad">{r.failureReason}</span> : r.status) },
          { head: 'Taken', cell: (r) => `${r.operator}, ${when(r.capturedAt)}` },
          { head: '', cell: (r) => r.status === 'failed' && !r.returnedAt && (
            <Button onClick={() => {
              const account = window.prompt(`Correct student ID or email for receipt ${r.receiptCode}`);
              if (account) void change.act('POST', `/refills/${r.id}/resolve`, { account });
            }}>Correct account</Button>
          ) },
        ]} />
      </Block>
    </>
  );
}
