import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, control, Field, Form } from '../../design/Form.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { useAuth } from '../auth/useAuth.ts';
import { roleNames, useChange, useGet, type User } from './shared.ts';

export function PeoplePage() {
  const { me } = useAuth();
  // A link from the Command Centre can say what to show first.
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [role, setRole] = useState(params.get('role') ?? '');
  const [password, setPassword] = useState<{ who: string; value: string } | null>(null);
  const users = useGet<User[]>(`/admin/users?q=${encodeURIComponent(search)}${role in roleNames ? `&role=${role}` : ''}`);
  const change = useChange();

  return (
    <Page title="People" intro="The 50 newest matches are shown.">
      {password && (
        <p role="status" className="rounded border border-warn p-4">
          One-time password for {password.who}: <code className="select-all font-semibold">{password.value}</code>
          <span className="block text-sm text-muted">Pass it on now. It will not be shown again.</span>
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <input type="search" aria-label="Search by name, email or student ID" placeholder="Search by name, email or student ID"
          className={`${control} max-w-md`} value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Role" className="min-h-11 rounded border border-line bg-panel px-3" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">Every role</option>{Object.entries(roleNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </div>
      {change.error && <p role="alert" className="text-bad">{change.error}</p>}
      <Table query={users} rowKey={(u) => u.id} empty="No accounts match." columns={[
        { head: 'Name', cell: (u) => <>{u.fullName}{u.isDemo && <span className="ml-2 text-xs text-warn">demo</span>}</> },
        { head: 'Email', cell: (u) => <span className="break-all">{u.email}</span> },
        { head: 'Role', cell: (u) => roleNames[u.role] },
        { head: 'Status', cell: (u) => <span className={u.status === 'active' ? '' : 'text-bad'}>{u.status}</span> },
        { head: 'Actions', cell: (u) => u.id !== me?.id && (
          <span className="flex flex-wrap gap-2">
            <Button disabled={change.busy} onClick={() => {
              if (u.status === 'active' && !window.confirm(`Suspend ${u.fullName}? They are signed out at once.`)) return;
              void change.run('PATCH', `/admin/users/${u.id}/status`, { status: u.status === 'active' ? 'suspended' : 'active' }).catch(() => {});
            }}>{u.status === 'active' ? 'Suspend' : 'Reactivate'}</Button>
            <Button disabled={change.busy} onClick={() => {
              if (!window.confirm(`Reset the password for ${u.fullName}? They are signed out at once.`)) return;
              void change.run<{ temporaryPassword: string }>('POST', `/admin/users/${u.id}/reset-password`)
                .then((r) => setPassword({ who: u.email, value: r.temporaryPassword })).catch(() => {});
            }}>Reset password</Button>
          </span>
        ) },
      ]} />
      <Block title="Add a security guard">
        <Form submit="Create guard account" reset onSubmit={async (v) => {
          const made = await change.run<{ temporaryPassword: string }>('POST', '/admin/guards', v);
          setPassword({ who: v.email!, value: made.temporaryPassword });
        }}>
          <Field label="Full name" name="fullName" />
          <Field label="Email" name="email" type="email" />
          <Field label="Phone (optional)" name="phone" type="tel" />
        </Form>
      </Block>
    </Page>
  );
}
