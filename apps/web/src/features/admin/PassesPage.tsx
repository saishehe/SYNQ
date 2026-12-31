import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Check, Field, Form } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { when } from '../../lib/format.ts';
import { categoryNames } from '../passes/shared.ts';
import { useChange, useGet } from './shared.ts';

interface Pass { id: string; holder: string; category: string; day: string; event: string | null; status: string; revokedReason: string | null; reference: string | null; entries: number; maxEntries: number; scannerGroupIds: string[] }

export function AdminPassesPage() {
  const [query, setQuery] = useState('');
  const keys = useGet<{ version: number; status: string; at: string; passes: number }[]>('/signing-keys');
  const change = useChange();
  return (
    <Page title="Passes" intro="Withdraw a pass, or limit it to certain gates. How many times a pass admits is set by DOSH.">
      <Problem message={change.error} />
      <Block title="Find passes">
        <Form submit="Search" onSubmit={async (v) => setQuery(v.q ?? '')}><Field label="Name, email, student ID or booking reference" name="q" defaultValue={query} /></Form>
      </Block>
      {query && <Results query={query} />}
      <Block title="Signing keys">
        <Table query={keys} rowKey={(k) => k.version} empty="No key yet. Passes cannot be opened until the server has PASS_SIGNING_KEY." columns={[
          { head: 'Version', cell: (k) => k.version }, { head: 'Since', cell: (k) => when(k.at) }, { head: 'Passes signed', cell: (k) => k.passes },
          { head: 'Status', cell: (k) => ({ active: 'In use', retired: 'Replaced, still accepted', revoked: 'Withdrawn, refused at gates' })[k.status] },
          { head: '', cell: (k) => k.status === 'retired' && <Button onClick={() => { if (window.confirm(`Stop trusting key ${k.version}? Everyone whose pass it signed must reopen their pass with a connection.`)) void change.act('POST', `/signing-keys/${k.version}/revoke`); }}>Stop trusting</Button> },
        ]} />
      </Block>
    </Page>
  );
}

function Results({ query }: { query: string }) {
  const passes = useGet<Pass[]>(`/passes?q=${encodeURIComponent(query)}`);
  const gates = useGet<{ id: string; name: string; groups: { id: string; name: string }[] }[]>('/gates');
  const change = useChange();
  const [limiting, setLimiting] = useState<string | null>(null);
  const groups = (gates.data ?? []).flatMap((g) => g.groups.map((s) => ({ id: s.id, label: `${g.name}, ${s.name}` })));
  const chosen = passes.data?.find((p) => p.id === limiting);
  return (
    <Block title="Results">
      <Problem message={change.error} />
      <Table query={passes} rowKey={(p) => p.id} empty="Nobody with a pass matches." columns={[
        { head: 'Holder', cell: (p) => p.holder }, { head: 'Pass', cell: (p) => `${categoryNames[p.category]}, ${p.event ?? 'campus'}, ${p.day}` }, { head: 'Booking', cell: (p) => p.reference ?? '' },
        { head: 'Entries', cell: (p) => `${p.entries} of ${p.maxEntries}` }, { head: 'Gates', cell: (p) => (p.scannerGroupIds.length ? groups.filter((g) => p.scannerGroupIds.includes(g.id)).map((g) => g.label).join('; ') : 'Any that admits it') },
        { head: 'Status', cell: (p) => (p.status === 'active' ? 'Valid' : `Withdrawn: ${p.revokedReason}`) },
        { head: '', cell: (p) => (p.status === 'active' ? (
          <span className="flex flex-wrap gap-2">
            <Button onClick={() => { const reason = window.prompt(`Why is ${p.holder}'s pass withdrawn? They will see this.`); if (reason?.trim()) void change.act('POST', `/passes/${p.id}/revoke`, { reason }); }}>Withdraw</Button>
            <Button onClick={() => setLimiting(p.id)}>Limit gates</Button>
          </span>
        ) : <Button onClick={() => void change.act('POST', `/passes/${p.id}/reinstate`)}>Make valid again</Button>) },
      ]} />
      {chosen && (
        <div className="mt-5" key={chosen.id}>
          <Form submit="Save gates" onSubmit={async (_v, form) => { await change.run('PUT', `/passes/${chosen.id}/scanner-groups`, { scannerGroupIds: form.getAll('groups') }); setLimiting(null); }}>
            <fieldset className="space-y-1">
              <legend className="mb-1 text-sm text-muted">Only these gates may admit {chosen.holder} ({chosen.event ?? 'campus'}, {chosen.day}). Choose none to allow any gate that admits this pass.</legend>
              {groups.map((g) => <Check key={g.id} label={g.label} name="groups" value={g.id} defaultChecked={chosen.scannerGroupIds.includes(g.id)} />)}
            </fieldset>
          </Form>
        </div>
      )}
    </Block>
  );
}
