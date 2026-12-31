import type { LiveState } from '../lib/realtime.ts';
import type { Sync } from '../lib/useSync.ts';
import { StatusDot } from './StatusDot.tsx';

const connection = { connecting: ['idle', 'Connecting'], online: ['good', 'Online'], offline: ['bad', 'Offline'] } as const;
const time = (at: number) => new Date(at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short' });

/** Connection, how much is waiting, and how the last sync went. Always in words. */
export function SyncStatus({ live, waiting, sync, held = 0 }: { live: LiveState; waiting: number; sync: Sync; /** Waiting, but refused by the server until someone acts */ held?: number }) {
  const [tone, label] = connection[live];
  const progress = sync.phase === 'syncing' ? 'Syncing'
    : waiting && live === 'offline' ? 'Will sync when the connection returns'
      : sync.phase === 'failed' ? 'Sync failed. Trying again by itself'
        : held ? 'Some records need attention'
          : sync.phase === 'done' && !waiting ? `Sync completed at ${time(sync.at)}` : '';
  return (
    <div role="status" aria-label="Connection and sync" className="flex flex-wrap items-center gap-x-6 gap-y-1 border-y border-line py-3 text-sm">
      <span className="flex items-center gap-2 font-semibold"><StatusDot tone={tone} />{label}</span>
      <span className={waiting ? 'text-warn' : 'text-muted'}>{waiting} waiting to sync</span>
      {progress && <span className={sync.phase === 'failed' ? 'text-bad' : 'text-muted'}>{progress}</span>}
      {waiting > 0 && live !== 'offline' && sync.phase !== 'syncing' && <button type="button" className="py-1 underline underline-offset-4" onClick={sync.again}>Sync now</button>}
    </div>
  );
}
