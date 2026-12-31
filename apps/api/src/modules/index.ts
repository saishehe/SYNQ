import type { Route } from '../core/routes.ts';
import { accommodationRoutes } from './accommodation/routes.ts';
import { adminRoutes } from './admin/routes.ts';
import { attendeeRoutes } from './attendee/routes.ts';
import { commandRoutes } from './command/routes.ts';
import { commsRoutes } from './comms/routes.ts';
import { eventRoutes } from './events/routes.ts';
import { festRoutes } from './fest/routes.ts';
import { financeRoutes } from './finance/routes.ts';
import { gateRoutes } from './gates/routes.ts';
import { invitationRoutes } from './invitations/routes.ts';
import { mapRoutes } from './map/routes.ts';
import { passRoutes } from './passes/routes.ts';
import { paymentRoutes } from './payments/routes.ts';
import { resourceRoutes } from './resources/routes.ts';
import { scheduleRoutes } from './schedules/routes.ts';
import { spaceRoutes } from './spaces/routes.ts';
import { ticketRoutes } from './tickets/routes.ts';
import { walletRoutes } from './wallet/routes.ts';
import { authRoutes } from './auth/routes.ts';
import type { ModuleDeps } from './deps.ts';
import { vendorRoutes } from './vendor/routes.ts';
import { workflowRoutes } from './workflow/routes.ts';
import { workspaceRoutes } from './workspaces/routes.ts';

/** Every /api/v1 route apart from system health. */
export const allRoutes = (deps: ModuleDeps): Route[] =>
  [authRoutes, adminRoutes, vendorRoutes, workspaceRoutes, spaceRoutes, resourceRoutes, gateRoutes, scheduleRoutes,
    walletRoutes, paymentRoutes, financeRoutes, eventRoutes, attendeeRoutes, accommodationRoutes, commsRoutes, workflowRoutes,
    ticketRoutes, invitationRoutes, passRoutes, commandRoutes, festRoutes, mapRoutes].flatMap((module) => module(deps));
