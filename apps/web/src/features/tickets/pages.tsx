import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, Check, Field, Form, Select, TextArea } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { rupees, when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { categoryNames } from '../passes/shared.ts';
import { TimeLeft } from '../pay/shared.tsx';

interface Type { key: 'silver' | 'gold'; name: string; pricePaise: number | null; onSale: boolean; left: number | null; proshows: boolean; refundUntil: string | null }
interface Types { types: Type[]; shows: { id: string; title: string; from: string }[] }
interface Order { id: string; reference: string; groupId: string | null; group: string | null; type: string; count: number; totalPaise: number; expiresAt: string }
interface Ticket {
  id: string; type: string; status: string; pricePaise: number; reference: string; groupId: string | null; group: string | null; member: string | null;
  boughtByMe: boolean; cancelReason: string | null; paidAt: string; refundUntil: string | null; refundable: boolean; used: boolean;
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const refundRule = (until: string | null) => (until && new Date(until) <= new Date() ? 'No refunds: the refund deadline has passed' : until ? `Full refund until ${when(until)}, none after that` : 'Full refund until the refund deadline, which is set with the fest dates');

export function TicketsPage() {
  const types = useGet<Types>('/ticket-types');
  const mine = useGet<{ orders: Order[]; tickets: Ticket[] }>('/me/tickets');
  const groups = useGet<{ id: string; name: string; kind: string; reference: string; leading: boolean; myStatus: string | null }[]>('/me/groups');
  const change = useChange();
  const navigate = useNavigate();
  const live = mine.data?.tickets.some((t) => t.status === 'active' && (!t.groupId || !t.boughtByMe));
  const cancel = (t: Ticket) => {
    const who = t.member ? `${t.member}'s ticket` : 'your ticket';
    if (window.confirm(t.refundable ? `Cancel ${who}? ${rupees(t.pricePaise)} will be refunded.` : `Cancel ${who}? The refund deadline has passed, so nothing will be refunded.`)) {
      void change.act('POST', `/me/tickets/${t.id}/cancel`, { refund: t.refundable });
    }
  };
  return (
    <Page title="Tickets" intro="For guests from outside the campus. Payment here is a demonstration: no real money is taken.">
      <Problem message={change.error ?? types.error?.message ?? mine.error?.message} />
      {mine.data?.orders.map((o) => <Payment key={o.id} order={o} />)}
      <Block title="Ticket types">
        {!types.data && <p className="text-muted">Loading</p>}
        <ul className="border-t border-line">
          {types.data?.types.map((t) => (
            <li key={t.key} className="flex flex-wrap items-start gap-x-8 gap-y-3 border-b border-line py-5">
              <div className="mr-auto max-w-xl">
                <h3 className="text-xl font-semibold">{t.name}</h3>
                <p className="mt-1">{t.proshows ? 'Campus entry, general events and the pro-shows below.' : 'Campus entry and general events. No pro-shows.'}</p>
                {t.proshows && <p className="text-sm text-muted">{types.data.shows.length ? types.data.shows.map((s) => `${s.title}, ${when(s.from)}`).join('. ') : 'No pro-show has been announced yet.'}</p>}
                <p className="mt-1 text-sm text-muted">{refundRule(t.refundUntil)}. Tickets cannot be passed to someone else.</p>
              </div>
              <div>
                <p className="text-xl font-semibold">{t.pricePaise === null ? 'Price not announced' : rupees(t.pricePaise)}</p>
                {!t.onSale ? <p className="text-sm text-muted">Not on sale</p> : t.left === 0 ? <p className="text-sm text-warn">Sold out</p>
                  : !live && mine.data && !mine.data.orders.some((o) => !o.groupId && o.type === t.name) && <Button tone="main" className="mt-2 min-h-11" disabled={change.busy} onClick={() => void change.act('POST', '/ticket-orders', { type: t.key })}>Buy {t.name}</Button>}
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-muted">BITS Hyderabad students do not need a ticket. They claim pro-show passes from the event page.</p>
      </Block>
      <Block title="My tickets">
        <Table query={{ ...mine, data: mine.data?.tickets } as never} rowKey={(t: Ticket) => t.id} empty="No tickets yet." columns={[
          { head: 'Ticket', cell: (t: Ticket) => `${t.type}${t.member ? `, ${t.member}` : ''}` }, { head: 'Booking', cell: (t: Ticket) => `${t.reference}${t.group ? ` (${t.group})` : ''}` },
          { head: 'Paid', cell: (t: Ticket) => `${rupees(t.pricePaise)}, ${when(t.paidAt)}` },
          { head: 'Status', cell: (t: Ticket) => (t.status === 'active' ? (t.used ? 'Used to enter' : <Link to="/passes" className="underline underline-offset-4">See passes</Link>) : `${words(t.status)}. ${t.cancelReason ?? ''}`) },
          { head: '', cell: (t: Ticket) => t.status === 'active' && t.boughtByMe && !t.used && <Button disabled={change.busy} onClick={() => cancel(t)}>Cancel ticket</Button> },
        ]} />
      </Block>
      <Block title="Groups and schools">
        <Table query={groups} rowKey={(g) => g.id} empty="Coming with others? Create a group. Everyone gets their own pass under one booking reference." columns={[
          { head: 'Name', cell: (g) => (g.leading ? <Link to={`/groups/${g.id}`} className="underline underline-offset-4">{g.name}</Link> : g.name) }, { head: 'Booking', cell: (g) => g.reference },
          { head: 'You', cell: (g) => (g.leading ? 'Leader' : g.myStatus === 'approved' ? 'Member' : 'Waiting for the leader') },
        ]} />
        <div className="mt-5">
          <Form submit="Create group" onSubmit={async (v) => navigate(`/groups/${(await change.run<{ id: string }>('POST', '/groups', { kind: v.kind, name: v.name ?? '' })).id}`)}>
            <Field label="Group or school name" name="name" />
            <Select label="Type" name="kind" options={[['group', 'Group'], ['school', 'School']]} />
          </Form>
        </div>
      </Block>
    </Page>
  );
}

/** Places are held while this is open. */
function Payment({ order }: { order: Order }) {
  const change = useChange();
  const [failed, setFailed] = useState(false);
  const pay = (simulateFailure: boolean) => change.run<{ status: string }>('POST', `/ticket-orders/${order.id}/pay`, { amountPaise: order.totalPaise, simulateFailure })
    .then((r) => setFailed(r.status === 'failed')).catch(() => {});
  return (
    <Block title="Finish your booking">
      <p>{plural(order.count, `${order.type} ticket`)}{order.group && ` for ${order.group}`}. Total <strong>{rupees(order.totalPaise)}</strong></p>
      <p className="text-sm text-muted">Your places are held until the time runs out.</p>
      <TimeLeft until={order.expiresAt} onEnd={() => {}} />
      <Problem message={failed ? 'The payment failed and the places were released' : change.error} />
      <div className="mt-3 flex flex-wrap gap-3">
        <Button tone="main" className="min-h-11" disabled={change.busy} onClick={() => void pay(false)}>Pay {rupees(order.totalPaise)} (mock)</Button>
        <Button className="min-h-11" disabled={change.busy} onClick={() => void pay(true)}>Try a failed payment</Button>
      </div>
    </Block>
  );
}

interface Member { id: string; name: string; status: string; hasAccount: boolean; me: boolean | null; ticketId: string | null; ticketStatus: string | null; ticket: string | null }
interface Group { id: string; name: string; kind: string; reference: string; joinCode: string; members: Member[] }

export function GroupPage() {
  const { id = '' } = useParams();
  const group = useGet<Group>(`/groups/${id}`);
  const types = useGet<Types>('/ticket-types');
  const change = useChange();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const g = group.data;
  if (!g) return group.error ? <Page title="Group unavailable">{group.error.message}</Page> : <p className="py-12 text-muted">Loading</p>;
  const link = `${window.location.origin}/join/${g.joinCode}`;
  const ready = g.members.filter((m) => m.status === 'approved' && !m.ticketId);
  const picked = chosen.filter((c) => ready.some((m) => m.id === c));
  const onSale = types.data?.types.filter((t) => t.onSale) ?? [];
  return (
    <Page title={g.name} intro={`Booking reference ${g.reference}. Everyone in the ${g.kind} shares it, and each person has their own pass.`}>
      <Problem message={change.error} />
      <Block title="Members">
        <Table query={{ ...group, data: g.members } as never} rowKey={(m: Member) => m.id} empty="Add people below, or send them the link." columns={[
          { head: 'Name', cell: (m: Member) => `${m.name}${m.me ? ' (you)' : ''}` },
          { head: 'Pass shown on', cell: (m: Member) => (m.me || !m.hasAccount ? 'Your phone' : 'Their phone') },
          { head: 'Ticket', cell: (m: Member) => (m.status === 'pending' ? 'Asked to join' : m.ticket ? `${m.ticket}${m.ticketStatus === 'reserved' ? ', not paid' : ''}` : (
            <Check label="Buy a ticket" name={`pick-${m.id}`} aria-label={`Buy a ticket for ${m.name}`} checked={picked.includes(m.id)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, m.id] : c.filter((x) => x !== m.id)))} />
          )) },
          { head: '', cell: (m: Member) => (
            <span className="flex flex-wrap gap-2">
              {m.status === 'pending' && <Button tone="main" onClick={() => void change.act('POST', `/groups/${id}/members/${m.id}/approve`)}>Approve</Button>}
              {!m.ticketId && <Button onClick={() => { if (window.confirm(`Remove ${m.name}?`)) void change.act('DELETE', `/groups/${id}/members/${m.id}`); }}>{m.status === 'pending' ? 'Refuse' : 'Remove'}</Button>}
            </span>
          ) },
        ]} />
        {ready.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button onClick={() => setChosen(picked.length === ready.length ? [] : ready.map((m) => m.id))}>{picked.length === ready.length ? 'Choose nobody' : `Choose all ${ready.length}`}</Button>
            {onSale.map((t) => (
              <Button key={t.key} tone="main" disabled={!picked.length || change.busy} onClick={() => void change.act('POST', '/ticket-orders', { type: t.key, groupId: id, memberIds: picked }).then((ok) => { if (ok) void navigate('/tickets'); })}>
                Buy {t.name} for {picked.length} ({rupees((t.pricePaise ?? 0) * picked.length)})
              </Button>
            ))}
            {types.data && !onSale.length && <p className="text-sm text-muted">Tickets are not on sale yet.</p>}
          </div>
        )}
      </Block>
      <Block title="Add people without an account">
        <p className="mb-3 max-w-xl text-sm text-muted">Their passes stay on your phone, and you show them one at a time at the gate. Only the name is kept.</p>
        <Form submit="Add to group" reset onSubmit={(v) => change.run('POST', `/groups/${id}/members`, { names: (v.names ?? '').split('\n').map((n) => n.trim()).filter(Boolean) })}>
          <TextArea label="Names, one on each line" name="names" />
        </Form>
      </Block>
      <Block title="Or let them join with their own account">
        <p className="mb-2 max-w-xl text-sm text-muted">Send this link. You approve each person, and only they can open their pass.</p>
        <p className="break-all text-sm">{link}</p>
        <Button className="mt-3" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy link'}</Button>
        {!g.members.some((m) => m.me) && <Button className="ml-3 mt-3" onClick={() => void change.act('POST', `/join/${g.joinCode}`)}>Add myself</Button>}
      </Block>
    </Page>
  );
}

export function JoinPage() {
  const { code = '' } = useParams();
  const group = useGet<{ name: string; kind: string; leading: boolean; myStatus: string | null }>(`/join/${code}`);
  const change = useChange();
  const g = group.data;
  if (!g) return group.error ? <Page title="This link does not work">{group.error.message}. Ask the group leader for a new one.</Page> : <p className="py-12 text-muted">Loading</p>;
  return (
    <Page title={`Join ${g.name}`} intro="The group leader will see your name, approve you and buy your ticket. Your pass opens only in your account.">
      <Problem message={change.error} />
      {g.myStatus
        ? <p>{g.myStatus === 'approved' ? 'You are in this group. ' : 'You have asked to join. The leader has to approve you. '}<Link to="/tickets" className="underline underline-offset-4">Go to tickets</Link></p>
        : <Button tone="main" className="min-h-11" disabled={change.busy} onClick={() => void change.act('POST', `/join/${code}`)}>{g.leading ? 'Add myself' : 'Ask to join'}</Button>}
    </Page>
  );
}

export function InvitePage() {
  const { token = '' } = useParams();
  const invitation = useGet<{ name: string; category: string; event: string | null; days: string[]; needsAccommodation: boolean; accepted: boolean }>(`/invite/${token}`);
  const change = useChange();
  const i = invitation.data;
  if (!i) return invitation.error ? <Page title="This invitation cannot be opened">{invitation.error.message}. If you signed in with another address, sign out and use the one you were invited with.</Page> : <p className="py-12 text-muted">Loading</p>;
  return (
    <Page title={`Welcome, ${i.name}`} intro={`You are invited as: ${categoryNames[i.category]}.`}>
      <Problem message={change.error} />
      <ul className="space-y-1">
        <li>Campus entry: {i.days.join(', ')}</li>
        {i.event && <li>Pro-show: {i.event}</li>}
        <li>{i.needsAccommodation ? 'Accommodation is being arranged. Details will appear under My stay.' : 'Accommodation is not included.'}</li>
      </ul>
      {i.accepted
        ? <p><Link to="/passes" className="underline underline-offset-4">See my passes</Link></p>
        : <Button tone="main" className="min-h-11" disabled={change.busy} onClick={() => void change.act('POST', `/invite/${token}`)}>Accept invitation</Button>}
    </Page>
  );
}
