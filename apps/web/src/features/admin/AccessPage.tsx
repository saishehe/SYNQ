import { useState } from 'react';
import { Table } from '../../design/Data.tsx';
import { Button, control, Field, Form } from '../../design/Form.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { type Departments, useChange, useGet, type User } from './shared.ts';

interface Membership { id: string; kind: 'department' | 'club'; targetId: string; target: string; fullName: string; email: string; permissions: string[] }
interface Club { id: string; name: string }

function Checks({ options, chosen, descriptions }: { options: string[]; chosen: string[]; descriptions: Record<string, string> }) {
  return (
    <fieldset className="space-y-1">
      <legend className="mb-1 text-sm text-muted">Permissions. Tick only what this person needs.</legend>
      {options.map((key) => (
        <label key={key} className="flex min-h-8 items-start gap-2 text-sm">
          <input type="checkbox" name="permissions" value={key} defaultChecked={chosen.includes(key)} className="mt-1" />
          {descriptions[key] ?? key}
        </label>
      ))}
    </fieldset>
  );
}

export function AccessPage() {
  const info = useGet<Departments>('/admin/departments');
  const clubs = useGet<Club[]>('/admin/clubs');
  const memberships = useGet<Membership[]>('/admin/memberships');
  const change = useChange();
  const [editing, setEditing] = useState<string | null>(null);
  const [target, setTarget] = useState('');
  const [search, setSearch] = useState('');
  const students = useGet<User[]>(`/admin/users?role=student&q=${encodeURIComponent(search)}`);

  const options = (kind: string, id: string) =>
    (kind === 'club' ? info.data?.clubGrantable : info.data?.departments.find((d) => d.id === id)?.grantable) ?? [];
  const [kind = '', targetId = ''] = target.split(':');
  const current = memberships.data?.find((m) => m.id === editing);
  const descriptions = info.data?.descriptions ?? {};

  return (
    <Page title="Access" intro="Give registered students access to a department or club. Changes take effect on their next action.">
      {change.error && <p role="alert" className="text-bad">{change.error}</p>}
      <Table query={memberships} rowKey={(m) => m.id} empty="Nobody has been given access yet." columns={[
        { head: 'Team', cell: (m) => m.target },
        { head: 'Person', cell: (m) => <>{m.fullName}<span className="block break-all text-muted">{m.email}</span></> },
        { head: 'Permissions', cell: (m) => (m.permissions.length
          ? <details><summary>{m.permissions.length} granted</summary><ul>{m.permissions.map((p) => <li key={p}>{descriptions[p] ?? p}</li>)}</ul></details>
          : <span className="text-warn">None</span>) },
        { head: 'Actions', cell: (m) => (
          <span className="flex flex-wrap gap-2">
            <Button onClick={() => setEditing(m.id)}>Edit</Button>
            <Button disabled={change.busy} onClick={() => {
              if (window.confirm(`Remove ${m.fullName} from ${m.target}?`)) void change.run('DELETE', `/admin/memberships/${m.kind}/${m.id}`).catch(() => {});
            }}>Revoke</Button>
          </span>
        ) },
      ]} />

      {current && (
        <Block title={`Edit ${current.fullName} in ${current.target}`}>
          <Form key={current.id} submit="Save permissions" onSubmit={async (_v, data) => {
            await change.run('PUT', `/admin/memberships/${current.kind}/${current.id}/permissions`, { permissions: data.getAll('permissions') });
            setEditing(null);
          }}>
            <Checks options={options(current.kind, current.targetId)} chosen={current.permissions} descriptions={descriptions} />
          </Form>
        </Block>
      )}

      <Block title="Give access">
        <Form submit="Give access" reset onSubmit={async (v, data) => {
          await change.run('POST', '/admin/memberships', { kind, targetId, userId: v.userId, permissions: data.getAll('permissions') });
          setTarget('');
        }}>
          <label className="block text-sm text-muted">Department or club
            <select value={target} onChange={(e) => setTarget(e.target.value)} className={`${control} mt-1 text-ink`}>
              <option value="">Choose</option>
              <optgroup label="Departments">{info.data?.departments.map((d) => <option key={d.id} value={`department:${d.id}`}>{d.name}</option>)}</optgroup>
              <optgroup label="Clubs">{clubs.data?.map((c) => <option key={c.id} value={`club:${c.id}`}>{c.name}</option>)}</optgroup>
            </select>
          </label>
          <label className="block text-sm text-muted">Find a student
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, email or ID" className={`${control} mt-1 text-ink`} />
          </label>
          <label className="block text-sm text-muted">Student
            <select name="userId" className={`${control} mt-1 text-ink`} defaultValue="">
              <option value="" disabled>Choose</option>
              {students.data?.map((s) => <option key={s.id} value={s.id}>{s.fullName} ({s.email})</option>)}
            </select>
          </label>
          {target && <Checks key={target} options={options(kind, targetId)} chosen={[]} descriptions={descriptions} />}
        </Form>
      </Block>

      <Block title="Add a cultural club">
        <Form submit="Add club" reset onSubmit={(v) => change.run('POST', '/admin/clubs', v)}>
          <Field label="Club name" name="name" />
        </Form>
      </Block>
    </Page>
  );
}
