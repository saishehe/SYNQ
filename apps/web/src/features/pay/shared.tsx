import { type FormEvent, useEffect, useState } from 'react';
import { Button } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { rupees } from '../../lib/format.ts';
import { useOnline } from '../../lib/online.ts';

export interface Line { name: string; quantity: number; unitPricePaise: number }
export interface Choice { id: string; name: string; pricePaise: number; available: boolean; most: number | null }
export const kinds: Record<string, string> = { refill_cash: 'Cash refill', refill_swd: 'SWD refill (mock)', purchase: 'Purchase', refund: 'Refund', correction: 'Refill corrected', ticket_sale: 'Ticket sale (mock)', ticket_refund: 'Ticket refund (mock)' };
export const orderStates: Record<string, string> = { paid: 'Paid, being prepared', ready: 'Ready to collect', collected: 'Collected', refund_requested: 'Refund being decided', refunded: 'Refunded' };
export const OFFLINE = 'You are offline. Wallet payments need a connection.';

export function Lines({ items, totalPaise }: { items: Line[]; totalPaise: number }) {
  return (
    <table className="w-full max-w-md text-left text-sm">
      <tbody>
        {items.map((i) => (
          <tr key={i.name} className="border-b border-line">
            <td className="py-2 pr-4">{i.quantity} × {i.name}</td><td className="py-2 text-right tabular-nums">{rupees(i.quantity * i.unitPricePaise)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr className="font-semibold"><th scope="row" className="py-2">Total</th><td className="py-2 text-right tabular-nums">{rupees(totalPaise)}</td></tr></tfoot>
    </table>
  );
}

/** Choose items from a menu. The total here is only a guide: the server prices the order itself. */
export function Picker({ items, submit, onSubmit }: { items: Choice[]; submit: string; onSubmit: (items: { itemId: string; quantity: number }[]) => Promise<unknown> }) {
  const online = useOnline();
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lines = items.filter((i) => i.available && chosen[i.id]).map((i) => ({ item: i, quantity: chosen[i.id]! }));
  const change = (id: string, by: number) => setChosen((c) => ({ ...c, [id]: Math.max(0, (c[id] ?? 0) + by) }));
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await onSubmit(lines.map((l) => ({ itemId: l.item.id, quantity: l.quantity }))); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={(e) => void send(e)} className="max-w-md space-y-4">
      <ul className="border-t border-line">
        {items.map((i) => {
          const n = chosen[i.id] ?? 0;
          return (
            <li key={i.id} className="flex items-center gap-3 border-b border-line py-2">
              <span className={`mr-auto ${i.available ? '' : 'text-muted'}`}>{i.name}<span className="block text-sm text-muted">{i.available ? rupees(i.pricePaise) : 'Sold out'}</span></span>
              {i.available && (
                <>
                  <Button aria-label={`One less ${i.name}`} className="min-h-11 min-w-11" disabled={!n} onClick={() => change(i.id, -1)}>−</Button>
                  <output aria-label={`Quantity of ${i.name}`} className="w-6 text-center tabular-nums">{n}</output>
                  <Button aria-label={`One more ${i.name}`} className="min-h-11 min-w-11" disabled={n >= (i.most ?? 20) || n >= 20} onClick={() => change(i.id, 1)}>+</Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-lg font-semibold" aria-live="polite">Total {rupees(lines.reduce((sum, l) => sum + l.item.pricePaise * l.quantity, 0))}</p>
      <Problem message={online ? error : OFFLINE} />
      <Button type="submit" tone="main" className="min-h-11" disabled={busy || !lines.length || !online}>{busy ? 'Working' : submit}</Button>
    </form>
  );
}

/** Time left by this device's clock. The server's clock decides, so `onEnd` asks it. */
export function TimeLeft({ until, onEnd }: { until: string; onEnd: () => void }) {
  const [now, setNow] = useState(Date.now());
  const left = Math.max(0, Math.ceil((new Date(until).getTime() - now) / 1000));
  useEffect(() => {
    if (!left) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [left > 0]);
  useEffect(() => { if (!left) onEnd(); }, [left > 0]);
  return <p className="text-sm text-muted">{left ? `Valid for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Time is up'}</p>;
}
