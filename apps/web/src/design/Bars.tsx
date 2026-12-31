import { useState } from 'react';

export interface Bar { label: string; value: number; detail: string }

/** One series over time. Hover, tap or open the table for exact figures. */
export function Bars({ title, bars, format, empty = 'No sales in this period.' }: { title: string; bars: Bar[]; format: (value: number) => string; empty?: string }) {
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(...bars.map((b) => b.value), 0);
  const shown = at === null ? undefined : bars[at];
  if (!top) return <figure><figcaption className="mb-1 font-semibold">{title}</figcaption><p className="text-sm text-muted">{empty}</p></figure>;
  const ends = [bars[0], bars[Math.floor(bars.length / 2)], bars.at(-1)].filter((b, i, all) => b && all.indexOf(b) === i);
  return (
    <figure className="max-w-2xl">
      <figcaption className="mb-1 font-semibold">{title}</figcaption>
      <p className="mb-2 min-h-5 text-sm text-muted">{shown ? [`${shown.label}: ${format(shown.value)}`, shown.detail].filter(Boolean).join(', ') : `Highest ${format(top)}`}</p>
      <div role="img" aria-label={`${title}. The table below has every figure.`} className="flex h-36 items-stretch border-b border-t border-line" onPointerLeave={() => setAt(null)}>
        {bars.map((b, i) => (
          // The whole column reacts, so small bars are still easy to reach.
          <div key={b.label} onPointerEnter={() => setAt(i)} className={`flex flex-1 items-end justify-center px-px ${at === i ? 'bg-panel' : ''}`}>
            <div className="w-full max-w-6 rounded-t bg-[#3987e5]" style={{ height: `${(b.value / top) * 100}%`, minHeight: b.value ? 2 : 0 }} />
          </div>
        ))}
      </div>
      <div aria-hidden className="mt-1 flex justify-between text-xs text-muted">{ends.map((b) => <span key={b!.label}>{b!.label}</span>)}</div>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-muted">Show as a table</summary>
        <table className="mt-2 text-left tabular-nums">
          <tbody>{bars.map((b) => <tr key={b.label}><th scope="row" className="pr-6 font-normal text-muted">{b.label}</th><td className="pr-6">{format(b.value)}</td><td>{b.detail}</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}
