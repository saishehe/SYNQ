import { Table } from '../../design/Data.tsx';
import { Page } from '../../design/Page.tsx';
import { useGet } from './shared.ts';

interface Entry { id: string; action: string; entityType: string; actor: string | null; at: string }

export function AuditPage() {
  const log = useGet<Entry[]>('/admin/audit');
  return (
    <Page title="Audit log" intro="The 50 most recent sensitive actions. Entries cannot be edited or deleted.">
      <Table query={log} rowKey={(e) => e.id} empty="Nothing recorded yet." columns={[
        { head: 'When', cell: (e) => new Date(e.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) },
        { head: 'Who', cell: (e) => e.actor ?? 'Not signed in' },
        { head: 'Action', cell: (e) => e.action },
        { head: 'On', cell: (e) => e.entityType.replaceAll('_', ' ') },
      ]} />
    </Page>
  );
}
