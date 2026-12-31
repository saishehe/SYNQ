import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { ApiError, request } from '../../lib/api.ts';
import { rupees, when } from '../../lib/format.ts';
import { useOnline } from '../../lib/online.ts';
import { approvalKey } from '../../lib/payCode.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { type Choice, kinds, type Line, Lines, OFFLINE, orderStates, Picker, TimeLeft } from './shared.tsx';

const link = 'underline underline-offset-4';

/** Opened by a stall's printed code: choose items, then approve the order. */
export function StallPage() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const stall = useGet<{ name: string; code: string; open: boolean; items: Choice[] }>(`/pay/stalls/${encodeURIComponent(code)}`);
  if (!stall.data) return <Page title="Pay a stall">{stall.error ? <Problem message={stall.error.message} /> : <p className="text-muted">Loading</p>}</Page>;
  const { name, open, items } = stall.data;
  return (
    <Page title={name} intro={`Stall code ${stall.data.code}. Nothing is charged until you approve the order on the next screen.`}>
      {!open && <p role="alert" className="text-warn">This stall is not taking payments right now.</p>}
      {open && !items.length && <p className="text-muted">This stall has not added its menu yet.</p>}
      {open && !!items.length && (
        <Picker items={items} submit="Review order" onSubmit={async (chosen) => {
          const { token } = await request<{ token: string }>('POST', '/pay/quotes', { stallCode: stall.data.code, items: chosen });
          await navigate(`/pay/o/${token}`);
        }} />
      )}
    </Page>
  );
}

interface Quote { status: 'open' | 'used' | 'expired' | 'cancelled'; totalPaise: number; expiresAt: string; items: Line[]; stall: { name: string; code: string; open: boolean }; receiptId: string | null; balancePaise: number; passwordNeeded: boolean }
interface Paid { receiptId: string; code: string }

/** The approval screen. The amount shown is sent back with the approval, and the server refuses any other. */
export function ApprovePage() {
  const { token = '' } = useParams();
  const online = useOnline();
  const change = useChange();
  const path = `/pay/quotes/${token}`;
  // Nobody is told who scanned a code, so this screen asks whether the stall withdrew it or someone else paid.
  const quote = useQuery({ queryKey: [path], queryFn: () => request<Quote>('GET', path), refetchInterval: (q) => (q.state.data?.status === 'open' ? 4_000 : false) });
  const [paid, setPaid] = useState<Paid | null>(null);
  const [unsure, setUnsure] = useState(false);
  const [note, setNote] = useState('');
  const q = quote.data;
  if (!q) return <Page title="Approve a payment">{quote.error ? <Problem message={quote.error.message} /> : online ? <p className="text-muted">Loading</p> : <Problem message={OFFLINE} />}</Page>;

  async function pay(password: string | undefined) {
    setNote('');
    try {
      setPaid(await change.run<Paid>('POST', `/pay/quotes/${token}/confirm`, { key: approvalKey(token), amountPaise: q!.totalPaise, ...(password && { password }) }));
    } catch (err) {
      // No answer, or the server failed: the payment may or may not have been made, so ask before saying either.
      if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) setUnsure(true);
      else throw err;
    }
  }
  async function check() {
    try {
      setPaid(await request<Paid>('GET', `/me/payments/${approvalKey(token)}`));
      setUnsure(false);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw new Error('Still no answer from the server. Check again in a moment');
      setUnsure(false);
      setNote('That payment did not go through. If you try again you will be charged only once.');
      await quote.refetch();
    }
  }

  const receipt = paid?.receiptId ?? q.receiptId;
  if (receipt) {
    return (
      <Page title="Paid" intro={`${rupees(q.totalPaise)} to ${q.stall.name}`}>
        {paid && <p>Show this order code at the stall: <strong className="display block pt-3 text-5xl tracking-normal">{paid.code}</strong></p>}
        <p><Link to={`/wallet/receipts/${receipt}`} className={link}>Open the receipt</Link></p>
      </Page>
    );
  }
  const short = q.totalPaise - q.balancePaise;
  const ended = { used: 'This order has already been paid.', expired: 'This order timed out. Nothing was charged. Ask the stall for a new code.', cancelled: 'The stall withdrew this order. Nothing was charged.' };
  return (
    <Page title={q.stall.name} intro={`Stall code ${q.stall.code}. Check that this is the stall in front of you.`}>
      <p className="display text-5xl">{rupees(q.totalPaise)}</p>
      <Lines items={q.items} totalPaise={q.totalPaise} />
      {unsure ? (
        <Block title="We do not know yet whether you paid">
          <p className="mb-3 text-warn">The connection dropped before the server answered. Check before you try again or walk away.</p>
          <Form submit="Check this payment" onSubmit={check} disabled={!online}>{!online && <p>{OFFLINE}</p>}</Form>
        </Block>
      ) : q.status !== 'open' ? (
        <p role="status" className="text-warn">{ended[q.status]} <Link to="/pay" className={link}>Scan again</Link></p>
      ) : (
        <>
          <div>
            <p className="text-sm">Your balance is {rupees(q.balancePaise)}{short <= 0 && `, and will be ${rupees(-short)} after this`}.</p>
            <TimeLeft until={q.expiresAt} onEnd={() => void quote.refetch()} />
          </div>
          {note && <p role="status" className="text-warn">{note}</p>}
          {!online && <Problem message={OFFLINE} />}
          {!q.stall.open && <Problem message="This stall is not taking payments right now." />}
          {short > 0
            ? <p role="alert" className="text-bad">You need {rupees(short)} more. Top up at a DOSM counter; this page updates when the money arrives.</p>
            : (
              <Form submit={`Pay ${rupees(q.totalPaise)}`} onSubmit={(v) => pay(v.password)} disabled={!online || !q.stall.open}>
                {q.passwordNeeded && <Field label="Your password, needed for this amount" name="password" type="password" autoComplete="current-password" />}
              </Form>
            )}
          <p className="text-sm"><Link to="/pay" className={link}>Do not pay</Link></p>
        </>
      )}
    </Page>
  );
}

export function WalletPage() {
  const wallet = useGet<{ balancePaise: number; transactions: { id: string; kind: string; amountPaise: number; at: string; stall: string | null; code: string | null }[] }>('/me/wallet');
  const orders = useGet<{ id: string; code: string; status: string; totalPaise: number; at: string; stall: string; receiptId: string; items: string }[]>('/me/orders');
  const list = { ...wallet, data: wallet.data?.transactions } as Parameters<typeof Table<NonNullable<typeof wallet.data>['transactions'][number]>>[0]['query'];
  return (
    <Page title="Wallet" intro="Top up at a DOSM counter. Only money that has synced shows here, and only that can be spent.">
      {wallet.data && <p className="display text-4xl">{rupees(wallet.data.balancePaise)}</p>}
      <p><Link to="/pay" className="inline-flex min-h-11 items-center rounded bg-ember px-4 text-sm font-semibold text-ground">Pay a stall</Link></p>
      <Block title="Orders">
        <Table query={orders} rowKey={(o) => o.id} empty="No orders yet." columns={[
          { head: 'Order', cell: (o) => <Link to={`/wallet/receipts/${o.receiptId}`} className={link}>{o.code}</Link> }, { head: 'Stall', cell: (o) => o.stall }, { head: 'Items', cell: (o) => o.items },
          { head: 'Total', cell: (o) => rupees(o.totalPaise) }, { head: 'Status', cell: (o) => orderStates[o.status] },
        ]} />
      </Block>
      <Block title="History">
        <Table query={list} rowKey={(t) => t.id} empty="No transactions yet." columns={[
          { head: 'What', cell: (t) => <Link to={`/wallet/receipts/${t.id}`} className={link}>{kinds[t.kind]}{t.stall && `, ${t.stall}`}</Link> },
          { head: 'Amount', cell: (t) => <span className="tabular-nums">{signed(t.amountPaise)}</span> }, { head: 'When', cell: (t) => when(t.at) },
        ]} />
      </Block>
    </Page>
  );
}
const signed = (paise: number) => `${paise < 0 ? '−' : '+'}${rupees(Math.abs(paise))}`;

interface Receipt {
  id: string; kind: string; at: string; amountPaise: number; note: string | null; reversesId: string | null; reversedBy: string | null;
  order: { code: string; status: string; stall: string; items: Line[] } | null; refill: { method: string; code: string | null; offline: boolean; takenAt: string } | null;
}
export function ReceiptPage() {
  const { id = '' } = useParams();
  const receipt = useGet<Receipt>(`/me/receipts/${id}`);
  const r = receipt.data;
  if (!r) return <Page title="Receipt">{receipt.error ? <Problem message={receipt.error.message} /> : <p className="text-muted">Loading</p>}</Page>;
  const facts: [string, string | null | undefined][] = [
    ['Stall', r.order?.stall], ['Order', r.order?.code], ['Status', r.order && orderStates[r.order.status]], ['Counter receipt', r.refill?.code],
    ['Taken at the counter', r.refill?.offline ? `${when(r.refill.takenAt)}, credited when it synced` : null], ['Reason', r.note], ['Time', when(r.at)], ['Transaction', r.id],
  ];
  return (
    <Page title={kinds[r.kind] ?? 'Receipt'} intro="ATMOS wallet receipt. Mock payment: no real money moved.">
      <p className="display text-4xl">{signed(r.amountPaise)}</p>
      <dl className="grid max-w-xl gap-x-6 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
        {facts.filter(([, value]) => value).map(([name, value]) => <div key={name} className="contents"><dt className="text-muted">{name}</dt><dd className="break-words">{value}</dd></div>)}
      </dl>
      {r.order && <Lines items={r.order.items} totalPaise={Math.abs(r.amountPaise)} />}
      {r.reversedBy && <p><Link to={`/wallet/receipts/${r.reversedBy}`} className={link}>{r.kind === 'purchase' ? 'This was refunded' : 'This was reversed'}</Link></p>}
      {r.reversesId && <p><Link to={`/wallet/receipts/${r.reversesId}`} className={link}>Open the original</Link></p>}
      <p className="flex gap-4 print:hidden"><Button onClick={() => window.print()}>Print</Button><Link to="/wallet" className={`self-center text-sm ${link}`}>Back to wallet</Link></p>
    </Page>
  );
}
