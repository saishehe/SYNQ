export type Tone = 'good' | 'warn' | 'bad' | 'idle';
const tones: Record<Tone, string> = { good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', idle: 'bg-muted' };

/** Always pair with text: colour alone does not carry meaning. */
export function StatusDot({ tone }: { tone: Tone }) {
  return <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${tones[tone]}`} />;
}
