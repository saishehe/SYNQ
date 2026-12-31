import { type ButtonHTMLAttributes, createContext, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, useContext, useId, useState } from 'react';
import { ApiError } from '../lib/api.ts';

const FieldErrors = createContext<Record<string, string[]>>({});
export const control = 'min-h-11 w-full rounded border border-line bg-panel px-3 aria-invalid:border-bad';

export function Button({ tone = 'plain', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'main' | 'plain' }) {
  const look = tone === 'main' ? 'bg-ember text-ground font-semibold' : 'border border-line hover:border-muted';
  return <button type="button" {...props} className={`min-h-9 rounded px-4 text-sm disabled:opacity-50 ${look} ${className}`} />;
}

export function Field({ label, name, hint, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; name: string; hint?: string }) {
  const id = useId();
  const errors = useContext(FieldErrors)[name];
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm text-muted">{label}</label>
      <input id={id} name={name} aria-invalid={!!errors} aria-describedby={`${id}-note`} {...props} className={control} />
      <p id={`${id}-note`} className={`mt-1 text-sm ${errors ? 'text-bad' : 'text-muted'}`}>{errors?.join('. ') ?? hint}</p>
    </div>
  );
}

function Labelled({ label, name, children }: { label: string; name: string; children: (id: string, invalid: boolean) => ReactNode }) {
  const id = useId();
  const errors = useContext(FieldErrors)[name];
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm text-muted">{label}</label>
      {children(id, !!errors)}
      {errors && <p className="mt-1 text-sm text-bad">{errors.join('. ')}</p>}
    </div>
  );
}

export function Select({ label, name, options, ...props }: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string; name: string; options: readonly (readonly [string, string])[];
}) {
  return (
    <Labelled label={label} name={name}>
      {(id, invalid) => (
        <select id={id} name={name} aria-invalid={invalid} {...props} className={control}>
          {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select>
      )}
    </Labelled>
  );
}

export function TextArea({ label, name, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; name: string }) {
  return (
    <Labelled label={label} name={name}>
      {(id, invalid) => <textarea id={id} name={name} rows={3} aria-invalid={invalid} {...props} className={`${control} py-2`} />}
    </Labelled>
  );
}

export function Check({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; name: string }) {
  return <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" {...props} className="size-4" />{label}</label>;
}

/** Start and end, typed in this device's local time. */
export function Range() {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="From" name="from" type="datetime-local" />
      <Field label="To" name="to" type="datetime-local" />
    </div>
  );
}

/** Sends the named inputs as an object, and shows the server's messages next to them. */
export function Form({ onSubmit, submit, children, reset = false, disabled = false }: {
  onSubmit: (values: Record<string, string>, form: FormData) => Promise<unknown>; submit: string; children: ReactNode; reset?: boolean; disabled?: boolean;
}) {
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [busy, setBusy] = useState(false);
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    // Empty optional inputs are left out rather than sent as blank text.
    const values = Object.fromEntries([...data].filter(([, v]) => v !== '')) as Record<string, string>;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(values, data);
      if (reset) element.reset();
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <FieldErrors value={(error instanceof ApiError && error.fields) || {}}>
      <form onSubmit={(e) => void handle(e)} className="max-w-md space-y-3" noValidate>
        {children}
        {error && <p role="alert" className="text-sm text-bad">{error.message}</p>}
        <Button type="submit" tone="main" className="min-h-11" disabled={busy || disabled}>{busy ? 'Working' : submit}</Button>
      </form>
    </FieldErrors>
  );
}
