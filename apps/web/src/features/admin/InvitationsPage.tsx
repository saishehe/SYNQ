import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, Check, Field, Form, Select, TextArea } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { when } from '../../lib/format.ts';
import { categoryNames } from '../passes/shared.ts';
import { useChange, useGet } from './shared.ts';

interface Invitation { id: string; name: string; email: string; category: string; event: string | null; days: string[]; needsAccommodation: boolean; note: string | null; expiresAt: string; status: string }

export function InvitationsPage() {
  const list = useGet<Invitation[]>('/invitations');
  const options = useGet<{ days: { id: string; label: string; from: string }[]; shows: { id: string; title: string; from: string }[] }>('/invitations/options');
  const change = useChange();
  const [made, setMade] = useState<{ name: string; link: string } | null>(null);
  return (
    <Page title="Invitations" intro="For performers, artists, VIPs and visitors. The app does not send email: copy the link and send it yourself.">
      <Problem message={change.error ?? list.error?.message} />
      {made && (
        <div role="status" className="border-l-4 border-good pl-5">
          <p>Send this link to {made.name}. It is shown only once.</p>
          <p className="mt-1 break-all">{made.link}</p>
          <Button className="mt-3" onClick={() => void navigator.clipboard.writeText(made.link).catch(() => {})}>Copy link</Button>
        </div>
      )}
      <Block title="Invite someone">
        {options.data && !options.data.days.length ? <p className="text-muted">Add the fest days first, under Gates.</p> : (
          <Form submit="Create invitation" reset onSubmit={async (v, form) => {
            setMade(null);
            const r = await change.run<{ link: string }>('POST', '/invitations', {
              name: v.name ?? '', email: v.email ?? '', category: v.category, dayIds: form.getAll('dayIds'), eventId: v.eventId, needsAccommodation: v.needsAccommodation === 'on', note: v.note,
            });
            setMade({ name: v.name!, link: window.location.origin + r.link });
          }}>
            <Field label="Name" name="name" />
            <Field label="Email" name="email" type="email" hint="They must sign up with this address" />
            <Select label="Invited as" name="category" options={(['performer', 'artist', 'vip', 'visitor'] as const).map((c) => [c, categoryNames[c]!] as const)} />
            <fieldset className="flex flex-wrap gap-4">
              <legend className="mb-1 text-sm text-muted">Campus entry on</legend>
              {options.data?.days.map((d) => <Check key={d.id} label={d.label} name="dayIds" value={d.id} />)}
            </fieldset>
            <Select label="Pro-show" name="eventId" options={[['', 'None'], ...(options.data?.shows ?? []).map((s) => [s.id, `${s.title}, ${when(s.from)}`] as const)]} />
            <Check label="Needs accommodation" name="needsAccommodation" />
            <TextArea label="Note for the accommodation team (optional)" name="note" />
          </Form>
        )}
      </Block>
      <Block title="Sent">
        <Table query={list} rowKey={(i) => i.id} empty="Nobody has been invited yet." columns={[
          { head: 'Guest', cell: (i) => <>{i.name}<span className="block break-all text-muted">{i.email}</span></> }, { head: 'As', cell: (i) => categoryNames[i.category] },
          { head: 'For', cell: (i) => `${i.days.join(', ')}${i.event ? `. ${i.event}` : ''}` }, { head: 'Accommodation', cell: (i) => (i.needsAccommodation ? 'Needed' : 'No') },
          { head: 'Status', cell: (i) => (i.status === 'waiting' ? `Waiting until ${when(i.expiresAt)}` : i.status[0]!.toUpperCase() + i.status.slice(1)) },
          { head: '', cell: (i) => i.status !== 'withdrawn' && <Button disabled={change.busy} onClick={() => { if (window.confirm(`Withdraw the invitation to ${i.name}? Any passes it gave stop working at once.`)) void change.act('POST', `/invitations/${i.id}/revoke`); }}>Withdraw</Button> },
        ]} />
      </Block>
    </Page>
  );
}
