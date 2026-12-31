import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Field, Form } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block } from '../../design/Page.tsx';
import { local, span, times } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';

interface Entry { id: string; kind: string; title: string; from: string; to: string }

/** `path` is the department's or club's schedule. */
export function Schedule({ path }: { path: string }) {
  const entries = useGet<Entry[]>(path);
  const change = useChange();
  const [editing, setEditing] = useState<Entry | null>(null);
  return (
    <>
      <Problem message={change.error} />
      <Block title="Schedule">
        <Table query={entries} rowKey={(e) => e.id} empty="Nothing scheduled." columns={[
          { head: 'Type', cell: (e) => e.kind }, { head: 'Title', cell: (e) => e.title }, { head: 'When', cell: (e) => span(e.from, e.to) },
          { head: '', cell: (e) => (
            <span className="flex gap-2">
              <Button onClick={() => setEditing(e)}>Edit</Button>
              <Button onClick={() => void change.act('DELETE', `${path}/${e.id}`)}>Delete</Button>
            </span>
          ) },
        ]} />
      </Block>
      <Block title={editing ? 'Edit entry' : 'Add an entry'}>
        <Form key={editing?.id ?? 'new'} submit={editing ? 'Save changes' : 'Add'} reset={!editing} onSubmit={async (v) => {
          await change.run(editing ? 'PUT' : 'POST', editing ? `${path}/${editing.id}` : path, { kind: v.kind ?? '', title: v.title ?? '', ...times(v) });
          setEditing(null);
        }}>
          <Field label="Type (rehearsal, setup, duty)" name="kind" defaultValue={editing?.kind} />
          <Field label="Title" name="title" defaultValue={editing?.title} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From" name="from" type="datetime-local" defaultValue={local(editing?.from)} />
            <Field label="To" name="to" type="datetime-local" defaultValue={local(editing?.to)} />
          </div>
        </Form>
      </Block>
    </>
  );
}
