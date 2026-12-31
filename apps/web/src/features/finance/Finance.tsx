import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { StatusDot } from '../../design/StatusDot.tsx';
import { rupees, when } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { kinds } from '../pay/shared.tsx';

interface Report {
  at: string; checks: { name: string; problems: number }[];
  money: { cashPaise: number; swdPaise: number; walletsPaise: number; stallsPaise: number; ticketsPaise: number; uncreditedPaise: number };
  stalls: { id: string; name: string; orders: number; salesPaise: number; refundsPaise: number; owedPaise: number }[];
  shifts: { id: string; operator: string; openedAt: string; closedAt: string | null; floatPaise: number; takenPaise: number; expectedPaise: number; countedPaise: number | null; differencePaise: number | null }[];
  failed: { id: string; account: string; amountPaise: number; receiptCode: string; reason: string; capturedAt: string; operator: string }[];
}
const pick = <T, R>(query: UseQueryResult<T>, of: (data: T) => R[]) => ({ ...query, data: query.data && of(query.data) }) as unknown as UseQueryResult<R[]>;
const ask = (question: string, then: (reason: string) => void) => { const reason = window.prompt(question); if (reason?.trim()) then(reason); };
const difference = (paise: number) => (paise === 0 ? 'Matches' : <span className="text-bad">{rupees(Math.abs(paise))} {paise < 0 ? 'short' : 'over'}</span>);

export function Finance({ read, approve }: { read: boolean; approve: boolean }) {
  // Someone who followed a link to one payment sees it first.
  const looking = useSearchParams()[0].get('q') ?? '';
  const list = read && <Transactions approve={approve} looking={looking} />;
  return <>{looking && list}{approve && <Refunds />}{read && <Reconciliation approve={approve} />}{!looking && list}</>;
}

function Refunds() {
  const refunds = useGet<{ id: string; status: string; reason: string; at: string; note: string | null; decidedBy: string | null; code: string; totalPaise: number; stall: string; attendee: string; items: string }[]>('/refunds');
  const change = useChange();
  const decide = (id: string, body: object) => void change.act('POST', `/refunds/${id}/decision`, body);
  return (
    <Block title="Refund requests">
      <Problem message={change.error} />
      <Table query={refunds} rowKey={(r) => r.id} empty="No stall has asked for a refund." columns={[
        { head: 'Order', cell: (r) => <>{r.code}, {r.stall}<span className="block text-muted">{r.items}</span></> }, { head: 'Customer', cell: (r) => r.attendee },
        { head: 'Amount', cell: (r) => rupees(r.totalPaise) }, { head: 'Reason', cell: (r) => <>{r.reason}<span className="block text-muted">{when(r.at)}</span></> },
        { head: 'Decision', cell: (r) => (r.status === 'requested' ? (
          <span className="flex flex-wrap gap-2">
            <Button disabled={change.busy} onClick={() => { if (window.confirm(`Return ${rupees(r.totalPaise)} to ${r.attendee}?`)) decide(r.id, { decision: 'approve' }); }}>Refund</Button>
            <Button disabled={change.busy} onClick={() => ask('Why is this refused? The stall will see it.', (note) => decide(r.id, { decision: 'reject', note }))}>Refuse</Button>
          </span>
        ) : `${r.status === 'approved' ? 'Refunded' : 'Refused'} by ${r.decidedBy}${r.note ? `: ${r.note}` : ''}`) },
      ]} />
    </Block>
  );
}

function Reconciliation({ approve }: { approve: boolean }) {
  const report = useGet<Report>('/finance/reconciliation');
  const change = useChange();
  const { me } = useAuth();
  const r = report.data;
  if (!r) return report.error ? <Problem message={report.error.message} /> : <p className="text-muted">Loading</p>;
  return (
    <>
      <Block title="Ledger checks">
        <ul className="space-y-2">
          {r.checks.map((c) => <li key={c.name} className="flex items-baseline gap-2"><StatusDot tone={c.problems ? 'bad' : 'good'} /><span>{c.name}: {c.problems ? <strong className="text-bad">{c.problems} wrong</strong> : 'correct'}</span></li>)}
        </ul>
        <p className="mt-3 text-sm text-muted">Added up from the ledger at {when(r.at)}. The server also checks every five minutes and alerts DOSM if anything is wrong.</p>
      </Block>
      <Block title="Money">
        <dl className="flex flex-wrap gap-x-12 gap-y-5">
          {[['Cash taken', r.money.cashPaise], ['SWD to collect (mock)', r.money.swdPaise], ['In wallets', r.money.walletsPaise], ['Owed to stalls', r.money.stallsPaise], ['Ticket income (mock)', r.money.ticketsPaise], ['Cash not credited to anyone', r.money.uncreditedPaise]].map(([name, paise]) => (
            <div key={name}><dt className="text-sm text-muted">{name}</dt><dd className="text-2xl font-semibold">{rupees(paise!)}</dd></div>
          ))}
        </dl>
      </Block>
      <Block title="Refills that could not be credited">
        <Problem message={change.error} />
        <Table query={pick(report, (d) => d.failed)} rowKey={(f) => f.id} empty="None. All cash taken has been credited or returned." columns={[
          { head: 'Receipt', cell: (f) => f.receiptCode }, { head: 'Account given', cell: (f) => f.account }, { head: 'Amount', cell: (f) => rupees(f.amountPaise) },
          { head: 'Problem', cell: (f) => f.reason }, { head: 'Taken', cell: (f) => `${f.operator}, ${when(f.capturedAt)}` },
          { head: '', cell: (f) => approve && <Button onClick={() => ask(`Was ${rupees(f.amountPaise)} handed back? Say how.`, (reason) => void change.act('POST', `/refills/${f.id}/return`, { reason }))}>Cash was returned</Button> },
        ]} />
        <p className="mt-2 text-sm text-muted">Correct a wrong account on the refill counter. Returning cash must be recorded by someone other than the person who took it.</p>
      </Block>
      <Block title="Cash shifts">
        <Table query={pick(report, (d) => d.shifts)} rowKey={(s) => s.id} empty="No shifts yet." columns={[
          { head: 'Operator', cell: (s) => (s.operator === me?.fullName ? `${s.operator} (you)` : s.operator) }, { head: 'Opened', cell: (s) => when(s.openedAt) }, { head: 'Float', cell: (s) => rupees(s.floatPaise) },
          { head: 'Taken', cell: (s) => rupees(s.takenPaise) }, { head: 'Expected', cell: (s) => rupees(s.expectedPaise) },
          { head: 'Counted', cell: (s) => (s.countedPaise === null ? 'Still open' : rupees(s.countedPaise)) }, { head: 'Difference', cell: (s) => (s.differencePaise === null ? '' : difference(s.differencePaise)) },
        ]} />
      </Block>
      <Block title="Stalls">
        <Table query={pick(report, (d) => d.stalls)} rowKey={(s) => s.id} empty="No stalls yet." columns={[
          { head: 'Stall', cell: (s) => s.name }, { head: 'Orders', cell: (s) => s.orders }, { head: 'Sales', cell: (s) => rupees(s.salesPaise) },
          { head: 'Refunds', cell: (s) => rupees(s.refundsPaise) }, { head: 'Owed', cell: (s) => rupees(s.owedPaise) },
        ]} />
      </Block>
    </>
  );
}

function Transactions({ approve, looking }: { approve: boolean; looking: string }) {
  const [filter, setFilter] = useState(looking && `?${new URLSearchParams({ q: looking })}`);
  const { me } = useAuth();
  const change = useChange();
  const list = useGet<{ id: string; kind: string; at: string; note: string | null; actor: string; holder: string | null; amountPaise: number; code: string | null; stall: string | null; refillId: string | null; operatorId: string | null; reversed: boolean }[]>(`/finance/transactions${filter}`);
  return (
    <Block title="Transactions">
      <div className="mb-5">
        <Form submit="Search" onSubmit={async (v) => { const q = new URLSearchParams(v).toString(); setFilter(q && `?${q}`); }}>
          <Field label="Order code, counter receipt, name or stall" name="q" type="search" defaultValue={looking} />
          <Select label="Type" name="kind" options={[['', 'All'], ...Object.entries(kinds)]} />
        </Form>
      </div>
      <Problem message={change.error} />
      <Table query={list} rowKey={(t) => t.id} empty="Nothing matches." columns={[
        { head: 'Type', cell: (t) => <>{kinds[t.kind] ?? t.kind}{t.reversed && <span className="block text-warn">Reversed</span>}</> }, { head: 'Amount', cell: (t) => rupees(t.amountPaise) },
        { head: 'Wallet of', cell: (t) => t.holder }, { head: 'Code', cell: (t) => [t.code, t.stall].filter(Boolean).join(', ') }, { head: 'By', cell: (t) => <>{t.actor}{t.note && <span className="block text-muted">{t.note}</span>}</> },
        { head: 'When', cell: (t) => when(t.at) },
        { head: '', cell: (t) => approve && t.kind.startsWith('refill') && !t.reversed && t.operatorId !== me?.id && (
          <Button onClick={() => ask(`Take ${rupees(t.amountPaise)} back from ${t.holder}? Say why.`, (reason) => void change.act('POST', `/refills/${t.refillId}/reverse`, { reason }))}>Reverse</Button>
        ) },
      ]} />
      <p className="mt-2 text-sm text-muted">Shows the latest 100. Entries are never edited or deleted: a mistake is corrected by a new entry, made by someone other than the person who took the money.</p>
    </Block>
  );
}
