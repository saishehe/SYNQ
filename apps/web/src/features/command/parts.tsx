import type { Period, Point, Snapshot } from '@atmos/contracts';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Bars } from '../../design/Bars.tsx';
import { Table } from '../../design/Data.tsx';

export const viewNames = {
  overview: 'Overview', registration: 'Registration', controlz: 'Controlz', dosh: 'DOSH', dosm: 'DOSM', dora: 'DoRA', dope: 'DoPE',
  vendors: 'Vendors', accommodation: 'Accommodation', helpdesk: 'Helpdesk',
} as const;
export type View = keyof typeof viewNames;
/** How each period reads after a number */
export const during: Record<Period, string> = { today: 'today', '24h': 'in the last 24 hours', '7d': 'in the last 7 days', all: 'since the start' };

/** Filters live in the address, so a view can be bookmarked and the Back button works. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? '';
  const change = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  };
  return {
    view: (view in viewNames ? view : 'overview') as View,
    period: (['24h', '7d', 'all'].find((p) => p === params.get('period')) ?? 'today') as Period,
    demo: params.get('demo') === 'exclude' ? 'exclude' as const : 'include' as const,
    to: (v: View) => `/admin?${change('view', v === 'overview' ? null : v)}`,
    set: (key: string, value: string | null) => setParams(change(key, value), { replace: true }),
  };
}

export interface TileProps { label: string; value: ReactNode; detail?: ReactNode; to: string }
/** Every figure leads to the records behind it. */
export function Tiles({ items }: { items: (TileProps | false | undefined)[] }) {
  return (
    <ul className="grid grid-cols-2 border-l border-t border-line lg:grid-cols-4">
      {items.filter((t) => !!t).map((t) => (
        <li key={t.label} className="flex border-b border-r border-line">
          <Link to={t.to} className="flex flex-1 flex-col p-4 hover:bg-panel sm:p-5">
            <span className="text-sm text-muted">{t.label}</span>
            <span className="mt-2 break-words text-2xl font-semibold tabular-nums sm:text-3xl">{t.value}</span>
            {t.detail && <span className="mt-1 text-sm text-muted">{t.detail}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** A part of the dashboard, saying plainly when seeded demo records are in its figures. */
export function Part({ title, demo = 0, link, note, children }: { title: string; demo?: number | undefined; link?: readonly [string, string]; note?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        {demo > 0 && <span className="text-sm text-warn">Includes {demo} demo {demo === 1 ? 'record' : 'records'}</span>}
        {link && <Link to={link[0]} className="ml-auto text-sm underline underline-offset-4">{link[1]}</Link>}
      </div>
      {note && <p className="mb-3 max-w-2xl text-sm text-muted">{note}</p>}
      <div className="space-y-8">{children}</div>
    </section>
  );
}

export const Demo = ({ is }: { is: boolean }) => (is ? <span className="ml-2 text-xs text-warn">demo</span> : null);
export const n = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString('en-IN')} ${value === 1 ? one : many}`;
export const clock = (value: string) => new Date(value).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short' });

export function Rows<T>({ of, columns, empty, id }: { of: T[]; columns: Parameters<typeof Table<T>>[0]['columns']; empty: string; id: (row: T) => string }) {
  return <Table query={{ data: of, isError: false } as unknown as UseQueryResult<T[]>} columns={columns} empty={empty} rowKey={id} />;
}

/** The server sends campus time, so it is shown as written and never moved to the viewer's time zone. */
function label(at: string, unit: Snapshot['unit'], manyDays: boolean) {
  const day = new Date(`${at.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(unit === 'day' && { weekday: 'short' }) });
  return unit === 'week' ? `Week of ${day}` : unit === 'day' ? day : manyDays ? `${day}, ${at.slice(11)}` : at.slice(11);
}
export function Chart({ title, points, snap, format, counted, empty }: {
  title: string; points: Point[]; snap: Snapshot; format: (value: number) => string; counted?: readonly [string, string]; empty: string;
}) {
  const manyDays = snap.period === '24h';
  return <Bars title={title} empty={empty} format={format} bars={points.map((p) => ({ label: label(p.at, snap.unit, manyDays), value: p.value, detail: counted ? n(p.count, ...counted) : '' }))} />;
}
