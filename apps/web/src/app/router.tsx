import type { RouteObject } from 'react-router';
import { LoginPage, ProfilePage, RegisterPage } from '../features/auth/pages.tsx';
import { HomePage } from '../features/home/HomePage.tsx';
import { AppShell } from './AppShell.tsx';
import { ErrorPage, NotFoundPage } from './ErrorPage.tsx';
import { RequireAccess } from './RequireAccess.tsx';
import { isWorker } from './workspaces.ts';

// Signed-in areas are loaded only when opened.
const admin = () => ({
  overview: async () => ({ Component: (await import('../features/command/CommandCentre.tsx')).CommandCentre }),
  people: async () => ({ Component: (await import('../features/admin/PeoplePage.tsx')).PeoplePage }),
  access: async () => ({ Component: (await import('../features/admin/AccessPage.tsx')).AccessPage }),
  vendors: async () => ({ Component: (await import('../features/admin/VendorsPage.tsx')).VendorsPage }),
  areas: async () => ({ Component: (await import('../features/admin/AreasPage.tsx')).AreasPage }),
  audit: async () => ({ Component: (await import('../features/admin/AuditPage.tsx')).AuditPage }),
});
const workspace = (name: 'AttendeePage' | 'DepartmentPage' | 'ClubPage' | 'AreaPage' | 'VendorMenuPage' | 'AdminToolPage') =>
  async () => ({ Component: (await import('../features/workspaces/pages.tsx'))[name] });
const attendee = (name: 'MySchedulePage' | 'QueuesPage' | 'StayPage' | 'RoomsPage' | 'NotificationsPage') =>
  async () => ({ Component: (await import('../features/attendee/pages.tsx'))[name] });
const events = (name: 'EventsPage' | 'EventPage') => async () => ({ Component: (await import('../features/attendee/Events.tsx'))[name] });
const help = (name: 'HelpPage' | 'QueuePage' | 'TicketPage') => async () => ({ Component: (await import('../features/help/pages.tsx'))[name] });
const pay = (name: 'StallPage' | 'ApprovePage' | 'WalletPage' | 'ReceiptPage') => async () => ({ Component: (await import('../features/pay/pages.tsx'))[name] });
const passes = (name: 'PassesPage' | 'PassPage') => async () => ({ Component: (await import('../features/passes/Passes.tsx'))[name] });
const tickets = (name: 'TicketsPage' | 'GroupPage' | 'JoinPage' | 'InvitePage') => async () => ({ Component: (await import('../features/tickets/pages.tsx'))[name] });
const vendor = (name: 'VendorOrdersPage' | 'VendorDayPage' | 'TakePaymentPage' | 'SalesPage' | 'StallCodePage') => async () => ({ Component: (await import('../features/vendor/pages.tsx'))[name] });
const work = (name: 'WorkPage' | 'InstancePage') => async () => ({ Component: (await import('../features/work/pages.tsx'))[name] });
const pages = admin();

export const routes: RouteObject[] = [{
  Component: AppShell,
  ErrorBoundary: ErrorPage,
  children: [
    { index: true, Component: HomePage },
    { path: 'status', lazy: async () => ({ Component: (await import('../features/system/StatusPage.tsx')).StatusPage }) },
    { path: 'map', lazy: async () => ({ Component: (await import('../features/campus/CampusPage.tsx')).CampusPage }) },
    { path: 'login', Component: LoginPage },
    { path: 'register', Component: RegisterPage },
    { element: <RequireAccess allow={() => true} />, children: [{ path: 'profile', Component: ProfilePage }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('command_centre.read')} />, children: [{ path: 'admin', lazy: pages.overview }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('users.manage')} />, children: [
      { path: 'admin/people', lazy: pages.people }, { path: 'admin/access', lazy: pages.access },
    ] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('vendors.manage')} />, children: [{ path: 'admin/vendors', lazy: pages.vendors }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('areas.manage')} />, children: [{ path: 'admin/areas', lazy: pages.areas }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('audit.read')} />, children: [{ path: 'admin/audit', lazy: pages.audit }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('accommodation.manage') || me.areas.some((a) => a.key === 'accommodation')
      || me.departments.some((d) => d.permissions.includes('accommodation.manage'))} />, children: [
      { path: 'admin/accommodation', lazy: async () => ({ Component: (await import('../features/admin/AccommodationPage.tsx')).AccommodationPage }) },
    ] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('invitations.manage')} />, children: [
      { path: 'admin/invitations', lazy: async () => ({ Component: (await import('../features/admin/InvitationsPage.tsx')).InvitationsPage }) },
    ] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('passes.manage')} />, children: [
      { path: 'admin/passes', lazy: async () => ({ Component: (await import('../features/admin/PassesPage.tsx')).AdminPassesPage }) },
    ] },
    { element: <RequireAccess allow={(me) => me.role === 'super_admin'} />, children: [{ path: 'admin/tools/:section', lazy: workspace('AdminToolPage') }] },
    { element: <RequireAccess allow={(me) => me.role === 'student' || me.role === 'guest'} />, children: [
      { path: 'home', lazy: workspace('AttendeePage') }, { path: 'schedule', lazy: attendee('MySchedulePage') },
      { path: 'queues', lazy: attendee('QueuesPage') }, { path: 'wallet', lazy: pay('WalletPage') },
      { path: 'wallet/receipts/:id', lazy: pay('ReceiptPage') }, { path: 'pay/s/:code', lazy: pay('StallPage') }, { path: 'pay/o/:token', lazy: pay('ApprovePage') },
      { path: 'passes', lazy: passes('PassesPage') }, { path: 'passes/:id', lazy: passes('PassPage') },
      { path: 'pay', lazy: async () => ({ Component: (await import('../features/pay/Scan.tsx')).ScanPage }) },
    ] },
    { element: <RequireAccess allow={(me) => me.role === 'guest'} />, children: [
      { path: 'stay', lazy: attendee('StayPage') }, { path: 'tickets', lazy: tickets('TicketsPage') }, { path: 'groups/:id', lazy: tickets('GroupPage') },
      { path: 'join/:code', lazy: tickets('JoinPage') }, { path: 'invite/:token', lazy: tickets('InvitePage') },
    ] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('rooms.request')} />, children: [{ path: 'rooms', lazy: attendee('RoomsPage') }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('events.read')} />, children: [
      { path: 'events', lazy: events('EventsPage') }, { path: 'events/:id', lazy: events('EventPage') },
    ] },
    { element: <RequireAccess allow={isWorker} />, children: [{ path: 'work', lazy: work('WorkPage') }] },
    { element: <RequireAccess allow={(me) => me.permissions.includes('workflow.configure')} />, children: [
      { path: 'admin/workflows', lazy: async () => ({ Component: (await import('../features/work/SettingsPage.tsx')).WorkflowSettingsPage }) },
    ] },
    { element: <RequireAccess allow={() => true} />, children: [
      { path: 'work/:id', lazy: work('InstancePage') },
      { path: 'bulletin', lazy: async () => ({ Component: (await import('../features/attendee/Bulletin.tsx')).BulletinPage }) },
      { path: 'notifications', lazy: attendee('NotificationsPage') },
      { path: 'help', lazy: help('HelpPage') }, { path: 'help/queue', lazy: help('QueuePage') }, { path: 'help/:id', lazy: help('TicketPage') },
    ] },
    { element: <RequireAccess allow={(me, p) => me.departments.some((d) => d.key === p.key)} />, children: [
      { path: 'dept/:key', lazy: workspace('DepartmentPage') }, { path: 'dept/:key/:section', lazy: workspace('DepartmentPage') },
    ] },
    { element: <RequireAccess allow={(me, p) => me.clubs.some((c) => c.id === p.id)} />, children: [
      { path: 'club/:id', lazy: workspace('ClubPage') }, { path: 'club/:id/:section', lazy: workspace('ClubPage') },
    ] },
    { element: <RequireAccess allow={(me, p) => me.areas.some((a) => a.key === p.key)} />, children: [{ path: 'area/:key', lazy: workspace('AreaPage') }] },
    { element: <RequireAccess allow={(me) => !!me.vendor} />, children: [
      { path: 'vendor', lazy: workspace('VendorMenuPage') }, { path: 'vendor/orders', lazy: vendor('VendorOrdersPage') }, { path: 'vendor/day', lazy: vendor('VendorDayPage') },
      { path: 'vendor/pay', lazy: vendor('TakePaymentPage') }, { path: 'vendor/sales', lazy: vendor('SalesPage') }, { path: 'vendor/qr', lazy: vendor('StallCodePage') },
    ] },
    { element: <RequireAccess allow={(me) => me.role === 'guard'} />, children: [{ path: 'guard', lazy: async () => ({ Component: (await import('../features/passes/Guard.tsx')).GuardPage }) }] },
    { path: '*', Component: NotFoundPage },
  ],
}];
