import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, Check, control, Field, Form } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { rupees, toPaise, when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';

interface Type { key: string; name: string; pricePaise: number | null; quantity: number | null; sold: number; onSale: boolean; refundCutoffHours: number; refundUntil: string | null; paid: number; refunded: number; revenuePaise: number }
interface Sold { id: string; type: string; status: string; pricePaise: number; reference: string; group: string | null; holder: string; paidAt: string; cancelReason: string | null; used: boolean }

/** DoPE and Super Admin. Nothing can be sold until a price and a quantity are entered here. */
export function TicketSales() {
  const looking = useSearchParams()[0].get('q') ?? '';
  const [search, setSearch] = useState(looking);
  const sales = useGet<{ types: Type[]; tickets: Sold[] }>(`/ticket-sales${search ? `?q=${encodeURIComponent(search)}` : ''}`);
  const change = useChange();
  const refund = (t: Sold) => {
    const reason = window.prompt(`Refund ${rupees(t.pricePaise)} to the buyer of ${t.holder}'s ticket? Say why. They will see it.`);
    if (reason?.trim()) void change.act('POST', `/tickets/${t.id}/refund`, { reason });
  };
  const sold = (
    <Block title="Tickets sold">
      <input type="search" aria-label="Search tickets" placeholder="Name, group or booking reference" value={search} onChange={(e) => setSearch(e.target.value)} className={`${control} mb-4 max-w-md`} />
      <Table query={{ ...sales, data: sales.data?.tickets } as never} rowKey={(t: Sold) => t.id} empty="No tickets found." columns={[
        { head: 'Holder', cell: (t: Sold) => t.holder }, { head: 'Ticket', cell: (t: Sold) => `${t.type}, ${rupees(t.pricePaise)}` }, { head: 'Booking', cell: (t: Sold) => `${t.reference}${t.group ? ` (${t.group})` : ''}` },
        { head: 'Paid', cell: (t: Sold) => when(t.paidAt) }, { head: 'Status', cell: (t: Sold) => (t.status === 'active' ? (t.used ? 'Used to enter' : 'Active') : `${words(t.status)}. ${t.cancelReason ?? ''}`) },
        { head: '', cell: (t: Sold) => t.status === 'active' && <Button disabled={change.busy} onClick={() => refund(t)}>Refund</Button> },
      ]} />
    </Block>
  );
  return (
    <>
      {looking && sold}
      <Problem message={change.error ?? sales.error?.message} />
      {!sales.data && !sales.error && <p className="text-muted">Loading</p>}
      {sales.data?.types.map((t) => (
        <Block key={t.key} title={t.name}>
          <p className="mb-4 text-sm text-muted">
            {t.onSale ? 'On sale' : 'Not on sale'}. {t.paid} paid{t.quantity !== null && `, ${t.sold - t.paid} held, ${t.quantity - t.sold} left`}. {t.refunded} refunded. Income {rupees(t.revenuePaise)} (mock).
            {t.refundUntil && ` Buyers can get a refund until ${when(t.refundUntil)}.`}
          </p>
          <Form submit={`Save ${t.name}`} onSubmit={(v) => change.run('PATCH', `/ticket-types/${t.key}`, {
            ...(v.price && { pricePaise: toPaise(v.price) }), ...(v.quantity && { quantity: Number(v.quantity) }), onSale: v.onSale === 'on', refundCutoffHours: Number(v.refundCutoffHours),
          })}>
            <Field label="Price in rupees" name="price" inputMode="decimal" defaultValue={t.pricePaise === null ? '' : t.pricePaise / 100} hint="Changes only new orders" />
            <Field label="Number of tickets" name="quantity" type="number" min={0} defaultValue={t.quantity ?? ''} hint={t.key === 'gold' ? 'Each Gold ticket also needs a Gold place in every eligible pro-show' : undefined} />
            <Field label="Refunds stop this many hours before the first fest day" name="refundCutoffHours" type="number" min={0} defaultValue={t.refundCutoffHours} />
            <Check label="On sale" name="onSale" defaultChecked={t.onSale} />
          </Form>
        </Block>
      ))}
      {!looking && sold}
    </>
  );
}
