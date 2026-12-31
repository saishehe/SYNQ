export const sectionNames = {
  rooms: 'Rooms', equipment: 'Equipment', gates: 'Gates', counter: 'Refill counter', finance: 'Reconciliation', review: 'Event review', proshows: 'Pro-shows', tickets: 'Tickets',
  announce: 'Announcements', schedule: 'Schedule', requests: 'Requests',
} as const;
export type Section = keyof typeof sectionNames;

/** Which sections a department member sees. The server checks each permission again. */
export function sectionsFor(permissions: readonly string[]): Section[] {
  const has = (p: string) => permissions.includes(p);
  const shown: [Section, boolean][] = [
    ['rooms', has('rooms.manage')], ['equipment', has('resources.manage')], ['gates', has('gates.read')], ['counter', has('refills.cash') && has('wallet.lookup')],
    ['finance', has('finance.read') || has('refunds.approve')], ['review', has('events.review')], ['proshows', has('proshows.manage')], ['tickets', has('tickets.manage')], ['announce', has('bulletin.publish')], ['schedule', has('schedule.edit')],
    ['requests', (has('rooms.request') && !has('rooms.manage')) || (has('resources.request') && !has('resources.manage'))],
  ];
  return shown.filter(([, show]) => show).map(([section]) => section);
}
