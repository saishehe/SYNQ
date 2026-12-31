import { priorities, ticketCategories } from '@atmos/contracts';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, Check, Field, Form, Select, TextArea } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { file, uploadImage } from '../../lib/api.ts';
import { when, words } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { AssignForm, Track } from '../work/shared.tsx';

interface Ticket { id: string; number: number; category: string; subject: string; priority: string; status: string; area: string; club: string | null; createdAt: string }
interface Full extends Ticket {
  description: string; resolution: string | null; attachmentId: string | null; event: string | null; handler: boolean; mine: boolean;
  assignee: string | null; workflowId?: string | null; taskId?: string | null;
  comments: { id: string; body: string; internal: boolean; author: string; at: string }[];
  history: { id: string; change: string; actor: string; at: string }[];
}

const columns = [
  { head: 'Ticket', cell: (t: Ticket) => <Link to={`/help/${t.id}`} className="underline underline-offset-4">#{t.number} {t.subject}</Link> },
  { head: 'Category', cell: (t: Ticket) => words(t.category) }, { head: 'Priority', cell: (t: Ticket) => t.priority },
  { head: 'Status', cell: (t: Ticket) => words(t.status) }, { head: 'Handled by', cell: (t: Ticket) => t.club ?? t.area },
  { head: 'Raised', cell: (t: Ticket) => when(t.createdAt) },
];

export function HelpPage() {
  const tickets = useGet<Ticket[]>('/helpdesk/tickets');
  const events = useGet<{ id: string; title: string }[]>('/events');
  const change = useChange();
  const navigate = useNavigate();
  const [image, setImage] = useState<File | null>(null);
  return (
    <Page title="Help and lost property">
      <Block title="My tickets"><Table query={tickets} rowKey={(t) => t.id} empty="You have not raised any tickets." columns={columns} /></Block>
      <Block title="New ticket">
        <Form submit="Send ticket" onSubmit={async (v) => {
          const attachmentId = image ? await uploadImage(image) : undefined;
          const made = await change.run<{ id: string }>('POST', '/helpdesk/tickets', {
            category: v.category, priority: v.priority, subject: v.subject ?? '', description: v.description ?? '', eventId: v.eventId, attachmentId,
          });
          await navigate(`/help/${made.id}`);
        }}>
          <Select label="About" name="category" options={ticketCategories.map((c) => [c, words(c)] as const)} />
          <Select label="Event (for event issues)" name="eventId" options={[['', 'None'], ...(events.data ?? []).map((e) => [e.id, e.title] as const)]} />
          <Select label="Priority" name="priority" defaultValue="normal" options={priorities.map((p) => [p, p] as const)} />
          <Field label="Subject" name="subject" />
          <TextArea label="What happened" name="description" />
          <Field label="Photo (optional)" name="photo" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setImage(e.target.files?.[0] ?? null)} />
        </Form>
      </Block>
    </Page>
  );
}

export function QueuePage() {
  const tickets = useGet<Ticket[]>('/helpdesk/queue');
  return (
    <Page title="Help queue" intro="Tickets routed to areas you handle, most urgent first.">
      <Table query={tickets} rowKey={(t) => t.id} empty="No tickets for you." columns={columns} />
    </Page>
  );
}

export function TicketPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const query = useGet<Full>(`/helpdesk/tickets/${id}`);
  const change = useChange();
  const t = query.data;
  if (query.error) return <Page title="Ticket unavailable">{query.error.message}</Page>;
  if (!t || !me) return <p className="py-12 text-muted">Loading</p>;
  const openPhoto = () => void file(`/attachments/${t.attachmentId}`).then((r) => r.blob()).then((b) => window.open(URL.createObjectURL(b), '_blank'));
  return (
    <Page title={`#${t.number} ${t.subject}`} intro={`${words(t.category)}, ${t.priority} priority, ${words(t.status)}. Handled by ${t.club ?? t.area}.${t.event ? ` About ${t.event}.` : ''}`}>
      <Problem message={change.error} />
      <p className="max-w-2xl whitespace-pre-wrap">{t.description}</p>
      {t.attachmentId && <Button onClick={openPhoto}>Open photo</Button>}
      {t.resolution && <Block title="Resolution">{t.resolution}</Block>}
      {t.mine && !t.handler && t.status !== 'closed' && <Button onClick={() => void change.act('PATCH', `/helpdesk/tickets/${id}`, { status: 'closed' })}>Close my ticket</Button>}
      {t.handler && (
        <Block title="Person responsible">
          <p className="mb-3">{t.assignee ?? 'Nobody yet'}. <Track id={t.workflowId} /></p>
          {t.taskId && <AssignForm key={t.taskId} taskId={t.taskId} />}
        </Block>
      )}
      {t.handler && (
        <Block title="Handle">
          <Form submit="Update ticket" onSubmit={(v) => change.run('PATCH', `/helpdesk/tickets/${id}`, { status: v.status, priority: v.priority, resolution: v.resolution })}>
            <Select label="Status" name="status" defaultValue={t.status} options={['open', 'in_progress', 'waiting', 'resolved', 'closed'].map((s) => [s, words(s)] as const)} />
            <Select label="Priority" name="priority" defaultValue={t.priority} options={priorities.map((p) => [p, p] as const)} />
            <TextArea label="Resolution (needed to resolve)" name="resolution" />
          </Form>
        </Block>
      )}
      <Block title="Comments">
        <ul className="mb-4 space-y-2 text-sm">
          {t.comments.map((c) => <li key={c.id}><span className="text-muted">{c.author}, {when(c.at)}{c.internal && ', staff only'}:</span> {c.body}</li>)}
        </ul>
        <Form submit="Add comment" reset onSubmit={(v) => change.run('POST', `/helpdesk/tickets/${id}/comments`, { body: v.body ?? '', internal: v.internal === 'on' })}>
          <TextArea label="Comment" name="body" />
          {t.handler && <Check label="Staff only" name="internal" />}
        </Form>
      </Block>
      <Block title="History">
        <ul className="space-y-1 text-sm text-muted">{t.history.map((h) => <li key={h.id}>{when(h.at)}: {h.change} ({h.actor})</li>)}</ul>
      </Block>
    </Page>
  );
}
