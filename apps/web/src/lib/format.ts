export const when = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : 'Not set';
export const span = (from: string | null, to: string | null) => (from ? `${when(from)} to ${when(to)}` : 'Not set');
export const rupees = (paise: number | string) => `₹${(Number(paise) / 100).toFixed(2)}`;
export const toPaise = (rupeesText: string | undefined) => Math.round(Number(rupeesText) * 100);
export const words = (value: string | null | undefined) => (value ?? '').replaceAll('_', ' ');
/** A datetime-local value as an instant. Blank stays blank so the server can say it is required. */
export const iso = (local: string | undefined) => (local ? new Date(local).toISOString() : undefined);
export const times = (v: Record<string, string>) => ({ from: iso(v.from), to: iso(v.to) });
/** An instant as a datetime-local value. */
export const local = (value: string | null | undefined) => {
  if (!value) return '';
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
