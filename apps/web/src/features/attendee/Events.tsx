import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Table } from '../../design/Data.tsx';
import { Button, control } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { file } from '../../lib/api.ts';
import { span, when } from '../../lib/format.ts';
import { useChange, useGet } from '../admin/shared.ts';

interface EventRow { id: string; kind: string; title: string; from: string; to: string; venue: string | null; club: string | null; saved: boolean; favourite: boolean }
interface Detail extends EventRow {
  description: string | null; posterId: string | null; eligible: boolean; entry: string; claimed: boolean; claimsLeft: number | null; clubId: string | null; followsClub: boolean;
  performers: { name: string }[]; gates: { name: string; status: string; from: string; to: string }[];
}
const kinds: Record<string, string> = { general: 'General', cultural: 'Cultural', proshow: 'Pro-show' };

export function EventsPage() {
  const events = useGet<EventRow[]>('/events');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const wanted = search.toLowerCase();
  const shown = events.data?.filter((e) => (!kind || e.kind === kind || (kind === 'saved' && (e.saved || e.favourite)))
    && `${e.title} ${e.club ?? ''} ${e.venue ?? ''}`.toLowerCase().includes(wanted));
  return (
    <Page title="Events">
      <div className="flex flex-wrap gap-3">
        <input type="search" aria-label="Search events" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} className={`${control} max-w-xs`} />
        <select aria-label="Show" value={kind} onChange={(e) => setKind(e.target.value)} className={`${control} max-w-48`}>
          <option value="">All events</option><option value="cultural">Cultural</option><option value="proshow">Pro-shows</option><option value="saved">Saved and favourites</option>
        </select>
      </div>
      <Table query={{ ...events, data: shown } as typeof events} rowKey={(e) => e.id} empty="No matching published events." columns={[
        { head: 'Event', cell: (e) => <Link to={`/events/${e.id}`} className="underline underline-offset-4">{e.title}</Link> },
        { head: 'Type', cell: (e) => kinds[e.kind] }, { head: 'By', cell: (e) => e.club ?? '' }, { head: 'When', cell: (e) => span(e.from, e.to) },
        { head: 'Venue', cell: (e) => e.venue ?? 'To be announced' },
        { head: '', cell: (e) => [e.saved && 'In my schedule', e.favourite && 'Favourite'].filter(Boolean).join(', ') },
      ]} />
    </Page>
  );
}

function Poster({ id, title }: { id: string; title: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    void file(`/attachments/${id}`).then((r) => r.blob()).then((b) => { url = URL.createObjectURL(b); setSrc(url); }).catch(() => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return src ? <img src={src} alt={`Poster for ${title}`} className="max-h-96 rounded border border-line" /> : null;
}

export function EventPage() {
  const { id = '' } = useParams();
  const query = useGet<Detail>(`/events/${id}`);
  const change = useChange();
  const e = query.data;
  if (query.error) return <Page title="Event unavailable">{query.error.message}</Page>;
  if (!e) return <p className="py-12 text-muted">Loading</p>;
  const canSave = e.kind !== 'proshow' || e.eligible;
  return (
    <Page title={e.title} intro={`${kinds[e.kind] ?? ''}${e.club ? ` by ${e.club}` : ''}. ${span(e.from, e.to)}. ${e.venue ?? 'Venue to be announced'}.`}>
      <Problem message={change.error} />
      <div className="flex flex-wrap gap-3">
        {e.saved
          ? <Button onClick={() => void change.act('DELETE', `/me/schedule/${id}`)}>Remove from my schedule</Button>
          : canSave && <Button tone="main" onClick={() => void change.act('PUT', `/me/schedule/${id}`, {})}>Add to my schedule</Button>}
        <Button onClick={() => void change.act(e.favourite ? 'DELETE' : 'PUT', `/me/favourites/event/${id}`)}>{e.favourite ? 'Remove favourite' : 'Favourite'}</Button>
        {e.clubId && <Button onClick={() => void change.act(e.followsClub ? 'DELETE' : 'PUT', `/me/favourites/club/${e.clubId}`)}>{e.followsClub ? `Stop following ${e.club}` : `Follow ${e.club}`}</Button>}
        <Link to={`/map?event=${id}`} className="inline-flex min-h-9 items-center rounded border border-line px-4 text-sm hover:border-muted">Show on map</Link>
        {e.claimsLeft !== null && !e.claimed && e.claimsLeft > 0 && <Button tone="main" onClick={() => void change.act('POST', `/events/${id}/claim`)}>Claim student pass ({e.claimsLeft} left)</Button>}
        {e.claimed && <Link to="/passes" className="inline-flex min-h-9 items-center rounded border border-line px-4 text-sm hover:border-muted">Show my pass</Link>}
        {e.claimed && <Button onClick={() => void change.act('DELETE', `/events/${id}/claim`)}>Give up my pass</Button>}
      </div>
      <Block title="Can you get in?">
        <p className={e.eligible ? '' : 'text-warn'}>{e.entry}.</p>
        {e.gates.length
          ? <ul className="mt-2 text-sm">{e.gates.map((g) => <li key={`${g.name}${g.from}`}>{g.name}: {when(g.from)} to {when(g.to)}{g.status === 'closed' && <span className="text-bad"> (currently closed)</span>}</li>)}</ul>
          : e.eligible && <p className="mt-2 text-sm text-muted">The entry gate has not been announced.</p>}
      </Block>
      {e.description && <p className="max-w-2xl whitespace-pre-wrap">{e.description}</p>}
      {e.performers.length > 0 && <Block title="Performing">{e.performers.map((p) => p.name).join(', ')}</Block>}
      {e.posterId && <Poster id={e.posterId} title={e.title} />}
    </Page>
  );
}
