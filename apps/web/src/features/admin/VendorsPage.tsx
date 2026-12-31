import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { control, Field, Form } from '../../design/Form.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { PlaceMenu } from '../campus/PlaceSelect.tsx';
import { useChange, useGet } from './shared.ts';

interface Vendor { id: string; name: string; stallCode: string; status: string; isDemo: boolean; place: string | null }

export function VendorsPage() {
  const vendors = useGet<Vendor[]>('/admin/vendors');
  const change = useChange();
  const [password, setPassword] = useState<{ who: string; value: string } | null>(null);
  return (
    <Page title="Vendors">
      {password && (
        <p role="status" className="rounded border border-warn p-4">
          One-time password for {password.who}: <code className="select-all font-semibold">{password.value}</code>
          <span className="block text-sm text-muted">Pass it on now. It will not be shown again.</span>
        </p>
      )}
      {change.error && <p role="alert" className="text-bad">{change.error}</p>}
      <Table query={vendors} rowKey={(v) => v.id} empty="No vendors yet." columns={[
        { head: 'Stall', cell: (v) => <>{v.name}{v.isDemo && <span className="ml-2 text-xs text-warn">demo</span>}</> },
        { head: 'Code', cell: (v) => v.stallCode },
        { head: 'On the map', cell: (v) => <PlaceMenu of={v.name} value={v.place} empty="LTC Lobby (all stalls)" onChange={(place) => void change.run('PATCH', `/admin/vendors/${v.id}`, { place }).catch(() => {})} /> },
        { head: 'Status', cell: (v) => (
          <select aria-label={`Status of ${v.name}`} value={v.status} className={`${control} max-w-40`}
            onChange={(e) => void change.run('PATCH', `/admin/vendors/${v.id}`, { status: e.target.value }).catch(() => {})}>
            {['active', 'paused', 'closed'].map((s) => <option key={s}>{s}</option>)}
          </select>
        ) },
      ]} />
      <Block title="Onboard a vendor">
        <Form submit="Create vendor" reset onSubmit={async (v) => {
          const made = await change.run<{ temporaryPassword: string }>('POST', '/admin/vendors', v);
          setPassword({ who: v.email!, value: made.temporaryPassword });
        }}>
          <Field label="Stall name" name="stallName" />
          <Field label="Stall code" name="stallCode" hint="Short and unique, for example CHAI-01" />
          <Field label="Owner's name" name="fullName" />
          <Field label="Owner's email" name="email" type="email" />
          <Field label="Phone (optional)" name="phone" type="tel" />
        </Form>
      </Block>
    </Page>
  );
}
