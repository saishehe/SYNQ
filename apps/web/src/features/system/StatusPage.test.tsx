import type { Me } from '@atmos/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../app/router.tsx';
import { workspaceAt, workspacesFor } from '../../app/workspaces.ts';
import { statusRows } from './StatusPage.tsx';

vi.mock('../../lib/realtime.ts', () => ({ useLiveState: () => 'offline', ping: vi.fn(), reconnect: vi.fn(), onAccessChange: () => () => {} }));
// Signed out
vi.mock('../../lib/api.ts', () => ({ refreshSession: async () => null, request: vi.fn(), get: vi.fn(), setToken: vi.fn(), ApiError: Error }));
afterEach(cleanup);

const up = (pending: number) => ({
  api: 'up', time: '2026-12-30T00:00:00Z', database: { state: 'up', latencyMs: 2, migrations: { applied: 6, pending } },
} as const);
const states = (...args: Parameters<typeof statusRows>) => statusRows(...args).map((r) => r.state);

describe('status rows', () => {
  it('reports a healthy system', () =>
    expect(states(up(0), false, 'online', 3)).toEqual(['Working', 'Connected', 'Up to date', 'Connected']));
  it('flags pending migrations', () => expect(states(up(2), false, 'online')[2]).toBe('Out of date'));
  it('does not claim anything about the database when the server is unreachable', () =>
    expect(states(undefined, true, 'offline')).toEqual(['Unreachable', 'Unknown', 'Unknown', 'Disconnected']));
  it('distinguishes a database outage from a server outage', () =>
    expect(states({ ...up(0), database: { state: 'down' } }, false, 'online')).toEqual(['Working', 'Unavailable', 'Unknown', 'Connected']));
});

describe('app shell', () => {
  const show = (path: string) => render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>);
  it('shows the home page and connection state', async () => {
    show('/');
    expect(await screen.findByRole('heading', { name: 'ATMOS' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Offline');
  });
  it('shows a not-found page', async () => {
    show('/nowhere');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});

describe('navigation', () => {
  const me = (over: Partial<Me>): Me => ({ id: '1', email: 'a@b.example', fullName: 'A B', initials: 'AB', phone: null, studentId: null,
    role: 'student', mustChangePassword: false, permissions: [], departments: [], clubs: [], areas: [], vendor: null, ...over });
  const labels = (m: Me) => workspacesFor(m).map((w) => w.label);

  it('shows a plain student only the attendee workspace', () => expect(labels(me({}))).toEqual(['My fest']));
  it('adds a workspace per membership', () =>
    expect(labels(me({ departments: [{ id: 'd', key: 'dosm', name: 'DOSM', permissions: [] }] }))).toEqual(['DOSM', 'My fest']));
  it('gives a delegate only the admin screens they may use', () => {
    const [admin] = workspacesFor(me({ permissions: ['vendors.manage'] }));
    expect(admin!.nav.map((n) => n.label)).toEqual(['Vendors']);
  });
  it('keeps a vendor on vendor screens', () => {
    const list = workspacesFor(me({ role: 'vendor', vendor: { name: 'Stall', stallCode: 'S1' } }));
    expect(list.map((w) => w.id)).toEqual(['vendor']);
    expect(workspaceAt(list, '/vendor/orders')?.id).toBe('vendor');
  });
});

describe('signed out', () => {
  it('is sent to sign in from a protected page', async () => {
    render(<QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/people'] })} />
    </QueryClientProvider>);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });
});
