import { useState } from 'react';
import { Check, Field, Form, Range, Select, TextArea } from '../../design/Form.tsx';
import { uploadImage } from '../../lib/api.ts';
import { local, times } from '../../lib/format.ts';
import { useGet } from '../admin/shared.ts';
import type { Space } from './Requests.tsx';

export interface OpsEvent {
  id: string; title: string; description: string | null; status: string; from: string | null; to: string | null; spaceId: string | null;
  venue: string | null; venueStatus: string | null; posterId: string | null; reviewNote: string | null; goldEligible: boolean; needsWallet: boolean; club: string | null; workflowId: string | null;
}

/** Create or edit an event. Pro-shows have two extra settings. */
export function EventForm({ event, proshow = false, save, done }: { event?: OpsEvent | null; proshow?: boolean; save: (body: object) => Promise<unknown>; done?: () => void }) {
  const spaces = useGet<Space[]>('/spaces');
  const [poster, setPoster] = useState<File | null>(null);
  if (!spaces.data) return <p className="text-muted">Loading</p>;
  return (
    <Form key={event?.id ?? 'new'} submit={event ? 'Save changes' : 'Create'} reset={!event} onSubmit={async (v) => {
      const posterId = poster ? await uploadImage(poster) : event?.posterId ?? undefined;
      await save({
        title: v.title ?? '', description: v.description, spaceId: v.spaceId, posterId, ...times(v),
        ...(proshow && { goldEligible: v.goldEligible === 'on', needsWallet: v.needsWallet === 'on' }),
      });
      setPoster(null);
      done?.();
    }}>
      <Field label="Title" name="title" defaultValue={event?.title} />
      <TextArea label="Description" name="description" defaultValue={event?.description ?? ''} />
      <Select label="Venue" name="spaceId" defaultValue={event?.spaceId ?? ''}
        options={[['', 'No venue yet'], ...spaces.data.filter((s) => s.active).map((s) => [s.id, s.name] as const)]} />
      {event ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From" name="from" type="datetime-local" defaultValue={local(event.from)} />
          <Field label="To" name="to" type="datetime-local" defaultValue={local(event.to)} />
        </div>
      ) : <Range />}
      <Field label="Poster (PNG, JPEG or WebP, up to 5 MB)" name="posterFile" type="file" accept="image/png,image/jpeg,image/webp"
        onChange={(e) => setPoster(e.target.files?.[0] ?? null)} />
      {proshow && (
        <>
          <Check label="Gold ticket holders may attend" name="goldEligible" defaultChecked={event?.goldEligible ?? true} />
          <Check label="Needs wallet and refill arrangements" name="needsWallet" defaultChecked={event?.needsWallet ?? false} />
        </>
      )}
    </Form>
  );
}
