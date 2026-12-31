import { systemStatusSchema, type SystemStatus } from '@atmos/contracts';
import { useQuery } from '@tanstack/react-query';
import { StatusDot, type Tone } from '../../design/StatusDot.tsx';
import { get } from '../../lib/api.ts';
import { type LiveState, ping, useLiveState } from '../../lib/realtime.ts';

interface Row { name: string; tone: Tone; state: string; detail: string }

export function statusRows(status: SystemStatus | undefined, failed: boolean, live: LiveState, pingMs?: number): Row[] {
  const checking = { tone: 'idle', state: 'Checking', detail: '' } as const;
  const unknown = { tone: 'idle', state: 'Unknown', detail: 'Needs the server' } as const;
  const db = status?.database;

  const server: Row = { name: 'Server', ...(failed ? { tone: 'bad', state: 'Unreachable', detail: 'Trying again' }
    : status ? { tone: 'good', state: 'Working', detail: '' } : checking) };
  const database: Row = { name: 'Database', ...(failed ? unknown : !db ? checking
    : db.state === 'up' ? { tone: 'good', state: 'Connected', detail: `${db.latencyMs} ms` }
    : { tone: 'bad', state: 'Unavailable', detail: 'Trying again' }) };
  const schema: Row = { name: 'Database schema', ...(failed || db?.state === 'down' ? unknown : !db ? checking
    : db.migrations.pending ? { tone: 'warn', state: 'Out of date', detail: `${db.migrations.pending} pending` }
    : { tone: 'good', state: 'Up to date', detail: `${db.migrations.applied} migrations` }) };
  const realtime: Row = { name: 'Live updates', ...(live === 'online'
    ? { tone: 'good', state: 'Connected', detail: pingMs === undefined ? '' : `${pingMs} ms` }
    : live === 'offline' ? { tone: 'bad', state: 'Disconnected', detail: 'Retrying' } : checking) };
  return [server, database, schema, realtime];
}

export function StatusPage() {
  const live = useLiveState();
  const status = useQuery({
    queryKey: ['system-status'], refetchInterval: 10_000, retry: false,
    queryFn: () => get('/system/status', systemStatusSchema),
  });
  const latency = useQuery({
    queryKey: ['ping'], queryFn: ping, enabled: live === 'online', refetchInterval: 10_000, retry: false,
  });
  const rows = statusRows(status.isError ? undefined : status.data, status.isError, live, latency.data);

  return (
    <section className="py-12 sm:py-16">
      <h1 className="display text-4xl sm:text-5xl">System status</h1>
      <p className="mt-4 text-muted">Checked every 10 seconds.</p>
      <dl className="mt-10 border-t border-line">
        {rows.map((row) => (
          <div key={row.name} className="grid grid-cols-2 gap-x-6 gap-y-1 border-b border-line py-5 sm:grid-cols-3">
            <dt className="font-medium">{row.name}</dt>
            <dd className="flex items-center gap-2.5"><StatusDot tone={row.tone} />{row.state}</dd>
            <dd className="col-span-2 text-sm text-muted tabular-nums sm:col-span-1 sm:text-right">{row.detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
