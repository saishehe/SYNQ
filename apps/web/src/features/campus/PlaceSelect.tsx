import { campus } from '@atmos/contracts/campus';
import { Select } from '../../design/Form.tsx';

/** Named places and gates, in the order people look for them. */
export const places = campus.places.filter((p) => p.named || p.kind === 'gate').sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
export const placeOptions = places.map((p) => [p.key, p.name] as const);
export const hostels = places.filter((p) => p.kind === 'hostel').map((p) => p.name);

export const PlaceSelect = ({ empty = 'Not on the map' }: { empty?: string }) => <Select label="Where on the campus map" name="place" options={[['', empty], ...placeOptions]} />;

/** Moves something that already exists. */
export const PlaceMenu = ({ of, value, empty = 'Not on the map', onChange }: { of: string; value: string | null; empty?: string; onChange: (place: string | null) => void }) => (
  <select aria-label={`Map place of ${of}`} value={value ?? ''} className="min-h-9 max-w-44 rounded border border-line bg-panel px-2" onChange={(e) => onChange(e.target.value || null)}>
    <option value="">{empty}</option>
    {placeOptions.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select>
);
