import { type Ref, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import type { Label, Project } from './model.ts';

export interface LabelsHandle { update: (project: Project) => void }

/** Real buttons over the drawing, so names stay sharp and work with a keyboard and a screen reader. */
export function Labels({ labels, selected, onSelect, ref }: { labels: Label[]; selected: string | null; onSelect: (key: string) => void; ref: Ref<LabelsHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<Project | null>(null);
  /** Moves labels to their places, and hides those that would cover a more important one. */
  const update = (project: Project) => {
    last.current = project;
    if (!box.current) return;
    const { clientWidth: width, clientHeight: height } = box.current;
    // Labels keep clear of the controls and panels that lie over the map.
    const { left, top } = box.current.getBoundingClientRect();
    const taken = [...box.current.parentElement!.parentElement!.querySelectorAll('[data-cover]')].flatMap((c): [number, number, number, number][] => {
      const q = c.getBoundingClientRect();
      return q.width ? [[q.left - left, q.top - top, q.right - left, q.bottom - top]] : [];
    });
    labels.forEach((l, i) => {
      const el = box.current!.children[i] as HTMLElement | undefined;
      if (!el) return;
      const at = project(l.x, l.y, l.height);
      const [w, h] = [el.offsetWidth, el.offsetHeight];
      const x = at ? at[0] - w / 2 : 0, y = at ? at[1] - h - 8 + l.shift * (h + 16) : 0;
      const shown = !!at && x > -w / 2 && y > -h / 2 && x < width - w / 2 && y < height - h / 2
        && !taken.some(([a, b, c, d]) => x < c + 4 && x + w > a - 4 && y < d + 4 && y + h > b - 4);
      el.style.visibility = shown ? 'visible' : 'hidden';
      if (!shown) return;
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      taken.push([x, y, x + w, y + h]);
    });
  };
  useImperativeHandle(ref, () => ({ update }));
  useLayoutEffect(() => { if (last.current) update(last.current); });
  return (
    <div ref={box} className="pointer-events-none absolute inset-0 overflow-hidden">
      {labels.map((l) => (
        <button key={l.key} type="button" onClick={() => onSelect(l.key)} aria-pressed={l.key === selected} style={{ visibility: 'hidden' }}
          className={`pointer-events-auto absolute left-0 top-0 max-w-44 rounded border px-2 py-1 text-left text-xs leading-tight ${l.key === selected ? 'border-ember bg-ground text-ink' : 'border-line bg-ground/85 text-ink hover:border-muted'}`}>
          <span className="flex items-center gap-1.5 font-semibold">{l.live && <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-ember" />}{l.name}</span>
          {l.lines.slice(0, 2).map((t, i) => <span key={i} className="block truncate text-muted">{t}</span>)}
        </button>
      ))}
    </div>
  );
}
