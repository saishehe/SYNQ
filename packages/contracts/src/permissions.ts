/**
 * Single source of truth for who can do what. The seed writes this to PostgreSQL.
 *
 * - `rolePermissions`: held automatically by everyone with that role.
 * - `departmentPermissions` and `clubPermissions`: the most a member CAN be granted.
 *   A new member holds none of them until Super Admin grants them one by one.
 *
 * Holding a permission is necessary but not sufficient: ownership is checked separately.
 */
export const permissions = {
  'users.manage': 'Create vendors and guards, manage accounts and memberships',
  'areas.manage': 'Set the owner of an operational area',
  'audit.read': 'Read the audit log',
  'command_centre.read': 'View the Command Centre',
  'workflow.configure': 'Edit workflow templates',
  'workflow.act': 'Act on workflow tasks assigned to own area',
  'profile.own': 'Manage own profile, schedule and favourites',
  'events.read': 'View published events',
  'events.propose': 'Create, edit and submit own club events',
  'events.review': 'Approve and publish cultural events',
  'events.manage': 'Manage all events',
  'proshows.manage': 'Manage pro-shows and performers',
  'proshows.allocate': 'Set pro-show quotas and gate requests',
  'proshows.claim': 'Claim a student pro-show pass',
  'rooms.request': 'Request a room or venue',
  'rooms.manage': 'Approve, assign and release academic rooms',
  'auditorium.allocate': 'Allocate an auditorium',
  'resources.request': 'Request equipment',
  'resources.manage': 'Manage inventory and allocations',
  'gates.manage': 'Configure gates, entry windows and scanner groups',
  'gates.read': 'View gate configuration',
  'entry_policies.manage': 'Set entry limits and re-entry rules',
  'guards.assign': 'Assign guards to gates and shifts',
  'scan_conflicts.manage': 'Review and resolve scan conflicts',
  'scans.submit': 'Scan passes at an assigned gate',
  'passes.own': 'View and activate own passes',
  'passes.manage': 'Revoke passes and reset pass devices',
  'tickets.buy': 'Buy tickets and make group bookings',
  'tickets.manage': 'Set ticket types, prices and quantities',
  'invitations.manage': 'Invite performers and special guests',
  'accommodation.own': 'View own accommodation',
  'accommodation.manage': 'Manage guest accommodation',
  'wallet.own': 'View own wallet',
  'wallet.pay': 'Approve a payment from own wallet',
  'wallet.lookup': 'Look up a wallet at the DOSM counter',
  'refills.cash': 'Record cash refills',
  'refills.swd': 'Record mock SWD refills for students',
  'refunds.approve': 'Approve refunds',
  'finance.read': 'View all wallets, refills and sales',
  'vendor.operate': 'Run own stall: menu, quotes, orders, schedule, sales',
  'vendors.manage': 'Onboard and oversee vendors',
  'bulletin.publish': 'Publish announcements',
  'emergency.publish': 'Publish emergency alerts',
  'helpdesk.create': 'Raise and follow own help tickets',
  'helpdesk.handle': 'Handle help tickets routed to own area',
  'helpdesk.manage': 'Handle all help tickets',
  'schedule.edit': 'Edit own department or club operational schedule',
  'crowd.report': 'Report crowd levels',
} as const;

export type Permission = keyof typeof permissions;

export const roles = {
  super_admin: 'Super Admin',
  student: 'Student',
  guest: 'External Guest',
  vendor: 'Vendor',
  guard: 'Security Guard',
} as const;
export type Role = keyof typeof roles;

/** Not held by Super Admin: personal actions, counter duties, and entry rules, which only DOSH sets (D3). */
const notForAdmin: Permission[] = [
  'entry_policies.manage',
  'proshows.claim', 'scans.submit', 'tickets.buy', 'wallet.own', 'wallet.pay',
  'wallet.lookup', 'refills.cash', 'refills.swd', 'vendor.operate', 'passes.own', 'accommodation.own',
];
const attendee: Permission[] = [
  'profile.own', 'events.read', 'passes.own', 'wallet.own', 'wallet.pay', 'helpdesk.create',
];

export const rolePermissions: Record<Role, Permission[]> = {
  super_admin: (Object.keys(permissions) as Permission[]).filter((p) => !notForAdmin.includes(p)),
  student: [...attendee, 'proshows.claim', 'rooms.request'],
  guest: [...attendee, 'tickets.buy', 'accommodation.own'],
  vendor: ['vendor.operate', 'helpdesk.create'],
  guard: ['scans.submit'],
};

const everyDepartment: Permission[] = [
  'workflow.act', 'rooms.request', 'resources.request', 'bulletin.publish', 'helpdesk.handle', 'schedule.edit',
];

export const departments = {
  controlz: 'Controlz',
  dosh: 'DOSH',
  dosm: 'DOSM',
  dora: 'DoRA',
  dope: 'DoPE',
} as const;
export type Department = keyof typeof departments;

export const departmentPermissions: Record<Department, Permission[]> = {
  controlz: [...everyDepartment, 'rooms.manage', 'resources.manage'],
  dosh: [...everyDepartment, 'gates.manage', 'gates.read', 'entry_policies.manage', 'guards.assign',
    'scan_conflicts.manage', 'emergency.publish', 'crowd.report'],
  dosm: [...everyDepartment, 'wallet.lookup', 'refills.cash', 'refills.swd', 'refunds.approve', 'finance.read'],
  dora: [...everyDepartment, 'events.review'],
  dope: [...everyDepartment, 'proshows.manage', 'proshows.allocate', 'tickets.manage', 'gates.read'],
};

export const clubPermissions: Permission[] = [
  'events.propose', 'rooms.request', 'resources.request', 'workflow.act', 'helpdesk.handle', 'schedule.edit',
];

/** Unlisted owner means Super Admin (decision D7). */
export const operationalAreas: Record<string, { name: string; owner?: Department }> = {
  rooms: { name: 'Rooms', owner: 'controlz' },
  resources: { name: 'Equipment', owner: 'controlz' },
  security: { name: 'Gates and security', owner: 'dosh' },
  wallet: { name: 'Wallet and refills', owner: 'dosm' },
  cultural: { name: 'Cultural events', owner: 'dora' },
  proshows: { name: 'Pro-shows', owner: 'dope' },
  auditorium: { name: 'Auditorium' },
  proshow_approval: { name: 'Pro-show approval' },
  /** The team decided on 31 Dec 2026 that DOSH chooses the hostels that take guests. Super Admin can still hand it to someone else. */
  accommodation: { name: 'Accommodation', owner: 'dosh' },
  registration: { name: 'Registration' },
  lost_found: { name: 'Lost and found' },
  vendors: { name: 'Vendors' },
  general: { name: 'General help' },
};

/**
 * What delegating an area adds (decision D7). A department gains these as grantable to its members;
 * an individual gains them directly. The auditorium and pro-show approval are deliberately absent: they cannot be delegated.
 */
export const areaPermissions: Record<string, Permission[]> = {
  accommodation: ['accommodation.manage', 'helpdesk.handle'],
  vendors: ['vendors.manage'],
  registration: ['helpdesk.handle'],
  lost_found: ['helpdesk.handle'],
  general: ['helpdesk.handle'],
};
/** Area permissions that act on the whole platform area, not on one department's own records. */
export const platformPermissions: Permission[] = ['accommodation.manage', 'vendors.manage'];
