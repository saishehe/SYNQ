import { Table } from '../../design/Data.tsx';
import { control } from '../../design/Form.tsx';
import { Page } from '../../design/Page.tsx';
import { type Departments, useChange, useGet, type User } from './shared.ts';

interface Area { id: string; key: string; name: string; departmentId: string | null; userId: string | null; userName: string | null }

export function AreasPage() {
  const areas = useGet<Area[]>('/admin/areas');
  const info = useGet<Departments>('/admin/departments');
  const students = useGet<User[]>('/admin/users?role=student');
  const change = useChange();
  const assign = (id: string, value: string) => {
    const [kind, ref = null] = value.split(':');
    void change.run('PATCH', `/admin/areas/${id}`, { departmentId: kind === 'd' ? ref : null, userId: kind === 'u' ? ref : null }).catch(() => {});
  };
  return (
    <Page title="Areas" intro="Every area has an owner. Without a delegate it stays with Super Admin. The newest 50 students are listed.">
      {change.error && <p role="alert" className="text-bad">{change.error}</p>}
      <Table query={areas} rowKey={(a) => a.id} empty="No areas." columns={[
        { head: 'Area', cell: (a) => a.name },
        { head: 'Owner', cell: (a) => (['auditorium', 'proshow_approval'].includes(a.key) ? 'Super Admin only' : (
          <select aria-label={`Owner of ${a.name}`} className={`${control} max-w-72`}
            value={a.departmentId ? `d:${a.departmentId}` : a.userId ? `u:${a.userId}` : ''} onChange={(e) => assign(a.id, e.target.value)}>
            <option value="">Super Admin</option>
            <optgroup label="Departments">{info.data?.departments.map((d) => <option key={d.id} value={`d:${d.id}`}>{d.name}</option>)}</optgroup>
            <optgroup label="Students">
              {a.userId && !students.data?.some((s) => s.id === a.userId) && <option value={`u:${a.userId}`}>{a.userName}</option>}
              {students.data?.map((s) => <option key={s.id} value={`u:${s.id}`}>{s.fullName}</option>)}
            </optgroup>
          </select>
        )) },
      ]} />
    </Page>
  );
}
