import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { span, when } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { Track } from '../work/shared.tsx';

interface Item { id: string; name: string; category: string; total: number; unusable: number; allocated: number; available: number; lowStock: boolean }
interface Allocation { id: string; resource: string; quantity: number; team: string | null; status: string; from: string; to: string; overdue: boolean }

export function Equipment() {
  const items = useGet<Item[]>('/resources');
  const requests = useGet<{ id: string; resource: string; quantity: number; team: string; from: string; to: string; workflowId: string | null }[]>('/resource-requests');
  const allocations = useGet<Allocation[]>('/allocations');
  const incidents = useGet<{ id: string; resource: string; kind: string; quantity: number; notes: string | null; at: string; reportedBy: string }[]>('/resource-incidents');
  const change = useChange();
  const refuse = (id: string) => {
    const note = window.prompt('Reason for rejecting');
    if (note !== null) void change.act('POST', `/resource-requests/${id}/decision`, { decision: 'reject', ...(note && { note }) });
  };
  const options = (items.data ?? []).map((i) => [i.id, i.name] as const);
  return (
    <>
      <Problem message={change.error} />
      <Block title="Waiting for a decision">
        <Table query={requests} rowKey={(r) => r.id} empty="No open requests." columns={[
          { head: 'Item', cell: (r) => `${r.quantity} × ${r.resource}` }, { head: 'Team', cell: (r) => r.team }, { head: 'When', cell: (r) => span(r.from, r.to) },
          { head: '', cell: (r) => (
            <span className="flex gap-2">
              <Button tone="main" onClick={() => void change.act('POST', `/resource-requests/${r.id}/decision`, { decision: 'approve' })}>Allocate</Button>
              <Button onClick={() => refuse(r.id)}>Reject</Button>
              <Track id={r.workflowId} />
            </span>
          ) },
        ]} />
      </Block>
      <Block title="Allocations">
        <Table query={allocations} rowKey={(a) => a.id} empty="Nothing has been allocated." columns={[
          { head: 'Item', cell: (a) => `${a.quantity} × ${a.resource}` }, { head: 'Team', cell: (a) => a.team },
          { head: 'Due back', cell: (a) => <span className={a.overdue ? 'text-bad' : ''}>{when(a.to)}{a.overdue && ' (overdue)'}</span> },
          { head: 'Status', cell: (a) => a.status },
          { head: '', cell: (a) => (
            <span className="flex gap-2">
              {a.status === 'reserved' && <><Button onClick={() => void change.act('POST', `/allocations/${a.id}/issue`)}>Issue</Button>
                <Button onClick={() => void change.act('POST', `/allocations/${a.id}/cancel`)}>Cancel</Button></>}
              {a.status === 'issued' && <Button onClick={() => void change.act('POST', `/allocations/${a.id}/return`)}>Returned</Button>}
            </span>
          ) },
        ]} />
      </Block>
      <Block title="Inventory">
        <Table query={items} rowKey={(i) => i.id} empty="Add your first item below." columns={[
          { head: 'Item', cell: (i) => `${i.name} (${i.category})` }, { head: 'Owned', cell: (i) => i.total }, { head: 'Damaged or missing', cell: (i) => i.unusable },
          { head: 'Out now', cell: (i) => i.allocated },
          { head: 'Available', cell: (i) => <span className={i.lowStock ? 'text-warn' : ''}>{i.available}{i.lowStock && ' (low)'}</span> },
          { head: '', cell: (i) => (
            <Button onClick={() => {
              const total = window.prompt(`How many ${i.name} do you own?`, String(i.total));
              if (total) void change.act('PATCH', `/resources/${i.id}`, { totalQuantity: Number(total) });
            }}>Change count</Button>
          ) },
        ]} />
      </Block>
      <Block title="Add an item">
        <Form submit="Add item" reset onSubmit={(v) => change.run('POST', '/resources', {
          name: v.name ?? '', category: v.category ?? '', totalQuantity: Number(v.totalQuantity), lowStockThreshold: Number(v.lowStockThreshold ?? 0),
        })}>
          <Field label="Name" name="name" />
          <Field label="Category" name="category" />
          <Field label="How many" name="totalQuantity" type="number" min={0} />
          <Field label="Warn when this few are free" name="lowStockThreshold" type="number" min={0} defaultValue={0} />
        </Form>
      </Block>
      <Block title="Report damaged or missing">
        <Form submit="Record" reset onSubmit={(v) => change.run('POST', `/resources/${v.resourceId}/incidents`, { kind: v.kind, quantity: Number(v.quantity), notes: v.notes })}>
          <Select label="Item" name="resourceId" options={options} />
          <Select label="What happened" name="kind" options={[['damaged', 'Damaged'], ['missing', 'Missing']]} />
          <Field label="Quantity" name="quantity" type="number" min={1} />
          <Field label="Notes (optional)" name="notes" />
        </Form>
      </Block>
      <Block title="Damage and loss record">
        <Table query={incidents} rowKey={(i) => i.id} empty="Nothing reported." columns={[
          { head: 'Item', cell: (i) => `${i.quantity} × ${i.resource}` }, { head: 'Kind', cell: (i) => i.kind }, { head: 'Notes', cell: (i) => i.notes },
          { head: 'Reported', cell: (i) => `${i.reportedBy}, ${when(i.at)}` },
        ]} />
      </Block>
    </>
  );
}
