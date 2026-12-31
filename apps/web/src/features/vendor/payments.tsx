import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Bars } from '../../design/Bars.tsx';
import { Table } from '../../design/Data.tsx';
import { Button } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { Qr } from '../../design/Qr.tsx';
import { request } from '../../lib/api.ts';
import { rupees, when } from '../../lib/format.ts';
import { orderLink, stallLink } from '../../lib/payCode.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { type Line, Lines, orderStates, Picker, TimeLeft } from '../pay/shared.tsx';

interface Quote { id: string; token: string }
interface QuoteState { status: 'open' | 'used' | 'expired' | 'cancelled'; totalPaise: number; expiresAt: string; refusedAt: string | null; orderCode: string | null; items: Line[] }

/** The stall enters the order and shows a code. The customer's own phone pays; this screen cannot. */
export function TakePaymentPage() {
  const menu = useGet<{ id: string; name: string; pricePaise: string; available: boolean; stock: number | null }[]>('/vendor/menu');
  const [quote, setQuote] = useState<Quote | null>(null);
  return (
    <Page title="Take payment" intro="Enter the order and show the code. The customer scans it and approves the exact amount on their own phone.">
      {quote ? <Waiting key={quote.id} quote={quote} done={() => setQuote(null)} /> : menu.data ? (
        menu.data.length ? <Picker submit="Show payment code" onSubmit={async (items) => setQuote(await request<Quote>('POST', '/vendor/quotes', { items }))}
          items={menu.data.map((m) => ({ id: m.id, name: m.name, pricePaise: Number(m.pricePaise), available: m.available && m.stock !== 0, most: m.stock }))} />
          : <p className="text-muted">Add items to your menu first.</p>
      ) : menu.error ? <Problem message={menu.error.message} /> : <p className="text-muted">Loading</p>}
    </Page>
  );
}

function Waiting({ quote, done }: { quote: Quote; done: () => void }) {
  const change = useChange();
  const path = `/vendor/quotes/${quote.id}`;
  // Live updates arrive first; asking as well covers a dropped live connection while someone is standing at the stall.
  const state = useQuery({ queryKey: [path], queryFn: () => request<QuoteState>('GET', path), refetchInterval: (q) => (q.state.data && q.state.data.status !== 'open' ? false : 4_000) });
  const q = state.data;
  if (!q) return state.error ? <Problem message={state.error.message} /> : <p className="text-muted">Loading</p>;
  if (q.status !== 'open') {
    return (
      <div className="space-y-5">
        {q.status === 'used'
          ? <p role="status" className="text-good">Paid {rupees(q.totalPaise)}. Order <strong className="display block pt-3 text-5xl tracking-normal text-ink">{q.orderCode}</strong></p>
          : <p role="status" className="text-warn">{q.status === 'expired' ? 'The code timed out. Nothing was paid.' : 'Withdrawn. Nothing was paid.'}</p>}
        <Lines items={q.items} totalPaise={q.totalPaise} />
        <Button tone="main" className="min-h-11" onClick={done}>New order</Button>
      </div>
    );
  }
  return (
    <div className="grid gap-8 sm:grid-cols-[18rem_1fr]">
      <Qr text={orderLink(quote.token)} label="Payment code for this order" />
      <div className="space-y-4">
        <p className="display text-4xl">{rupees(q.totalPaise)}</p>
        <Lines items={q.items} totalPaise={q.totalPaise} />
        <p role="status">{q.refusedAt ? <span className="text-warn">An attempt did not go through. Ask the customer to check their phone, then try again.</span> : 'Waiting for the customer to approve. Do not hand over the order yet.'}</p>
        {state.isError && <p role="alert" className="text-bad">No connection. This screen may be out of date.</p>}
        <TimeLeft until={q.expiresAt} onEnd={() => void state.refetch()} />
        <Problem message={change.error} />
        <Button disabled={change.busy} onClick={() => void change.act('POST', `${path}/cancel`)}>Withdraw this order</Button>
      </div>
    </div>
  );
}

export function StallCodePage() {
  const { me } = useAuth();
  const stall = me!.vendor!;
  return (
    <Page title={stall.name}>
      <Qr text={stallLink(stall.stallCode)} label={`Payment code for ${stall.name}`} />
      <p>Scan to order and pay from your ATMOS wallet. Stall code {stall.stallCode}</p>
      <div className="space-y-3 print:hidden">
        <Button onClick={() => window.print()}>Print</Button>
        <p className="max-w-xl text-sm text-muted">Put this at your counter. Customers choose items from your menu and pay on their own phone; the order then appears under Orders.</p>
      </div>
    </Page>
  );
}

interface Order { id: string; code: string; status: string; totalPaise: number; createdAt: string; items: Line[]; refundReason: string | null; refundNote: string | null; refundStatus: string | null }
export function VendorOrdersPage() {
  const orders = useGet<Order[]>('/vendor/orders');
  const change = useChange();
  const set = (o: Order, status: string) => void change.act('POST', `/vendor/orders/${o.id}/status`, { status });
  return (
    <Page title="Orders" intro="Every order here has been paid. Check the order code on the customer’s phone before handing it over.">
      <Problem message={change.error} />
      <Table query={orders} rowKey={(o) => o.id} empty="No orders yet." columns={[
        { head: 'Order', cell: (o) => <strong>{o.code}</strong> }, { head: 'Items', cell: (o) => o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ') },
        { head: 'Total', cell: (o) => rupees(o.totalPaise) }, { head: 'Paid', cell: (o) => when(o.createdAt) },
        { head: 'Status', cell: (o) => <>{orderStates[o.status]}{o.refundStatus === 'rejected' && <span className="block text-warn">Refund refused: {o.refundNote}</span>}{o.status === 'refund_requested' && <span className="block text-muted">{o.refundReason}</span>}</> },
        { head: '', cell: (o) => (
          <span className="flex flex-wrap gap-2">
            {o.status === 'paid' && <Button disabled={change.busy} onClick={() => set(o, 'ready')}>Ready</Button>}
            {(o.status === 'paid' || o.status === 'ready') && <Button disabled={change.busy} onClick={() => set(o, 'collected')}>Collected</Button>}
            {['paid', 'ready', 'collected'].includes(o.status) && (
              <Button disabled={change.busy} onClick={() => {
                const reason = window.prompt(`Why should order ${o.code} be refunded? DOSM decides.`);
                if (reason?.trim()) void change.act('POST', `/vendor/orders/${o.id}/refund`, { reason });
              }}>Request refund</Button>
            )}
          </span>
        ) },
      ]} />
    </Page>
  );
}

interface Sales {
  revenuePaise: number; orders: number; averagePaise: number; refundedPaise: number; refunds: number;
  byItem: { name: string; quantity: number; revenuePaise: number }[]; byDay: { day: string; orders: number; revenuePaise: number }[]; byHour: { hour: number; orders: number; revenuePaise: number }[];
}
const count = (n: number) => `${n} ${n === 1 ? 'order' : 'orders'}`;
const dayName = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const moves: Record<string, string> = { purchase: 'Sale', refund: 'Refund' };

export function SalesPage() {
  const [days, setDays] = useState(7);
  const sales = useGet<Sales>(`/vendor/sales?days=${days}`);
  const ledger = useGet<{ owedPaise: number; list: { id: string; kind: string; at: string; amountPaise: number; code: string | null }[] }>('/vendor/transactions');
  const s = sales.data;
  return (
    <Page title="Sales" intro="Wallet payments only. Refunded orders are left out of every total and chart except “Refunded”.">
      <label className="flex items-center gap-3 text-sm">Period
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="min-h-11 rounded border border-line bg-panel px-3">
          <option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>
        </select>
      </label>
      <Problem message={sales.error?.message ?? ledger.error?.message} />
      {!s && !sales.isError && <p className="text-muted">Loading</p>}
      {s && (
        <>
          <dl className="flex flex-wrap gap-x-12 gap-y-5">
            {[['Sales', rupees(s.revenuePaise)], ['Orders', s.orders], ['Average order', rupees(s.averagePaise)], ['Refunded', `${rupees(s.refundedPaise)} (${s.refunds})`]].map(([name, value]) => (
              <div key={name}><dt className="text-sm text-muted">{name}</dt><dd className="text-2xl font-semibold">{value}</dd></div>
            ))}
          </dl>
          {days > 1 && <Bars title="Sales by day" format={rupees} bars={s.byDay.map((d) => ({ label: dayName(d.day), value: d.revenuePaise, detail: count(d.orders) }))} />}
          <Bars title="Sales by hour of the day" format={rupees} bars={s.byHour.map((h) => ({ label: `${String(h.hour).padStart(2, '0')}:00`, value: h.revenuePaise, detail: count(h.orders) }))} />
          <Block title="By item">
            <Table query={{ ...sales, data: s.byItem } as never} rowKey={(i: Sales['byItem'][number]) => i.name} empty="No sales in this period." columns={[
              { head: 'Item', cell: (i) => i.name }, { head: 'Sold', cell: (i) => i.quantity }, { head: 'Sales', cell: (i) => rupees(i.revenuePaise) },
            ]} />
          </Block>
        </>
      )}
      {ledger.data && (
        <Block title="Transactions">
          <p className="mb-3">Sales minus refunds since the start: <strong>{rupees(ledger.data.owedPaise)}</strong>. This is what the fest owes your stall. Payouts are not handled here.</p>
          <Table query={{ ...ledger, data: ledger.data.list } as never} rowKey={(t: { id: string }) => t.id} empty="No transactions yet." columns={[
            { head: 'Order', cell: (t: { id: string; kind: string; at: string; amountPaise: number; code: string | null }) => t.code }, { head: 'Type', cell: (t) => moves[t.kind] ?? t.kind },
            { head: 'Amount', cell: (t) => <span className="tabular-nums">{t.amountPaise < 0 ? '−' : '+'}{rupees(Math.abs(t.amountPaise))}</span> }, { head: 'When', cell: (t) => when(t.at) },
          ]} />
        </Block>
      )}
    </Page>
  );
}
