import { Table } from '../../design/Data.tsx';
import { Button, Field, Form, Range, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { span, times } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';

export { SalesPage, StallCodePage, TakePaymentPage, VendorOrdersPage } from './payments.tsx';

export function VendorDayPage() {
  const schedule = useGet<{ id: string; kind: string; note: string | null; from: string; to: string }[]>('/vendor/schedule');
  const change = useChange();
  return (
    <Page title="Schedule and queue">
      <Problem message={change.error} />
      <Block title="Tell attendees how busy you are">
        <Form submit="Report queue" reset onSubmit={(v) => change.run('POST', '/vendor/queue-reports', {
          level: v.level, ...(v.peopleWaiting && { peopleWaiting: Number(v.peopleWaiting) }),
        })}>
          <Select label="Queue" name="level" options={[['low', 'Low'], ['moderate', 'Moderate'], ['high', 'High']]} />
          <Field label="People waiting (optional)" name="peopleWaiting" type="number" min={0} />
        </Form>
      </Block>
      <Block title="Schedule">
        <Table query={schedule} rowKey={(s) => s.id} empty="Add your opening hours below." columns={[
          { head: 'Type', cell: (s) => s.kind }, { head: 'When', cell: (s) => span(s.from, s.to) }, { head: 'Note', cell: (s) => s.note },
          { head: '', cell: (s) => <Button onClick={() => void change.act('DELETE', `/vendor/schedule/${s.id}`)}>Delete</Button> },
        ]} />
      </Block>
      <Block title="Add to the schedule">
        <Form submit="Add" reset onSubmit={(v) => change.run('POST', '/vendor/schedule', { kind: v.kind, note: v.note, ...times(v) })}>
          <Select label="Type" name="kind" options={[['open', 'Open'], ['break', 'Break'], ['menu', 'Menu change'], ['setup', 'Setup'], ['dismantling', 'Dismantling']]} />
          <Field label="Note (optional)" name="note" />
          <Range />
        </Form>
      </Block>
    </Page>
  );
}
