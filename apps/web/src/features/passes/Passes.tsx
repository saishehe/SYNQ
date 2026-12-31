import { makeToken, ROTATE_SECONDS } from '@atmos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button } from '../../design/Form.tsx';
import { Problem } from '../../design/Notice.tsx';
import { Block, Page } from '../../design/Page.tsx';
import { Qr } from '../../design/Qr.tsx';
import { ApiError, noAnswer, request } from '../../lib/api.ts';
import { span, when } from '../../lib/format.ts';
import { passesKey, read, write } from '../../lib/local.ts';
import { type PassKey, passKey } from '../../lib/passKey.ts';
import { useAuth } from '../auth/useAuth.ts';
import { categoryNames } from './shared.ts';

interface Pass {
  id: string; category: string; day: string; event: string | null; validFrom: string; validUntil: string; status: string; revokedReason: string | null; reference: string | null; member: string | null;
  maxEntries: number; minGapMinutes: number; entries: number; activated: boolean; gates: { name: string; from: string; to: string }[];
}
/** The last answer, kept on this phone so a pass opens without a connection. The code itself still needs this phone's own key. */
interface Kept { at: string; passes: Pass[]; open: Record<string, Activation & { publicKey: string }> }
function usePasses(userId: string) {
  return useQuery({
    queryKey: ['/me/passes', userId],
    queryFn: async (): Promise<{ passes: Pass[]; savedAt: string | null }> => {
      const kept = read<Kept>(passesKey(userId));
      try {
        const passes = await request<Pass[]>('GET', '/me/passes');
        const open = Object.fromEntries(Object.entries(kept?.open ?? {}).filter(([id]) => passes.some((p) => p.id === id && p.status === 'active')));
        write(passesKey(userId), { at: new Date().toISOString(), passes, open });
        return { passes, savedAt: null };
      } catch (err) {
        if (!noAnswer(err) || !kept) throw err;
        return { passes: kept.passes, savedAt: kept.at };
      }
    },
  });
}
const Saved = ({ at }: { at: string | null | undefined }) => (at ? <p role="status" className="text-warn">No connection. Showing what this phone saved on {when(at)}.</p> : null);
const entryText = (p: Pass) => (p.entries >= p.maxEntries ? 'Used' : p.maxEntries === 1 ? 'One entry' : `${p.maxEntries - p.entries} of ${p.maxEntries} entries left`);

export function PassesPage() {
  const { me } = useAuth();
  const passes = usePasses(me!.id);
  const list = passes.data?.passes;
  const guest = me!.role === 'guest';
  const days = [...new Set(list?.map((p) => p.day))];
  return (
    <Page title="My passes" intro="Each fest day has its own pass, and each pro-show has its own. Open one at the gate. Open each pass once while you have a connection, and it will also work without one.">
      <Saved at={passes.data?.savedAt} />
      <Problem message={passes.error?.message} />
      {passes.isPending && <p className="text-muted">Loading</p>}
      {list && !list.length && (
        <p className="text-muted">{guest ? <>You have no passes yet. <Link to="/tickets" className="underline underline-offset-4">Get a ticket</Link></> : 'Your passes appear here once the fest days are announced.'}</p>
      )}
      {days.map((day) => (
        <Block key={day} title={day}>
          <ul className="border-t border-line">
            {list!.filter((p) => p.day === day).map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line py-4">
                <span className="mr-auto">
                  <span className="font-semibold">{p.event ?? 'Campus entry'}</span>{p.member && `, ${p.member}`}
                  <span className="block text-sm text-muted">{categoryNames[p.category]}. {p.status === 'active' ? entryText(p) : 'Withdrawn'}. {span(p.validFrom, p.validUntil)}</span>
                  {p.status !== 'active' && <span className="block text-sm text-bad">{p.revokedReason}. Ask at the help desk.</span>}
                </span>
                {p.status === 'active' && <Link to={`/passes/${p.id}`} className="inline-flex min-h-11 items-center rounded border border-line px-4 text-sm hover:border-muted">Show pass</Link>}
              </li>
            ))}
          </ul>
        </Block>
      ))}
    </Page>
  );
}

export function PassPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const passes = usePasses(me!.id);
  const key = useQuery({ queryKey: ['pass-key', me!.id], queryFn: () => passKey(me!.id), staleTime: Infinity, retry: false });
  const pass = passes.data?.passes.find((p) => p.id === id);
  if (!passes.data) return passes.error ? <Page title="Pass"><Problem message={passes.error.message} /></Page> : <p className="py-12 text-muted">Loading</p>;
  if (pass?.status !== 'active') return <Page title="Pass unavailable">This pass is no longer valid. <Link to="/passes" className="underline underline-offset-4">See my passes</Link></Page>;
  return (
    <Page title={pass.event ?? 'Campus entry'} intro={`${pass.day}. ${categoryNames[pass.category]}${pass.member ? `. ${pass.member}` : ''}. ${entryText(pass)}.`}>
      <Problem message={key.error?.message} />
      <Saved at={passes.data.savedAt} />
      {key.data && <LivePass id={id} userId={me!.id} device={key.data} />}
      <Block title="Where to enter">
        {pass.gates.length
          ? <ul className="text-sm">{pass.gates.map((g) => <li key={`${g.name}${g.from}`}>{g.name}: {span(g.from, g.to)}</li>)}</ul>
          : <p className="text-sm text-muted">The entry gate has not been announced.</p>}
        {pass.maxEntries > 1 && <p className="mt-2 text-sm">You may enter {pass.maxEntries} times{pass.minGapMinutes > 0 && `, at least ${pass.minGapMinutes} minutes apart`}.</p>}
        {pass.reference && <p className="mt-2 text-sm text-muted">Booking {pass.reference}</p>}
      </Block>
    </Page>
  );
}

interface Activation { credential: string; /** Server clock minus this phone's, in milliseconds */ ahead: number }

/** Fetches the signed certificate once. After that the codes are made on this phone, so they keep changing without a connection. */
function LivePass({ id, userId, device }: { id: string; userId: string; device: PassKey }) {
  const activate = async (move: boolean): Promise<Activation> => {
    try {
      const r = await request<{ credential: string; serverTime: number }>('POST', `/me/passes/${id}/activate`, { publicKey: device.publicKey, move });
      const made = { credential: r.credential, ahead: r.serverTime - Date.now() };
      const kept = read<Kept>(passesKey(userId));
      if (kept) write(passesKey(userId), { ...kept, open: { ...kept.open, [id]: { ...made, publicKey: device.publicKey } } });
      return made;
    } catch (err) {
      const kept = read<Kept>(passesKey(userId))?.open[id];
      if (move || !noAnswer(err) || kept?.publicKey !== device.publicKey) throw err;
      return kept;
    }
  };
  const pass = useQuery({ queryKey: ['pass', id, device.publicKey], queryFn: () => activate(false), staleTime: Infinity, retry: (n, e) => n < 1 && noAnswer(e) });
  const [moving, setMoving] = useState(false);
  const [problem, setProblem] = useState('');
  const code = pass.error instanceof ApiError ? pass.error.code : null;
  if (code === 'other_phone') {
    return (
      <div className="space-y-3">
        <p className="text-warn">This pass is open on another phone. A pass works on one phone at a time.</p>
        <Problem message={problem} />
        <Button tone="main" className="min-h-11" disabled={moving} onClick={() => {
          setMoving(true); setProblem('');
          void activate(true).then(() => pass.refetch()).catch((e: Error) => setProblem(e.message)).finally(() => setMoving(false));
        }}>Use this phone instead</Button>
      </div>
    );
  }
  // A lost connection does not stop a pass that is already open. A refusal does.
  if (pass.data && (!code || noAnswer(pass.error))) return <Codes activation={pass.data} device={device} />;
  return pass.error ? <Problem message={noAnswer(pass.error) ? 'This pass has not been opened on this phone before, so it needs a connection the first time' : pass.error.message} /> : <p className="text-muted">Getting your pass</p>;
}

function Codes({ activation, device }: { activation: Activation; device: PassKey }) {
  const [token, setToken] = useState('');
  const [now, setNow] = useState(() => Date.now() + activation.ahead);
  useEffect(() => {
    let stopped = false;
    let made = 0;
    const tick = async () => {
      const time = Date.now() + activation.ahead;
      setNow(time);
      if (Math.abs(time - made) < ROTATE_SECONDS * 1000) return;
      made = time;
      const next = await makeToken(activation.credential, device.privateKey, time / 1000);
      if (!stopped) setToken(next);
    };
    void tick();
    const timer = setInterval(() => void tick(), 1000);
    // Browsers pause timers in the background, so the code is renewed the moment the screen is back.
    const back = () => { if (!document.hidden) void tick(); };
    document.addEventListener('visibilitychange', back);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener('visibilitychange', back); };
  }, [activation, device]);
  if (!token) return <p className="text-muted">Getting your pass</p>;
  return (
    <div>
      <Qr text={token} label="Entry pass code" dense />
      <p className="mt-3 text-2xl font-semibold tabular-nums">{new Date(now).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}</p>
      <p className="mt-1 max-w-md text-sm text-muted">This code changes every {ROTATE_SECONDS} seconds, so a screenshot soon stops working. Turn your screen brightness up at the gate.</p>
    </div>
  );
}
