import { searchQuery, snapshotQuery } from '@atmos/contracts';
import { route, type Route } from '../../core/routes.ts';
import type { ModuleDeps } from '../deps.ts';
import { searchRecords } from './search.ts';
import { readSnapshot } from './snapshot.ts';

export function commandRoutes({ db }: ModuleDeps): Route[] {
  const oversee = { kind: 'permission', permission: 'command_centre.read' } as const;
  return [
    route({
      method: 'get', path: '/command-centre/snapshot', policy: oversee, query: snapshotQuery,
      handler: ({ principal, query }) => readSnapshot(db, principal, query),
    }),
    route({
      method: 'get', path: '/command-centre/search', policy: oversee, query: searchQuery,
      handler: ({ principal, query }) => searchRecords(db, principal, query.q),
    }),
  ];
}
