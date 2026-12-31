import { useMemo } from 'react';
import { encode } from 'uqr';

/** `dense` trades damage tolerance for larger squares: right for a long code on a clean screen.
 * Black on white whatever the theme, with the quiet border scanners need. */
export function Qr({ text, label, dense = false }: { text: string; label: string; dense?: boolean }) {
  const { size, path } = useMemo(() => {
    const qr = encode(text, { ecc: dense ? 'L' : 'M', border: 4 });
    return { size: qr.size, path: qr.data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('') };
  }, [text, dense]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={`w-full ${dense ? 'max-w-96' : 'max-w-72'} rounded bg-white`}>
      <path d={path} fill="#000" />
    </svg>
  );
}
