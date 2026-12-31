import { bulletinCategories } from '@atmos/contracts';
import { Table } from '../../design/Data.tsx';
import { Button, Check, Field, Form, Select, TextArea } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import type { Bulletin } from '../attendee/Bulletin.tsx';

export function Announce({ departmentId, emergency }: { departmentId?: string | undefined; emergency: boolean }) {
  const history = useGet<Bulletin[]>('/bulletins/history');
  const change = useChange();
  return (
    <>
      <Problem message={change.error} />
      {emergency && <Emergency />}
      <Block title="Publish an announcement">
        <Form submit="Publish" reset onSubmit={(v) => change.run('POST', '/bulletins', {
          category: v.category, title: v.title ?? '', body: v.body ?? '', urgent: v.urgent === 'on', audience: v.audience ?? 'public', departmentId,
        })}>
          <Select label="Category" name="category" options={bulletinCategories.filter((c) => departmentId || c !== 'department').map((c) => [c, words(c)] as const)} />
          <Field label="Headline" name="title" />
          <TextArea label="Message" name="body" />
          {departmentId && <Select label="Who sees it" name="audience" options={[['public', 'Everyone'], ['department', 'Our department only']]} />}
          <Check label="Mark as urgent" name="urgent" />
        </Form>
      </Block>
      <Block title="History">
        <Table query={history} rowKey={(b) => b.id} empty="Nothing published yet." columns={[
          { head: 'Headline', cell: (b) => b.title }, { head: 'Category', cell: (b) => words(b.category) }, { head: 'Published', cell: (b) => when(b.at) },
          { head: '', cell: (b) => (b.withdrawnAt ? 'Withdrawn' : <Button onClick={() => void change.act('POST', `/bulletins/${b.id}/withdraw`)}>Withdraw</Button>) },
        ]} />
      </Block>
    </>
  );
}

function Emergency() {
  const targets = useGet<{ gates: { id: string; name: string }[]; places: { id: string; name: string }[] }>('/emergency/targets');
  const change = useChange();
  return (
    <Block title="Emergency broadcast">
      <p className="mb-3 text-sm text-warn">This notifies every account at once. A gate closure also closes the gate.</p>
      <Form submit="Send emergency alert" reset onSubmit={async (v) => {
        if (!window.confirm(`Send "${v.title ?? ''}" to everyone now?`)) return;
        await change.run('POST', '/emergency', { kind: v.kind, title: v.title ?? '', body: v.body ?? '', gateId: v.gateId, spaceId: v.spaceId });
      }}>
        <Select label="Type" name="kind" options={[['general', 'General'], ['gate_closure', 'Gate closure'], ['venue_change', 'Venue change'], ['crowd_diversion', 'Crowd diversion'], ['medical', 'Medical']]} />
        <Field label="Headline" name="title" />
        <TextArea label="What people should do" name="body" />
        <Select label="Gate (needed for a closure)" name="gateId" options={[['', 'None'], ...(targets.data?.gates ?? []).map((g) => [g.id, g.name] as const)]} />
        <Select label="Place" name="spaceId" options={[['', 'None'], ...(targets.data?.places ?? []).map((p) => [p.id, p.name] as const)]} />
      </Form>
    </Block>
  );
}
