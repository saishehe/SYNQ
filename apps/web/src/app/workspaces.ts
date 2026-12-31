import type { Me } from '@atmos/contracts';
import { sectionNames, sectionsFor } from '../features/workspaces/sections.ts';

export interface Workspace { id: string; label: string; home: string; nav: { to: string; label: string }[] }

/** Someone who takes part in running workflows, rather than only starting them. */
export const isWorker = (me: Me) => me.role === 'super_admin' || me.departments.length + me.clubs.length + me.areas.length > 0;

/** Navigation follows what the server says this person may do. The server checks it again on every request. */
export function workspacesFor(me: Me): Workspace[] {
  const list: Workspace[] = [];
  const can = (p: string) => (me.permissions as string[]).includes(p);
  /** Areas handed to a department are in that department's menu, so its people keep their own dashboard. */
  const own = (p: string) => can(p) && !me.departments.some((d) => (d.permissions as string[]).includes(p));
  const add = (id: string, label: string, home: string, nav: Workspace['nav'] = [{ to: home, label: 'Overview' }]) =>
    list.push({ id, label, home, nav });

  const adminNav = [
    can('command_centre.read') && { to: '/admin', label: 'Command Centre' },
    me.role === 'super_admin' && { to: '/map', label: 'Campus map' },
    can('workflow.act') && { to: '/work', label: 'Tasks' },
    can('users.manage') && { to: '/admin/people', label: 'People' },
    can('users.manage') && { to: '/admin/access', label: 'Access' },
    can('invitations.manage') && { to: '/admin/invitations', label: 'Invitations' },
    can('passes.manage') && { to: '/admin/passes', label: 'Passes' },
    can('tickets.manage') && { to: '/admin/tools/tickets', label: 'Tickets' },
    own('accommodation.manage') && { to: '/admin/accommodation', label: 'Accommodation' },
    can('auditorium.allocate') && { to: '/admin/tools/rooms', label: 'Rooms' },
    can('resources.manage') && { to: '/admin/tools/equipment', label: 'Equipment' },
    can('gates.manage') && { to: '/admin/tools/gates', label: 'Gates' },
    can('finance.read') && { to: '/admin/tools/finance', label: 'Payments' },
    can('events.review') && { to: '/admin/tools/review', label: 'Cultural' },
    can('proshows.manage') && { to: '/admin/tools/proshows', label: 'Pro-shows' },
    can('emergency.publish') && { to: '/admin/tools/announce', label: 'Announce' },
    can('helpdesk.manage') && { to: '/help/queue', label: 'Help queue' },
    own('vendors.manage') && { to: '/admin/vendors', label: 'Vendors' },
    can('workflow.configure') && { to: '/admin/workflows', label: 'Workflows' },
    can('areas.manage') && { to: '/admin/areas', label: 'Areas' },
    can('audit.read') && { to: '/admin/audit', label: 'Audit log' },
  ].filter((v) => !!v);
  if (adminNav.length) add('admin', 'Admin', adminNav[0]!.to, adminNav);
  if (me.vendor) add('vendor', me.vendor.name, '/vendor', [
    { to: '/vendor', label: 'Menu' }, { to: '/vendor/pay', label: 'Take payment' }, { to: '/vendor/orders', label: 'Orders' }, { to: '/vendor/sales', label: 'Sales' }, { to: '/vendor/qr', label: 'Stall code' }, { to: '/vendor/day', label: 'Schedule' }, { to: '/map', label: 'Map' }, { to: '/help', label: 'Help' },
  ]);
  if (me.role === 'guard') add('guard', 'Gate', '/guard', [{ to: '/guard', label: 'My gate' }, { to: '/map', label: 'Map' }]);
  for (const d of me.departments) add(`dept:${d.key}`, d.name, `/dept/${d.key}`, [
    { to: `/dept/${d.key}`, label: 'Overview' }, { to: '/work', label: 'Tasks' }, { to: '/map', label: 'Campus map' },
    ...sectionsFor(d.permissions).map((s) => ({ to: `/dept/${d.key}/${s}`, label: sectionNames[s] })),
    ...((d.permissions as string[]).includes('accommodation.manage') ? [{ to: '/admin/accommodation', label: 'Accommodation' }] : []),
    ...((d.permissions as string[]).includes('vendors.manage') ? [{ to: '/admin/vendors', label: 'Vendors' }] : []),
  ]);
  for (const c of me.clubs) {
    const does = (p: string) => (c.permissions as string[]).includes(p);
    add(`club:${c.id}`, c.name, `/club/${c.id}`, [
      { to: `/club/${c.id}`, label: 'Events' },
      ...(does('schedule.edit') ? [{ to: `/club/${c.id}/schedule`, label: 'Schedule' }] : []),
      ...(does('rooms.request') || does('resources.request') ? [{ to: `/club/${c.id}/requests`, label: 'Requests' }] : []),
      ...(does('helpdesk.handle') ? [{ to: '/help/queue', label: 'Help queue' }] : []),
      { to: '/work', label: 'Tasks' },
    ]);
  }
  for (const a of me.areas) add(`area:${a.key}`, a.name, `/area/${a.key}`, [{ to: `/area/${a.key}`, label: 'Overview' }, { to: '/work', label: 'Tasks' }]);
  if (me.role === 'student' || me.role === 'guest') add('attendee', 'My fest', '/home', [
    { to: '/home', label: 'Home' }, { to: '/passes', label: 'Passes' }, ...(me.role === 'guest' ? [{ to: '/tickets', label: 'Tickets' }] : []), { to: '/pay', label: 'Pay' }, { to: '/events', label: 'Events' }, { to: '/map', label: 'Map' }, { to: '/schedule', label: 'My schedule' }, { to: '/queues', label: 'Queues' },
    { to: '/bulletin', label: 'Bulletin' }, { to: '/wallet', label: 'Wallet' }, { to: '/help', label: 'Help' },
    ...(me.role === 'guest' ? [{ to: '/stay', label: 'My stay' }] : [{ to: '/rooms', label: 'Rooms' }]),
  ]);
  return list;
}

export const workspaceAt = (list: Workspace[], path: string) =>
  list.find((w) => w.nav.some((n) => n.to === path)) ?? list.find((w) => path.startsWith(`${w.home}/`)) ?? list.find((w) => w.nav.some((n) => path.startsWith(`${n.to}/`)));
