# Accounts, Access Control and API

For: developers and reviewers. Describes what is built. Who holds each permission: [PERMISSIONS.md](PERMISSIONS.md). Every route with its input: [API.md](API.md).

## Account types

| Role | How the account is made |
|---|---|
| Student | Registers with a college-domain email and student ID |
| External guest | Registers |
| Vendor | Onboarded by Super Admin (or a delegate of the Vendors area) |
| Security guard | Created by Super Admin |
| Super Admin | `npm run admin:create` |

Department and club PORs are **not** separate accounts. They are students to whom Super Admin has given a membership. An account's role never changes.

Staff accounts and reset passwords are one-time: the person must choose a new one before doing anything else.

## Sessions

- Passwords: Argon2id (19 MiB, 2 passes).
- Access token: JWT, 15 minutes, held in memory by the browser.
- Refresh token: random, 7 days, `HttpOnly`, `SameSite=Strict` cookie, `Secure` in production. Only its hash is stored. Each works once; reuse ends every session descended from that sign-in.
- Every request reloads the account, session and permissions from the database, so logout, suspension and revocation apply at once.
- Sign-in: 10 failures per address and email in 15 minutes.

## How a request is authorised

Each route declares one policy in code. A route cannot be registered without one.

| Policy | Allows |
|---|---|
| `public` | Anyone (registration, sign-in, refresh, logout, and the published facts on the home page) |
| `self` | Any signed-in user, on their own account |
| `permission` | Holders of a platform-wide permission |
| `department` | Members holding the permission **in that department**, or Super Admin |
| `club` | Members holding the permission **in that club**, or Super Admin |
| `area` | The person or department delegated that area, or Super Admin |
| `vendor` | Vendor accounts, limited to the stall in their session |

Granting limits:

- Only Super Admin grants, changes or revokes department and club access. PostgreSQL also checks the grantor's role and that the member is a student.
- Each department has a fixed ceiling, enforced by a foreign key. A new member has nothing until permissions are ticked.
- Delegating an area (D7) adds its permissions to what that department may grant, or gives them to the person. Removing the delegation removes them. The auditorium and pro-show approval cannot be delegated.

## API (`/api/v1`)

Errors: `{ "error": { "code", "message", "fields?", "requestId" } }`. Send `Authorization: Bearer <accessToken>` except on public routes. Request bodies are defined in `packages/contracts/src/auth.ts`; unknown fields are rejected.

| Route | Policy |
|---|---|
| `POST /auth/register/student`, `/auth/register/guest`, `/auth/login`, `/auth/refresh`, `/auth/logout` | public |
| `GET /public/fest`: fest days, published events and performers, and prices once tickets are on sale | public |
| `GET /me`, `PATCH /me`, `POST /me/password` | self |
| `GET /admin/users`, `PATCH /admin/users/:id/status`, `POST /admin/users/:id/reset-password`, `POST /admin/guards` | `users.manage` |
| `GET, POST /admin/vendors`, `PATCH /admin/vendors/:id` | `vendors.manage` |
| `GET /admin/departments`, `GET, POST /admin/clubs` | `users.manage` |
| `GET, POST /admin/memberships`, `PUT /admin/memberships/:kind/:id/permissions`, `DELETE /admin/memberships/:kind/:id` | `users.manage` |
| `GET /admin/areas`, `PATCH /admin/areas/:id` | `areas.manage` |
| `GET /admin/audit` | `audit.read` |
| **Workflow:** `GET /workflow/tasks` | members of a department, club or area; only their own tasks and ones escalated to them |
| `POST /workflow/tasks/:id/decision`, `assign`, `start`; `GET .../people` | the owning team, holding the permission the step's record needs (for example `rooms.manage`); others get 404 |
| `GET /workflow/instances`, `/workflow/instances/:id` | whoever started it, and teams with a step in it |
| `POST /workflow/instances`, `.../cancel`; `PATCH /workflow/tasks/:id`; `GET, POST /workflow/templates`; `PUT /workflow/areas/:id/escalation` | `workflow.configure` (Super Admin) |
| `GET /command-centre/work`, `/command-centre/snapshot`, `/command-centre/search` | `command_centre.read` (Super Admin). Each part of the snapshot, each alert and each kind of search result also needs the permission for its own records, such as `finance.read` for money, and is left out without it |
| `GET /departments/:key/tasks` / `tickets` | department, `workflow.act` / `helpdesk.handle` |
| `GET /clubs/:id/events` / `tickets` | club, `events.propose` / `helpdesk.handle` |
| `GET /areas/:key/tickets` | area, `helpdesk.handle` |
| `GET /guard/assignments` | `scans.submit` |
| **Rooms:** `GET /spaces`, `/spaces/calendar`, `/reservations/mine`; `POST /reservations`, `/reservations/:id/release`; `GET, POST /reservations/:id/messages` | `rooms.request`; a booking's details and messages only for its requester, its team and the room's manager |
| `POST, PATCH /spaces`, `GET /reservations`, `POST /reservations/assign`, `/reservations/:id/decision` | `rooms.manage`; an auditorium also needs `auditorium.allocate` |
| **Equipment:** `GET /resources`, `/resource-requests/mine`, `/resource-requests/events`; `POST /resource-requests` | `resources.request`, for your own team |
| `POST, PATCH /resources`, `GET /resource-requests`, decisions, `/allocations/*`, incidents | `resources.manage` |
| `GET, POST, PUT, DELETE /departments/:key/schedule`, `/clubs/:id/schedule` | that department or club, `schedule.edit` |
| **Gates:** `GET /gates`, `/entry-windows`, `/entry-policies`, `/guard-assignments`, `/gate-activity` | `gates.read` |
| Changing gates, groups, fest days, windows | `gates.manage` |
| `POST /entry-policies`, `PUT /entry-rules` | `entry_policies.manage` (DOSH only, not Super Admin) |
| `GET /entry-rules` / `GET /scanner-devices`, `POST /scanner-devices/:id/revoke` | `gates.read` / `guards.assign` |
| **Passes:** `GET /me/passes`, `POST /me/passes/:id/activate` | `passes.own`: your own, your place in a group, and members without an account in a group you lead |
| `GET /guard/station`, `POST /guard/scanner`, `POST /guard/scans` | `scans.submit`; scanning also needs a registered phone and a current shift at that gate. Responses hold only the result, category, initials, day or show, and entry count |
| `POST /guard/list` | `scans.submit`, the guard's own registered phone, and a shift at that gate now or within two hours. Holds initials, never names |
| `POST /guard/scans/sync` | `scans.submit` and the phone that made the scans. Each scan must fall within that guard's shift at that gate |
| `GET /scan-conflicts`, `POST /scan-conflicts/:id/resolve` | `scan_conflicts.manage` (DOSH, Super Admin); a reason is required |
| `GET /passes`, `POST /passes/:id/revoke`, `/reinstate`, `PUT /passes/:id/scanner-groups`, `/signing-keys/*` | `passes.manage` (Super Admin) |
| **Tickets:** `GET /ticket-types`, `/me/tickets`, `POST /ticket-orders`, `.../pay`, `/me/tickets/:id/cancel` | `tickets.buy` (guests); only the buyer can pay or cancel |
| `/groups/*`, `GET /me/groups` | `tickets.buy`; only the leader sees members' names. A member can leave |
| `GET, POST /join/:code` | `tickets.buy`; joining needs the leader's approval |
| `GET /ticket-sales`, `PATCH /ticket-types/:key`, `POST /tickets/:id/refund` | `tickets.manage` (DoPE, Super Admin) |
| **Invitations:** `/invitations/*` | `invitations.manage` (Super Admin) |
| `GET, POST /invite/:token`, `GET /me/invitations` | `tickets.buy` (guests); the account's email must be the invited one |
| `GET /guards`, guard assignments / `POST /crowd-reports` | `guards.assign` / `crowd.report` |
| `GET /fest-days` | any signed-in user |
| **Wallet:** `GET /me/wallet` | `wallet.own` |
| `GET /wallet/lookup`, `GET, POST /refills` | `wallet.lookup`; posting also needs `refills.cash` or `refills.swd` |
| `/shifts/*`, `POST /refills/:id/resolve` | `refills.cash` |
| `GET /me/orders`, `/me/receipts/:id`, `/me/payments/:id` (what became of an approval) | `wallet.own`, own only |
| **Paying:** `GET /pay/stalls/:code`, `POST /pay/quotes`, `GET /pay/quotes/:token`, `POST /pay/quotes/:token/confirm` | `wallet.pay` (students and guests); always the signed-in person's own wallet |
| **Finance:** `GET /finance/reconciliation`, `/finance/transactions` | `finance.read` (grantable to DOSM) |
| `GET /refunds`, `POST /refunds/:id/decision`, `POST /refills/:id/reverse`, `/refills/:id/return` | `refunds.approve`; never on your own wallet or a refill you took |
| **Events:** `POST, PUT /clubs/:id/events`, submit, cancel | that club, `events.propose` |
| `/review/*` | `events.review`; editing is limited to DoRA's own events |
| `/proshows/*` / `PUT /proshows/:id/quota` | `proshows.manage` / `proshows.allocate` |
| `POST /proshows/:id/decision` | `events.manage` (Super Admin only) |
| `GET /events`, `/events/:id` | `events.read`, published only |
| `/me/schedule`, `/me/favourites`, `GET /queues` | `profile.own` |
| `POST, DELETE /events/:id/claim` | `proshows.claim` |
| **Vendor:** `/vendor/*` | vendor, own stall only. `/vendor/quotes` creates a payment code and moves no money. No response identifies an attendee |
| `GET /admin/vendors/:id/schedule` | `vendors.manage` |
| **Accommodation:** `/accommodation/*` | `accommodation.manage` |
| `GET /me/stay` | `accommodation.own`, own stay only |
| **Bulletin:** `GET /bulletins`, notifications | any signed-in user; department notices only to members |
| `POST /bulletins`, history, withdraw | `bulletin.publish`, own department; withdraw your own |
| `POST /emergency`, targets | `emergency.publish` |
| **Helpdesk:** `GET, POST /helpdesk/tickets` | `helpdesk.create`, own tickets |
| `GET /helpdesk/queue` | handlers; only tickets routed to them |
| `GET, PATCH /helpdesk/tickets/:id`, comments | the person who raised it or a handler; others get 404 |
| `POST, GET /attachments` | signed in; a file is readable by its uploader, the ticket's handlers, or as a visible event's poster |

Request bodies are in `packages/contracts/src/auth.ts`, `ops.ts` and `workflow.ts`. Changes are written to `audit_logs` in the same transaction (personal schedule and favourites are not audited).

## Live connections

Socket.IO accepts the access token at connection. The server alone chooses rooms (`user:`, `session:`, `dept:`, `club:`, `area:`, `vendor:`, `admin`, `members`). A permission change moves the socket out of rooms at once; logout or token expiry closes it. Without a token a socket can only ping.

Data changes are queued in the `outbox` table inside the same transaction, then sent as `changed` with a topic name only. Screens fetch the data again through the normal, checked API.

## Tests

`apps/api/test/auth.test.ts` holds a hand-written table of who may use every route and checks each of 13 test actors against it. A new route fails the test until it is added. It also covers escalation, revocation, sessions and isolation. `ops.test.ts` covers the feature rules, `entry.test.ts` covers ticket sales, refunds, groups, invitations, and forged, copied, expired, revoked, wrong-day, wrong-event, wrong-gate and repeated scans, `payments.test.ts` covers concurrent, repeated, short and interrupted payments, stall isolation, refunds and reconciliation, and `workflow.test.ts` covers the four workflows, dependencies, permissions, refusals, reassignment and escalation.
