import { useState } from 'react';
import { bulletinCategories } from '@atmos/contracts';
import { control } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Page } from '../../design/Page.tsx';
import { when, words } from '../../lib/format.ts';
import { useGet } from '../admin/shared.ts';

export interface Bulletin {
  id: string; category: string; title: string; body: string; urgent: boolean; audience: string; at: string;
  withdrawnAt: string | null; department: string | null; gate: string | null; place: string | null;
}

export function BulletinPage() {
  const [category, setCategory] = useState('');
  const list = useGet<Bulletin[]>(`/bulletins${category ? `?category=${category}` : ''}`);
  return (
    <Page title="Bulletin">
      <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className={`${control} max-w-xs`}>
        <option value="">All announcements</option>
        {['emergency', ...bulletinCategories].map((c) => <option key={c} value={c}>{words(c)}</option>)}
      </select>
      <Problem message={list.error?.message} />
      {list.data && !list.data.length && <p className="text-muted">No announcements.</p>}
      <ul className="space-y-5">
        {list.data?.map((b) => (
          <li key={b.id} className={`border-l-2 pl-4 ${b.category === 'emergency' ? 'border-bad' : b.urgent ? 'border-warn' : 'border-line'}`}>
            <p className="text-sm text-muted">
              {b.category === 'emergency' ? 'Emergency' : words(b.category)}{b.urgent && b.category !== 'emergency' && ', urgent'}
              {b.department && `, ${b.department}`}{b.audience === 'department' && ' only'}, {when(b.at)}
            </p>
            <h2 className="font-semibold">{b.title}</h2>
            <p className="whitespace-pre-wrap">{b.body}</p>
            {(b.gate || b.place) && <p className="text-sm text-muted">Affects {[b.gate, b.place].filter(Boolean).join(', ')}</p>}
          </li>
        ))}
      </ul>
    </Page>
  );
}
