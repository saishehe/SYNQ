import { listProblem } from '@atmos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field, Form, Select } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { QrReader } from '../../design/QrReader.tsx';
import { SyncStatus } from '../../design/SyncStatus.tsx';
import { ApiError, request } from '../../lib/api.ts';
import { span, when } from '../../lib/format.ts';
import { dismiss, scansIn, type StoredScan } from '../../lib/gateStore.ts';
import { read, scannerKey, write } from '../../lib/local.ts';
import { keepStorage } from '../../lib/pwa.ts';
import { useLiveState } from '../../lib/realtime.ts';
import { type Sync, useSync } from '../../lib/useSync.ts';
import { useGet } from '../admin/shared.ts';
import { useAuth } from '../auth/useAuth.ts';
import { downloadList, type OpenedList, openLists, type Result, scanCode, type Scanner, sendScans } from './scanning.ts';
import { categoryNames, reasonText } from './shared.ts';

interface Shift { scannerGroupId: string; group: string; gate: string; status: string; from: string; until: string; admitting: { event: string | null; to: string }[] }
interface Station { keys: { version: number; publicKey: string }[]; shifts: Shift[]; serverTime: number }

const saved = (userId: string) => {
  const scanner = read<Scanner>(scannerKey(userId));
  return scanner && new Date(scanner.expiresAt) > new Date() ? scanner : null;
};
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/** Without the server, the shift comes from the signed list. */
function shiftFrom({ list, stored }: OpenedList): Shift {
  const now = (Date.now() + stored.ahead) / 1000;
  return { scannerGroupId: list.scannerGroupId, group: list.group, gate: list.gate, status: list.open ? 'open' : 'closed', from: iso(list.shift.from), until: iso(list.shift.to),
    admitting: list.windows.filter((w) => w.from <= now && now < w.to).map((w) => ({ event: w.event, to: iso(w.to) })) };
}

/** This phone's scans that the server has not confirmed. */
function useScans(userId: string) {
  const [scans, setScans] = useState({ waiting: [] as StoredScan[], rejected: [] as StoredScan[] });
  const reload = useCallback(async () => {
    const [waiting, rejected] = await Promise.all([scansIn('waiting'), scansIn('rejected')]);
    setScans({ waiting, rejected: rejected.filter((s) => s.userId === userId) });
  }, [userId]);
  useEffect(() => { void reload(); }, [reload]);
  return { mine: scans.waiting.filter((s) => s.userId === userId).length, others: scans.waiting.filter((s) => s.userId !== userId).length, rejected: scans.rejected, reload };
}

export function GuardPage() {
  const me = useAuth().me!;
  const live = useLiveState();
  const station = useGet<Station>('/guard/station');
  const upcoming = useGet<{ id: string; gate: string; group: string; from: string; to: string }[]>('/guard/assignments');
  const kept = useQuery({ queryKey: ['gate-lists', me.id], queryFn: () => openLists(me.id), retry: false });
  const [scanner, setScanner] = useState(() => saved(me.id));
  const [chosen, setChosen] = useState('');
  const scans = useScans(me.id);
  const { reload } = scans;
  const sync = useSync(`gate:${me.id}`, scans.mine, useCallback(() => sendScans(me.id).finally(() => reload()), [me.id, reload]));

  const [ahead, setAhead] = useState(0);
  useEffect(() => { if (station.data) setAhead(station.data.serverTime - station.dataUpdatedAt); }, [station.data, station.dataUpdatedAt]);

  const status = <SyncStatus live={live} waiting={scans.mine} sync={sync} />;
  const shifts = station.data && !(station.error && live === 'offline') ? station.data.shifts
    : (kept.data ?? []).filter((l) => l.list.shift.to > (Date.now() + l.stored.ahead) / 1000).map(shiftFrom);
  const shift = shifts.find((s) => s.scannerGroupId === chosen) ?? shifts[0];
  // Only the first time. Asking again after a lost connection must not take a result off the guard's screen.
  const ready = useRef(false);
  if (!kept.isPending && (station.data || station.error)) ready.current = true;
  if (!ready.current) return <p className="py-12 text-muted">Loading</p>;
  if (!shift) {
    return (
      <Page title="My gate" intro={station.data ? 'You are not on shift now. Scanning opens when your shift starts.' : 'There is no connection, and this phone has no list for a current shift. Do not admit anyone on this screen.'}>
        {status}
        {!!upcoming.data?.length && <ul>{upcoming.data.map((g) => <li key={g.id}>{g.gate}, {g.group}: {span(g.from, g.to)}</li>)}</ul>}
        <Unsent scans={scans} />
      </Page>
    );
  }
  const started = +new Date(shift.from) <= Date.now() + ahead;
  return (
    <Page title={shift.gate} intro={`${shift.group}. ${started ? `On shift until ${when(shift.until)}` : `Your shift starts ${when(shift.from)}`}.`}>
      {status}
      {shifts.length > 1 && <Select label="Gate" name="gate" value={shift.scannerGroupId} onChange={(e) => setChosen(e.target.value)} options={shifts.map((s) => [s.scannerGroupId, `${s.gate}, ${s.group}`] as const)} />}
      <p className={shift.status === 'open' && shift.admitting.length ? '' : 'text-warn'}>
        {shift.status !== 'open' ? 'This gate is closed.' : shift.admitting.length ? `Admitting now: ${shift.admitting.map((a) => a.event ?? 'campus entry').join(', ')}.` : 'Entry here is not open at this time.'}
      </p>
      {scanner
        ? <Station key={shift.scannerGroupId} userId={me.id} scanner={scanner} group={shift.scannerGroupId} started={started} ahead={ahead} keys={station.data?.keys ?? []} kept={kept.data?.find((l) => l.list.scannerGroupId === shift.scannerGroupId) ?? null}
            onScan={() => void reload()} sync={sync} onLost={() => { localStorage.removeItem(scannerKey(me.id)); setScanner(null); }} />
        : (
          <Block title="Set up this phone">
            <p className="mb-3 text-sm text-muted">Needed once a shift, with a connection. DOSH can switch a lost phone off.</p>
            <Form submit="Use this phone to scan" onSubmit={async (v) => {
              const made = await request<Scanner>('POST', '/guard/scanner', { name: v.name ?? '' });
              write(scannerKey(me.id), made);
              keepStorage();
              setScanner(made);
            }}>
              <Field label="Name for this phone" name="name" hint="For example, North side 1" />
            </Form>
          </Block>
        )}
      <Unsent scans={scans} />
    </Page>
  );
}

const REFRESH = 5 * 60_000;

function Station({ userId, scanner, group, started, ahead, keys, kept, sync, onScan, onLost }: {
  userId: string; scanner: Scanner; group: string; started: boolean; ahead: number; keys: Station['keys']; kept: OpenedList | null; sync: Sync; onScan: () => void; onLost: () => void;
}) {
  const live = useLiveState();
  const [shown, setShown] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const working = useRef(false);
  // The reader is a separate file. Loading it now means it is here if the connection drops before the first scan.
  useEffect(() => { void import('jsqr'); }, []);

  const last = useRef<OpenedList | null>(null);
  const download = useQuery({
    queryKey: ['gate-list', group, scanner.id], retry: false, refetchInterval: REFRESH, refetchIntervalInBackground: true, initialData: kept?.list.deviceId === scanner.id ? kept : undefined, initialDataUpdatedAt: 0,
    queryFn: async () => {
      // Every live update asks again; a list this fresh is good enough.
      if (last.current && Date.now() + last.current.stored.ahead - last.current.list.madeAt * 1000 < 60_000) return last.current;
      return last.current = await downloadList(userId, scanner, group);
    },
  });
  const refused = download.error instanceof ApiError && download.error.code === 'scanner_refused';
  useEffect(() => { if (refused) onLost(); }, [refused, onLost]);
  const opened = download.data ?? null;
  const fault = opened && listProblem(opened.list, (Date.now() + opened.stored.ahead) / 1000);
  const usable = !!opened && !fault;

  async function judge(code: string) {
    if (working.current) return;
    working.current = true;
    setBusy(true); setProblem(''); setShown(null);
    try {
      const result = await scanCode(code, crypto.randomUUID(), { userId, scanner, scannerGroupId: group, opened, keys: new Map(keys.map((k) => [k.version, k.publicKey])), ahead });
      setShown(result);
      navigator.vibrate?.(result.accepted ? 80 : [80, 60, 80]);
      onScan();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'scanner_refused') onLost();
      else setProblem(err instanceof ApiError ? err.message : 'This phone could not save the scan. Do not admit. Send them to the help counter');
    } finally { working.current = false; setBusy(false); }
  }

  const minutes = Math.round((opened?.stored.ahead ?? ahead) / 60_000);
  return (
    <div className="space-y-6">
      {started && (
        <>
          {live === 'offline' && (usable
            ? <p className="text-warn">No connection. This phone checks passes against its list. It cannot see who has entered at other gates since then, so DOSH reviews any clash after it syncs.</p>
            : <Problem message="No connection and no valid gate list. Do not admit anyone on this screen. Send people to the help counter." />)}
          <Problem message={problem} />
          <div role="status" aria-label="Scan result" aria-live="assertive">
            {busy && <p className="text-xl">Checking</p>}
            {shown && <Verdict result={shown} />}
          </div>
          {shown && <Button tone="main" className="min-h-14 min-w-40 text-lg" onClick={() => setShown(null)}>Next person</Button>}
          <QrReader onText={(text) => void judge(text)} paused={busy || !!shown} detail={960} />
        </>
      )}
      <Block title="Offline list">
        {opened
          ? <p className={usable ? 'text-sm' : 'text-sm text-warn'}>{opened.list.passes.length} passes for {opened.list.day.label}. Downloaded {when(iso(opened.list.madeAt))}. {fault === 'clock'
              ? 'The clock on this phone was changed, so the list cannot be used. Connect to correct it' : fault === 'not_started' ? 'It works from the start of your shift' : fault ? 'It has ended. Download it again' : `Works offline until ${when(iso(opened.list.expiresAt))}`}.</p>
          : <p className="text-sm text-warn">{download.isFetching ? 'Downloading' : 'Not downloaded. Without it this phone cannot admit anyone offline.'}</p>}
        {download.error && live !== 'offline' && <Problem message={download.error.message} />}
        {Math.abs(minutes) >= 1 && <p className="mt-2 text-sm text-warn">This phone's clock is {Math.abs(minutes)} min {minutes > 0 ? 'slow' : 'fast'}. ATMOS allows for it. Do not change the clock while offline.</p>}
        <Button className="mt-3 min-h-11" disabled={download.isFetching || live === 'offline'} onClick={() => { last.current = null; void download.refetch(); if (sync.phase === 'failed') sync.again(); }}>Download now</Button>
      </Block>
    </div>
  );
}

function Unsent({ scans }: { scans: ReturnType<typeof useScans> }) {
  if (!scans.others && !scans.rejected.length) return null;
  return (
    <Block title="Scans that need attention">
      {scans.others > 0 && <p className="text-sm text-warn">{scans.others} from another guard {scans.others === 1 ? 'is' : 'are'} waiting on this phone. That guard must sign in here to send them.</p>}
      {scans.rejected.length > 0 && (
        <>
          <p className="mb-2 text-sm text-muted">The server did not accept these. Tell DOSH before removing them.</p>
          <ul className="space-y-2 text-sm">
            {scans.rejected.map((s) => (
              <li key={s.scanId} className="flex flex-wrap items-center gap-3">{when(new Date(s.scannedAt).toISOString())}: {s.accepted ? 'admitted' : 'refused'}. {s.message}.
                <Button onClick={() => { if (window.confirm('Remove this record from the phone?')) void dismiss(s.scanId).then(scans.reload); }}>Remove</Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Block>
  );
}

/** Category and initials only. The word carries the result, not the colour alone. */
function Verdict({ result: r }: { result: Result }) {
  return (
    <div className={`border-l-4 pl-5 ${r.accepted ? 'border-good' : 'border-bad'}`}>
      <p className={`display text-5xl ${r.accepted ? 'text-good' : 'text-bad'}`}>{r.accepted ? 'Admit' : r.reason === 'no_list' ? 'Do not admit' : 'Refuse'}</p>
      {r.reason && <p className="mt-2 text-lg">{reasonText[r.reason]}.</p>}
      {r.offline && r.reason !== 'no_list' && <p className="mt-1 text-sm text-muted">Decided by this phone, without the server.</p>}
      {r.category && (
        <dl className="mt-3 flex flex-wrap gap-x-10 gap-y-2">
          <div><dt className="text-sm text-muted">Pass</dt><dd className="text-2xl font-semibold">{categoryNames[r.category]}</dd></div>
          {r.initials && <div><dt className="text-sm text-muted">Initials</dt><dd className="text-2xl font-semibold">{r.initials}</dd></div>}
          <div><dt className="text-sm text-muted">For</dt><dd className="text-lg">{r.event ?? 'Campus entry'}{r.day && `, ${r.day}`}</dd></div>
          {r.accepted && r.maxEntries !== null && r.maxEntries > 1 && <div><dt className="text-sm text-muted">Entry</dt><dd className="text-lg">{r.entries} of {r.maxEntries}</dd></div>}
        </dl>
      )}
      {r.reason === 'too_soon' && !!r.minGapMinutes && <p className="mt-2 text-sm">Entries must be at least {r.minGapMinutes} minutes apart.</p>}
    </div>
  );
}
