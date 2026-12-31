# ATMOS: Technical Architecture and Implementation Roadmap

Status: **revision 2, 30 Dec 2026**. Decisions D1–D10 are confirmed and applied. The foundation is built: see [IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md).
Source: [PROJECT_SPEC.md](../PROJECT_SPEC.md). "§n" refers to a section of that file.

Contents: [Decisions](#a-confirmed-decisions) · [Spec problems](#b-problems-contradictions-and-gaps-in-the-spec) · [1 System](#1-system-architecture-and-project-structure) · [2 Database](#2-database) · [3 RBAC](#3-rbac) · [4 API](#4-api-contracts) · [5 Frontend](#5-frontend) · [6 Dependencies](#6-module-dependencies) · [7 Workflows](#7-cross-department-workflows) · [8 Wallet](#8-wallet-and-transaction-security) · [9 QR](#9-signed-qr-passes) · [10 Offline](#10-offline-pwa) · [11 Command Centre](#11-command-centre) · [12 Digital Twin](#12-digital-twin) · [13 Threats](#13-threat-model) · [14 Testing](#14-testing) · [15 Deployment](#15-deployment) · [16 Milestones](#16-milestones)

---

## A. Confirmed decisions

Full text is in the last section of [PROJECT_SPEC.md](../PROJECT_SPEC.md).

| # | Decision | Applied in |
|---|---|---|
| D1 | Attendee scans the vendor's QR and approves the exact amount | 2, 3, 4, 8, 13, 14 |
| D2 | Valid pass not on the offline list: reject, help counter, record | 9, 10, 14 |
| D3 | One pass per fest day; entry limits and re-entry as data | 2, 3, 9 |
| D4 | Rotating signed tokens; guards see category and initials only | 9, 13 |
| D5 | Guest wallets, cash refill only | 2, 3, 4, 8 |
| D6 | Silver, Gold and student claims | 2, 8a |
| D7 | Super Admin owns unassigned areas and can delegate | 2, 3, 7 |
| D8 | PostgreSQL 17 | [DATABASE_SETUP.md](DATABASE_SETUP.md) |
| D9 | One Node host with managed PostgreSQL | 15, [DEPLOYMENT.md](DEPLOYMENT.md) |
| D10 | Campus verified before the map is built | 12, [CAMPUS_VERIFICATION.md](CAMPUS_VERIFICATION.md) |

### Still open

| # | Question | Default if unanswered | Needed by |
|---|---|---|---|
| Q1 | Submission deadline | Full milestone order | Now: it decides what to cut |
| Q2 | Answered 31 Dec: 500 Silver at ₹500, 500 Gold at ₹1,000 | Off sale until DoPE or Super Admin starts sales | – |
| Q4 | Hosting provider | Provider-neutral setup | M9 |

---

## B. Problems, contradictions and gaps in the spec

### Contradictions

| Spec | Problem | Resolution |
|---|---|---|
| §2: "department accounts are provisioned" vs "assign an existing student" | Shared logins would ruin the audit trail | No shared accounts. A POR is a person with a membership and individual permissions, and switches workspace in the UI |
| §11: auditorium is Admin-only, but §10 gives DoPE "venue allocation" and §9 has DoRA resolving conflicts | Three owners | Others can *request* an auditorium. Only Super Admin can *allocate* one |
| §9: "approved events appear on the portal" vs §16, where venue, security and other steps come first | An event could go public without a venue | Approval and publication are separate. Publication requires all blocking tasks to be complete |
| §6: gate is embedded in the pass, but DOSH can change gates | Issued passes would become wrong | The QR carries the issued gate. The signed gate manifest is authoritative for changes |
| §6 originally asked attendees to save their QR image, but D4 replaces static codes | A saved image would expire | Attendees activate the pass in the app, which then works offline |
| §7: a cash refill can queue offline, but the student may not exist | Cash taken, credit fails | Failed refills go to a reconciliation queue and are never silently dropped |
| §17: "low vendor stock" vs §8, which only has available/unavailable | Nothing to measure | Optional quantity per menu item. The alert applies only where it is set |
| §17: no fabricated numbers vs demo seeds | Demo data could be mistaken for live data | `is_demo` flag on seeded activity and a visible "Demo data" badge |

### Technical limits

- **Two offline scanners cannot coordinate.** §6 already accepts this. Conflicts are detected after sync.
- **Offline revocation is only as fresh as the last download.** The guard screen shows the list's age.
- **Footfall is not occupancy.** Entry scans do not count exits. Crowd levels are labelled "estimated" or "reported".
- **iOS browsers lack Background Sync.** Sync runs on reconnect, on app open and from a button. Browsers can also evict stored data, so we request persistent storage and warn when records are unsynced.
- **Camera, service worker and geolocation need HTTPS** (localhost is exempt). Testing on phones needs a deployed or tunnelled URL.
- **Campus Wi-Fi shares IP addresses.** Rate limits must key on account and device as well as IP, or real users will be blocked.

### Missing requirements and proposed defaults

| Gap | Default |
|---|---|
| Refunds and cancellations | Compensating ledger entries. Vendor can request; DOSM approves |
| Cash accountability | Operator shifts with opening float, expected cash and counted cash |
| Lost guard or DOSM device | Device can be revoked. Unsynced records on it are lost, so cash refills also carry a receipt code |
| Verification and invitation emails | Mock outbox visible to Admin. No real email is sent |
| Guard onboarding | Admin creates guard accounts; DOSH assigns gates and shifts |
| Attendees without a working phone | Group leader can hold members' passes; otherwise the help counter (see 9) |
| Ticket and event capacity | Hard limits enforced in the database |
| Events past midnight | Store UTC, display IST, and use a "fest day" that rolls over at 06:00 |
| School groups with minors | Store member name only. The leader holds contact details |
| Data retention | Purge command for demo data; retention period to be set before any real use |
| Security layer on public map | Public sees gate names and hours only, never deployments |

---

## 1. System architecture and project structure

A **modular monolith**: one Express process with strict module boundaries. Wallet, passes and bookings need shared transactions, so microservices would add risk without benefit.

```mermaid
flowchart LR
  subgraph Clients
    W[Web portals]
    G[Guard PWA]
    T[Digital Twin chunk]
  end
  subgraph Node[Node.js / Express]
    MW[Auth, RBAC, validation, rate limits]
    MOD[Domain modules]
    WF[Workflow engine]
    JOB[Scheduler: reminders, escalation]
    RT[Socket.IO gateway]
    DISP[Outbox dispatcher]
  end
  PG[(PostgreSQL)]
  FS[(File storage)]
  W -->|REST| MW
  G -->|REST: manifest, sync| MW
  T -->|REST: layers| MW
  MW --> MOD --> PG
  MOD --> WF --> PG
  MOD --> FS
  JOB --> PG
  PG -->|outbox + NOTIFY| DISP --> RT
  RT <-->|rooms| W
```

**Outbox pattern:** a change and its event are written in the same transaction, then broadcast. Users never receive a notification for something that rolled back.

```text
ATMOS/
├── apps/
│   ├── api/src/
│   │   ├── core/            config, db, auth, rbac, audit, outbox, errors
│   │   ├── modules/         one folder per domain: routes, service, repo, policy, tests
│   │   ├── realtime/
│   │   └── jobs/
│   └── web/src/
│       ├── app/             router, providers, shells
│       ├── features/        one folder per domain
│       ├── twin/            lazy-loaded 3D
│       ├── offline/         IndexedDB, sync, verification
│       └── design/          tokens, components
├── packages/
│   ├── contracts/           Zod schemas, permission keys, socket events
│   ├── pass-crypto/         pass encoding and verification
│   └── campus-data/         buildings, paths, routing
├── db/migrations, db/seeds
├── tests/e2e
└── docs/
```

| Concern | Choice | Reason |
|---|---|---|
| Workspace | npm workspaces | npm is already installed |
| SQL | SQL migrations and Kysely | Typed queries, while keeping direct control of constraints and locks |
| Validation | Zod, shared by both sides | One contract; OpenAPI generated from it |
| Server state | TanStack Query | Caching, with sockets triggering invalidation |
| Frontend build | Vite, React Router, vite-plugin-pwa | Route splitting and service worker |
| IndexedDB | Dexie | Transactions and schema versions |
| Tests | Vitest, Supertest, Playwright | Unit, API against real PostgreSQL, browser |

---

## 2. Database

Conventions: UUID keys, `timestamptz`, money as `bigint` paise, status columns with CHECK constraints, soft cancellation instead of deletion for operational records.

### Tables

| Domain | Tables |
|---|---|
| Identity | users, sessions, roles, permissions, role_permissions, departments, department_permissions, department_memberships, membership_permissions, clubs, club_grantable_permissions, club_memberships, club_membership_permissions |
| Spaces | buildings, spaces, reservations, reservation_messages |
| Resources | resources, resource_requests, resource_allocations, resource_incidents |
| Events | events, event_requirements, event_schedule_items, performers, event_performers, personal_schedule_items, favourites |
| Ticketing | ticket_types, ticket_entitlements, proshow_allocations, proshow_claims, ticket_orders, tickets, group_bookings, group_members, guest_profiles, guest_invitations |
| Infrastructure | schema_migrations, area_permissions |
| Accommodation | accommodation_units, accommodation_allocations |
| Passes | signing_keys, fest_days, passes, pass_devices, entry_policies, entry_rules, pass_scanner_groups, gates, scanner_groups, entry_windows, scanner_devices, guard_assignments, gate_manifests, scan_records, scan_conflicts |
| Wallet | wallets, ledger_accounts, ledger_transactions, ledger_entries, refills, cash_shifts, idempotency_keys |
| Vendors | vendors, vendor_members, menu_items, payment_intents, payment_intent_items, orders, order_items, vendor_schedule_items, queue_reports |
| Workflow | workflow_templates, workflow_template_steps, workflow_template_dependencies, workflow_instances, workflow_tasks, workflow_task_dependencies |
| Communication | bulletins, notifications, helpdesk_tickets, ticket_comments, attachments |
| Operations | operational_areas, operational_area_escalations, operational_schedule_items, crowd_reports, alerts, audit_logs, outbox |

### ER diagram: core relationships

Every table and link as built, read from the database: [DATABASE.md](DATABASE.md).

```mermaid
erDiagram
  USERS ||--o{ DEPARTMENT_MEMBERSHIPS : holds
  DEPARTMENTS ||--o{ DEPARTMENT_MEMBERSHIPS : has
  DEPARTMENT_MEMBERSHIPS ||--o{ MEMBERSHIP_PERMISSIONS : grants
  PERMISSIONS ||--o{ MEMBERSHIP_PERMISSIONS : in
  USERS ||--o{ CLUB_MEMBERSHIPS : holds
  CLUBS ||--o{ CLUB_MEMBERSHIPS : has
  BUILDINGS ||--o{ SPACES : contains
  SPACES ||--o{ RESERVATIONS : booked_by
  EVENTS ||--o{ RESERVATIONS : needs
  RESOURCES ||--o{ RESOURCE_ALLOCATIONS : allocated
  RESERVATIONS |o--o{ RESOURCE_ALLOCATIONS : uses
  CLUBS |o--o{ EVENTS : proposes
  EVENTS ||--o{ PERSONAL_SCHEDULE_ITEMS : saved_as
  USERS ||--o{ PERSONAL_SCHEDULE_ITEMS : saves
  EVENTS ||--o{ ENTRY_WINDOWS : admits
  GATES ||--o{ ENTRY_WINDOWS : at
  TICKET_ORDERS ||--o{ TICKETS : contains
  GROUP_BOOKINGS ||--o{ GROUP_MEMBERS : has
  GROUP_BOOKINGS |o--o{ TICKET_ORDERS : pays_with
  TICKET_TYPES ||--|{ TICKET_ENTITLEMENTS : grants
  TICKET_TYPES ||--o{ TICKETS : typed
  TICKETS |o--o{ PASSES : yields
  EVENTS ||--o{ PROSHOW_CLAIMS : limits
  USERS ||--o{ PROSHOW_CLAIMS : claims
  PROSHOW_CLAIMS |o--o| PASSES : yields
  FEST_DAYS ||--o{ PASSES : valid_on
  ENTRY_POLICIES ||--o{ PASSES : governs
  PASSES ||--o{ PASS_DEVICES : activated_on
  PASSES ||--o{ PASS_SCANNER_GROUPS : limited_to
  SCANNER_GROUPS ||--o{ PASS_SCANNER_GROUPS : at
  DEPARTMENTS |o--o{ OPERATIONAL_AREAS : owns
  USERS ||--o{ PASSES : owns
  SIGNING_KEYS ||--o{ PASSES : signs
  PASSES ||--o{ SCAN_RECORDS : scanned
  SCANNER_DEVICES ||--o{ SCAN_RECORDS : records
  SCAN_RECORDS ||--o{ SCAN_CONFLICTS : flagged
  USERS ||--o| WALLETS : owns
  WALLETS ||--|| LEDGER_ACCOUNTS : backed_by
  LEDGER_TRANSACTIONS ||--|{ LEDGER_ENTRIES : balances
  LEDGER_ACCOUNTS ||--o{ LEDGER_ENTRIES : posts
  LEDGER_TRANSACTIONS |o--o| REFILLS : credits
  VENDORS ||--o{ MENU_ITEMS : sells
  VENDORS ||--o{ PAYMENT_INTENTS : quotes
  PAYMENT_INTENTS |o--o| ORDERS : becomes
  VENDORS ||--o{ ORDERS : receives
  ORDERS ||--|{ ORDER_ITEMS : contains
  ORDERS ||--|| LEDGER_TRANSACTIONS : paid_by
  WORKFLOW_TEMPLATES ||--o{ WORKFLOW_INSTANCES : starts
  WORKFLOW_INSTANCES ||--|{ WORKFLOW_TASKS : has
  DEPARTMENTS ||--o{ WORKFLOW_TASKS : assigned
  EVENTS |o--o{ WORKFLOW_INSTANCES : drives
```

### Invariants enforced by PostgreSQL

| Rule | Mechanism |
|---|---|
| No double booking | `EXCLUDE USING gist (space_id WITH =, during WITH &&) WHERE (status IN ('held','confirmed'))` |
| No over-allocation of resources | Lock the resource row, check peak overlapping quantity, insert, in one transaction |
| No negative wallet | `CHECK (balance >= 0)` plus a row lock |
| Ledger is immutable | Triggers reject UPDATE and DELETE; the app's DB role lacks those grants |
| Ledger balances | Deferred constraint trigger: entries in a transaction sum to zero |
| Scan synced once | `UNIQUE (scan_id)` |
| Financial action applied once | `UNIQUE (actor_id, operation, key)` with a request hash |
| Tickets and claims not oversold | Conditional update of the sold or claimed count with a CHECK against capacity |
| One day pass per ticket or registration per fest day | Partial unique index on (source, fest_day_id) for non-revoked passes |
| One claim per student per pro-show | Partial unique index on (user_id, event_id) for active claims |
| One active device per pass | Partial unique index on (pass_id) where the device is active |
| No unpaid orders | `orders.ledger_transaction_id NOT NULL UNIQUE`: an order exists only once paid |
| No SWD refill for guests | Trigger checks the wallet owner's type on insert |
| No ownerless area | `accountable_role` is required and defaults to Super Admin; a delegate is optional |
| Members stay within department limits | `membership_permissions` has a foreign key to `department_permissions` |
| Balance changes only through the ledger | Trigger updates it; the app role cannot write the column |

Rooms, auditoriums and grounds share the `spaces` table, so a single exclusion constraint covers every venue. Auditorium allocation has its own permission.

---

## 3. RBAC

Access requires **all** of: an active session, a permission, and a matching scope (own record, own department, club, vendor or gate). Memberships start with no permissions, and Admin grants them individually or from a preset. Permissions are read server-side on each request, so revocation is immediate; sockets for that user are also dropped.

Key: **M** manage · **A** approve · **R** read · **Q** request · **O** own records only · – none

| Capability | Admin | Student | Guest | Controlz | DOSH | DOSM | DoRA | DoPE | Club | Vendor | Guard |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Users and memberships | M | – | – | – | – | – | – | – | – | – | – |
| Operational area ownership | M | – | – | – | – | – | – | – | – | – | – |
| Own profile, pass, schedule | M | O | O | – | – | – | – | – | – | – | – |
| Academic rooms | M | Q | – | M/A | Q | Q | Q | Q | Q | – | – |
| Auditorium | M/A | – | – | – | Q | Q | Q | Q | Q | – | – |
| Resources | M | – | – | M/A | Q | Q | Q | Q | Q | – | – |
| Cultural events | M | R | R | R | R | R | M/A | R | O | – | – |
| Pro-shows | M | R | R | R | R | R | R | M | – | – | – |
| Claim pro-show pass | – | O | – | – | – | – | – | – | – | – | – |
| Pro-show claim limits | M | – | – | – | – | – | – | M | – | – | – |
| Entry limits and re-entry policy | R | – | – | – | M | – | – | R | – | – | – |
| Gates and guard shifts | M | – | – | – | M | – | – | Q | – | – | – |
| Own authorised gate | R | O | O | – | R | – | – | R | – | – | O |
| Submit scans | – | – | – | – | – | – | – | – | – | – | O |
| Scan conflicts | M | – | – | – | M | – | – | – | – | – | – |
| Wallet balance and history | R | O | O | – | – | R | – | – | – | – | – |
| Approve a vendor payment | – | O | O | – | – | – | – | – | – | – | – |
| Create a payment quote | – | – | – | – | – | – | – | – | – | O | – |
| SWD refill (student wallets only) | R | – | – | – | – | M | – | – | – | – | – |
| Cash refills | R | – | – | – | – | M | – | – | – | – | – |
| Refund approval | M | – | – | – | – | A | – | – | – | Q | – |
| Menu, orders, sales | R | – | – | – | – | – | – | – | – | O | – |
| Ticket types and prices | M | R | R | – | – | – | – | M | – | – | – |
| Accommodation | M | – | O | – | – | – | – | – | – | – | – |
| Bulletin publishing | M | R | R | M | M | M | M | M | – | – | – |
| Emergency alert | M | R | R | – | M | – | – | – | – | – | – |
| Helpdesk | M | O | O | routed | routed | routed | routed | routed | routed | O | – |
| Workflow tasks | M | – | – | own | own | own | own | own | own | – | – |
| Workflow templates | M | – | – | – | – | – | – | – | – | – | – |
| Command Centre, audit log | R | – | – | – | – | – | – | – | – | – | – |

A POR is also a student, so they keep their attendee rights in the attendee workspace. Super Admin owns every unassigned area (lost and found, registration, general help) and can delegate it (D7). Guard rows return only category, initials and scan data.

Department columns show the most a member can be granted, not what every member receives.

---

## 4. API contracts

This section is the original plan. The routes as built are in [API.md](API.md).

Base path `/api/v1`. JSON validated by Zod. Lists use cursor pagination. Errors: `{ "error": { "code", "message", "fields?", "requestId" } }`. **IK** = `Idempotency-Key` header required.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register/student`, `/auth/register/guest`, `/auth/login`, `/auth/refresh`, `/auth/logout`; `GET /me` |
| Admin | `GET /admin/users`; `POST /admin/vendors`, `/admin/guards`; `POST/PATCH/DELETE /admin/memberships`; `GET /admin/audit` |
| Events | `GET /events`; `POST /events`; `PATCH /events/:id`; `POST /events/:id/submit`, `/cancel`, `/publish` |
| Schedule | `GET /me/schedule`; `POST/DELETE /me/schedule/:eventId` (returns overlaps) |
| Spaces | `GET /spaces/availability`; `POST /reservations`; `POST /reservations/:id/approve`, `/reject`, `/release`; `GET/POST /reservations/:id/messages` |
| Resources | `GET /resources`; `POST /resource-requests`; `POST /resource-requests/:id/approve`; `POST /allocations/:id/return`, `/incident` |
| Tickets | `GET /ticket-types`; `POST /ticket-orders` **IK**; `POST /ticket-orders/:id/mock-pay` **IK**; `POST /groups`; `POST /groups/:id/members`; `POST /invitations`; `POST /invitations/:token/accept` |
| Pro-show claims | `GET /proshows/:id/claim-status`; `POST /proshows/:id/claims` **IK**; `DELETE /me/claims/:id` |
| Passes | `GET /me/passes`; `POST /me/passes/:id/activate` (registers the phone's public key); `POST /passes/:id/revoke`; `POST /passes/:id/reset-device` (help counter); `GET /pass-keys` |
| Entry policy | `GET /entry-policies`; `POST/PATCH /entry-policies/:id` |
| Areas | `GET /admin/areas`; `PATCH /admin/areas/:id/owner` |
| Gates | `GET/POST/PATCH /gates`, `/entry-windows`, `/guard-assignments`; `GET /scan-conflicts`; `POST /scan-conflicts/:id/resolve` |
| Scanner | `POST /scanner/devices`; `GET /scanner/manifest`; `POST /scanner/scans:sync` (batch, idempotent by scan ID) |
| Wallet | `GET /me/wallet`, `/me/wallet/transactions`; `POST /refills/cash` **IK**; `POST /refills/swd` **IK** (403 for guest wallets); `POST /refills:sync`; `POST /cash-shifts` |
| Vendor | `GET/POST/PATCH /vendor/menu`; `GET /vendor/orders`, `/vendor/analytics`; `POST /vendor/payment-intents` **IK**; `DELETE /vendor/payment-intents/:id`; `POST /vendor/queue-reports` |
| Payments | `GET /pay/stalls/:code`; `POST /pay/stalls/:code/intents` **IK**; `GET /pay/intents/:token`; `POST /pay/intents/:id/confirm` **IK** (body repeats the exact amount) |
| Orders | `GET /me/orders`; `POST /orders/:id/refund-request` |
| Workflow | `GET /workflows/:id`; `GET /tasks`; `POST /tasks/:id/start`, `/complete`, `/reject`; `GET/PUT /workflow-templates/:id` |
| Helpdesk | `GET/POST /tickets`; `PATCH /tickets/:id`; `POST /tickets/:id/comments`, `/attachments` |
| Bulletin | `GET/POST /bulletins`; `GET /notifications`; `POST /notifications/:id/read` |
| Operations | `GET /command-centre/snapshot`, `/command-centre/search`; `POST /crowd-reports`; `GET /twin/layers/:layer`, `/twin/buildings/:id` |

Vendor routes contain no vendor ID: the server takes it from the session. This removes a whole class of ID-tampering bugs. Vendor responses identify an order only by a short code.

**Socket rooms** are joined by the server, never on client request alone: `user:{id}`, `dept:{id}`, `club:{id}`, `vendor:{id}`, `gate:{id}`, `workflow:{id}`, `public`, `admin`. Socket messages carry an ID and type; the client fetches details over REST, so permissions are checked again.

---

## 5. Frontend

| Shell | Layout | Navigation |
|---|---|---|
| Public | Immersive landing | Events, Artists, Tickets, Campus, Sign in |
| Attendee and guest | Mobile-first, bottom bar | Home, Explore, Schedule, Pass, Wallet; more: Map, Bulletin, Help, Stay (guests) |
| Department and club | Side navigation, dense | Overview, Tasks, Calendar, module pages, Bulletin, Helpdesk |
| Vendor | Tablet-first | Payment QR, Orders, Menu, Schedule, Sales |
| Guard | Single full-screen view | Scanner, gate, result, connection, pending count |
| Admin | Command Centre | Live, People, Workflows, Auditorium, Vendors, Stay, Audit |

- Permissions decide which navigation appears, but this is for convenience only. The server enforces access.
- The guard app has its own entry bundle and contains no other portal's code.
- Shared pieces: calendar/timeline, status badge, data table, approval panel, connection indicator, QR scanner, chart wrapper.
- Visual direction: near-black neutral base, one signature accent, status colours reserved for meaning, tabular numerals for operational data, motion limited to state changes. `prefers-reduced-motion` respected and WCAG AA contrast targeted.

---

## 6. Module dependencies

```mermaid
flowchart TD
  F[Foundation: DB, auth, RBAC, audit, outbox] --> N[Notifications and sockets]
  F --> S[Spaces and resources]
  F --> P[Passes and gates]
  F --> L[Wallet ledger]
  N --> WF[Workflow engine]
  S --> WF
  WF --> E[Events: DoRA, clubs, DoPE]
  P --> K[Ticketing and guests]
  E --> K
  P --> O[Offline guard PWA]
  L --> V[Vendors and orders]
  L --> OR[Offline cash refills]
  E --> A[Attendee portal]
  L --> A
  P --> A
  N --> H[Bulletin and helpdesk]
  F --> C[Campus data and 2D map]
  C --> T[3D Digital Twin]
  O --> CR[Crowd and queues]
  V --> CR
  CR --> CC[Command Centre]
  T --> CC
  WF --> CC
```

---

## 7. Cross-department workflows

Templates are versioned. Starting a workflow copies the template, so later edits never alter work in progress.

- **Task states:** `blocked → ready → in_progress → completed`, or `rejected`, `cancelled`, `skipped`.
- A task becomes ready when all its dependencies are completed or skipped.
- Conditional steps use a fixed list of conditions (`needs_auditorium`, `needs_resources`, `is_pro_show`, `needs_wallet`), not user-written code.
- Tasks linked to a real record finish only when that record does. "Allocate room" completes when the reservation is confirmed, not when someone ticks a box.
- Approvals always need a person. A timeout escalates; it never approves.
- Every step resolves to an owner through `operational_areas`: delegated person, then department, then Super Admin. Overdue tasks escalate along the area's recorded path.
- A refusal needs a reason. The step says where work resumes; otherwise the workflow ends and resubmission starts a new round.
- Changing an approved event starts a new round, so every approval is given again.

**As built** (`apps/api/src/modules/workflow`):

| File | Role |
|---|---|
| `definitions.ts` | The built-in workflows, as data |
| `engine.ts` | Order, deadlines, refusal, assignment, escalation. Knows no department or workflow by name |
| `subjects.ts` | Reads each kind of record: which conditions hold, and whether it finishes a step |
| `actions.ts` | What a task button does: calls the same function as the department's own screen |

To add a workflow of manual steps, use the Workflows screen. To tie steps to a new kind of record, add a loader and a binding in `subjects.ts`, an action in `actions.ts`, a definition, and a migration that extends the allowed subject and binding names.

```mermaid
flowchart LR
  A[Club submits] --> B{DoRA review}
  B -->|reject| A
  B -->|approve| C[Controlz: room and resources]
  B -->|if auditorium| D[Admin: auditorium]
  B -.->|if it overlaps a pro-show| F[DoPE is told]
  C --> E[DOSH: security and gates]
  D --> E
  E --> H[DoRA publishes] --> I[Attendees notified]
```

Pro-show: DoPE plans → Super Admin approves → venue confirmed (Admin if auditorium), DOSM told if a wallet is needed → DOSH gates and security → DoPE sets eligibility → DoPE publishes.

Admin "configuration" means editing steps, departments, dependencies, deadlines and conditions in a form. A free-form drag-and-drop builder is out of scope.

---

## 8. Wallet and transaction security

Double-entry ledger. Accounts: each wallet, each vendor's payable, cash on hand, SWD receivable, ticket revenue. Money moves between accounts and is never simply created.

**Payment flow (D1): the attendee always starts and approves**

Two ways to begin, both by scanning the **vendor's** QR:

- **Stall QR** (fixed, printed): opens the stall's menu, and the attendee builds the order.
- **Order QR** (on the vendor's screen): the vendor enters items, and the QR opens that quote.

```mermaid
sequenceDiagram
  participant A as Attendee app
  participant S as Server
  participant V as Vendor screen
  V->>S: Create quote (items only)
  S-->>V: Order QR (random token, 5 min)
  A->>S: Open scanned token
  S-->>A: Verified stall name, items, exact amount
  A->>S: Confirm amount + idempotency key
  Note over S: One transaction: debit, order, ledger, event
  S-->>A: Paid, order code
  S-->>V: Paid, order code
```

1. The server prices the items and stores a `payment_intent`. **An intent moves no money and is not an order.**
2. The attendee sees the stall name, items and amount, then presses "Pay ₹X". Above a configurable amount (default ₹500) they re-enter their password.
3. In one transaction: claim the idempotency key → lock the intent → check it is unused, unexpired and the confirmed amount matches → recheck prices and availability → lock the wallet → check balance → post ledger entries → create the order → mark the intent used → write the outbox event.
4. The vendor hands over food only when **their own screen** shows Paid. The attendee's screen is not proof.

If a price changed, the payment fails and the attendee sees a new amount to approve. No endpoint lets a vendor debit a wallet, and an attendee's entry pass has no payment function.

**Guest wallets (D5):** the same ledger and payment code. SWD refills are refused by the API and by a database trigger.

| Failure | Behaviour |
|---|---|
| Double tap or network retry | Same idempotency key returns the original result |
| Same key, different body | 409 error |
| Two payments confirmed at once | Row lock serialises them; the second fails if funds are short |
| Connection lost after paying | Client looks up the order status before retrying |
| Offline | Payment controls disabled; the server also has no offline payment endpoint |
| Wrong refill | Compensating entry, never an edit |

**Offline cash refill:** recorded locally with a UUID, operator, shift and receipt code, and shown as *pending*. On sync it is credited exactly once. If the account is invalid it becomes *failed* and enters reconciliation, because physical cash was taken.

A scheduled check compares each wallet balance with the sum of its ledger entries and raises an alert on any mismatch.

**As built (migration 0010):** items are locked in ID order before the wallet, so orders that share items cannot deadlock. A refused payment is audited after the rollback, and the stall is told only that an attempt failed. Triggers allow a wallet to be debited only by its owner's purchase or a correction by someone else. Refunds reverse a whole order. Payouts to stalls are not modelled.

---

## 8a. Ticket rules

Rules are data (`ticket_types`, `ticket_entitlements`), not code. Confirmed by D6 and approved on 30 Dec 2026. Admin can edit the values in italics.

| | Silver | Gold | Student registration | Student pro-show claim |
|---|---|---|---|---|
| Who | External guests | External guests | Registered students | Registered students |
| Campus and general events | Yes | Yes | Yes | – |
| Pro-shows | No | Shows marked Gold-eligible by DoPE | No | The claimed show only |
| Passes issued | One per covered fest day | One per covered fest day, plus one per eligible show | One per fest day | One for that show |
| Quantity | *Set by Admin* | *Set by Admin, never above pro-show capacity* | Unlimited | *Set per show by DoPE* |
| Valid | *All fest days* | *All fest days* | All fest days | That show's entry window |
| Transferable | *No* | *No* | No | *No; can be released for others* |
| Refund | *Full until 48 hours before day 1, then none* | *Same* | – | – |
| Fest or show cancelled | *Full refund* | *Full if the fest is cancelled; Admin decides for one show* | – | Claim cancelled |
| Gates | Campus gates | Campus and assigned pro-show gates | Campus gates | The show's assigned gate |

- Pro-show capacity is divided into Gold and student allocations whose total cannot exceed the venue limit.
- Buying Gold reserves a place in each eligible show, so a Gold holder is never turned away because students claimed the seats.
- Cancelling a ticket revokes its passes and returns its quantity in the same transaction.
- Group and school bookings share one reference. Each approved member has their own ticket and passes, and one member can be cancelled without affecting others.

**As built (migration 0011):** each ticket has its own ledger entry, so one member can be refunded alone. Unpaid places are held for 10 minutes, one unpaid order per buyer. PostgreSQL counts sold tickets and Gold places itself. Prices are set by DoPE or Super Admin (`tickets.manage`). Invited guests to a show use the venue places left outside the Gold and student quotas.

---

## 9. Signed QR passes

### Two signatures

A rotating code must work when both phones are offline, so the server cannot sign each one. The design uses a chain:

1. **Pass certificate:** signed by the server (Ed25519) when the attendee activates the pass. It includes a public key created by the attendee's phone.
2. **Rotating token:** the phone signs the current time (ECDSA P-256) with its private key, which the browser stores as non-exportable. A new code appears every 15 seconds.

The guard needs only the server's **public** key: it proves the certificate, and the certificate proves the token.

QR format: `ATM1.<certificate>.<server signature>.<issued time>.<device signature>`, about 350 characters. Scan speed is to be tested on real phones early in M3.

| Certificate field | Meaning |
|---|---|
| `k` | Server key version |
| `p`, `r` | Random pass ID and revision |
| `c` | Category |
| `d`, `e` | Fest day; campus or event scope |
| `g`, `s` | Issued gate and scanner group |
| `n`, `x` | Valid from and expiry |
| `u` | Phone's public key |

It contains no name, initials, email, phone or student ID. Initials come from the guard's downloaded list.

### Pass and entry rules (D3)

| Table | Holds |
|---|---|
| `fest_days` | Date, start and end (rolls over at 06:00 IST) |
| `passes` | Owner, source, fest day, event scope, category, revision, status |
| `entry_policies` | Maximum entries (default 1), re-entry allowed, minimum gap, set by DOSH |
| `pass_scanner_groups` | Gates a single pass is limited to, if any |

Re-entry is off unless DOSH sets it. A repeated scan is judged by the policy, and the count uses accepted entries only. While offline, the count covers that device only.

### Guard scan order

1. Read the format and server key version.
2. Verify the server signature, then the phone signature.
3. Check token age: at most 45 seconds, plus a 15-second clock allowance.
4. Check pass dates, fest day and event.
5. Check the pass list's own signature and age, then find the pass. **Not found, or a newer revision than listed: reject, "Go to help counter" (D2).**
6. Check revocation, gate and scanner group.
7. Apply the entry policy.
8. Save the result, including rejections, **then** show it with category and initials.

When online, the server also checks the scan, which prevents duplicates across connected devices.

**List contents:** pass ID, revision, status, category, initials, gate, entry window and policy. The server signs the list per gate, scanner group and day.

**Keys:** the server's private key exists only as an environment secret. New keys sign new passes, and old public keys stay trusted until their passes expire.

### As built (migration 0011)

- `pass_entitlements`, a database view, is the single definition of who may have which pass. Issuing and scanning both read it, so a refund or suspension counts at the next scan.
- The certificate carries key version, pass ID, revision, category, day, event, validity and the phone's key. **Gates are not in it:** the server judges them from entry windows, gate categories and `pass_scanner_groups`, which replaced `pass_gate_permissions`. Changing a gate therefore needs no new pass.
- The server judges every scan and records it, refused or not. Without a connection, the phone applies the same rules to a downloaded list (section 10).
- `entry_rules` says which policy applies to which passes. No rule means one entry. Any two entries on a pass are at least 60 seconds apart, the lifetime of one code, so a copied code cannot be the second entry.

### Remaining limits

- A screenshot or live video can be used by someone else for up to about one minute.
- Two disconnected devices can both accept the same pass. This is detected after sync, not prevented.
- Wrong phone clocks cause false rejections. Both apps measure their offset from the server while online and warn if it is large.
- The certificate must be downloaded once while online. The app prompts for this before the fest.

### Phones that are lost, dead or absent (approved)

- **Changed phone:** activating a new one raises the revision and disables the old one. Offline guards need a refreshed list before accepting it; until then, use the help counter.
- **Group members without phones:** the approved group leader's phone can hold that member's individual pass, shown one at a time.
- **Dead phone:** the online help counter checks the person and records a manual entry with a reason. No printed static QR is issued, since that would undo D4.

---

## 10. Offline PWA

| IndexedDB store | Contents |
|---|---|
| `manifest`, `manifestPasses` | Signed list and public keys |
| `scans` | Scan ID, pass, window, result (including "not on list" rejections), device time, sync state |
| `myPasses` | Attendee's own passes and non-exportable device key |
| `refillQueue` | Cash refills (DOSM devices only) |
| `campus` | Buildings, paths, labels |
| `meta` | Device ID, clock offset, last sync |

**Sync:** batches of up to 100 → server handles each record separately → returns `created`, `duplicate` or `rejected` per ID → client marks only acknowledged records. Retries use backoff, and one bad record cannot block the rest.

**Conflicts:** if accepted scans across devices exceed the pass's entry limit, the server keeps both scans, creates one `scan_conflict` and alerts DOSH and Admin.

**Offline sign-in:** guards sign in online, then hold a device lease (default 12 hours). Revoking a device takes effect when it next connects.

**Caching:** app shell precached; public events and campus data cached; wallet, admin and personal API responses are never cached by the service worker. Logging out clears personal data but is blocked with a warning while records are unsynced.

**States shown:** Online · Offline · X waiting to sync · Syncing · Sync completed · Sync failed.

The mandatory ten-step test in §20 is automated in Playwright with two browser contexts acting as two devices. It still has to be repeated by hand on phones.

### As built (migration 0012)

| Part | Where |
|---|---|
| Service worker | `apps/web/sw.js`; the build writes in its file list and version (`apps/web/pwa.ts`). Stores only the app's own files. A new version waits until the user presses **Update now** |
| Rules on the phone | `judgeByList` in `packages/contracts/src/gate.ts`. A test runs the same codes through it and the server and compares the answers |
| Guard's storage | IndexedDB `atmos-gate`: `lists`, `scans`. Reading earlier scans, deciding and saving are one database step, so two reads at once cannot both use the last entry |
| Refill queue, pass key | IndexedDB `atmos-counter`, `atmos-pass` |
| Attendee's passes, last sign-in | `localStorage`. The certificate is useless without that phone's key, which cannot be exported |

- **Server first.** The phone asks the server and waits up to 4 seconds (2 on a weak connection), then decides alone. Both use the same scan ID, so a late answer is not counted twice. If the server had refused and the phone admitted, the entry is flagged.
- **The list** is signed and versioned per scanner group and day, and made for one phone. It holds pass ID, revision, initials, state, limits and entries made at other phones. No names or contact details. 5,000 passes are about 300 KB; 20,000 are about 1.2 MB.
- **Sync** sends 50 scans at a time. The server verifies each code again for the time it was scanned, and checks the phone, shift and list. An admission it cannot verify is rejected, so a phone cannot invent entries. Refusals are kept with the phone's own reason.
- **Flags:** `duplicate` (too many entries, or too close together), `withdrawn` (pass revoked before the scan), `overruled` (server had refused). Sending a scan again never creates a second flag.
- **Clocks:** both phones correct for the server's time. Offline the correction is as old as the last connection. A clock moved behind the list's own time makes the list unusable.
- **No replay:** requests made without a connection fail at once. The data library's default, holding changes and sending them later, is switched off because one could be a payment.
- **Offline sign-in** shows the last person's screens for up to three days. It grants nothing: every request is still checked by the server.
- **Different from the plan:** batches of 50, not 100. Campus data and public events are not cached yet.

---

## 11. Command Centre

As built. The map waits for confirmed building positions (D10).

- **One request** (`GET /command-centre/snapshot`) reads every figure inside one read-only transaction, so figures in different parts always agree. It returns totals only: no names, contact details or single balances.
- **Live updates:** the server tells the screen that something changed, and the screen asks again, at most every 2 seconds. It also asks on reconnect, and every 30 seconds for what changes with the clock alone.
- **Permissions:** besides `command_centre.read`, each part needs the permission that guards its own records and is left out without it.
- **Demo records** are found through their owner: a wallet by its holder, an order by its payer or stall, a scan by its gate or pass holder. They are counted in every part and can be left out.
- **Days and hours** are campus time. Periods without activity are shown as zero.
- **Speed**, measured on a laptop with 8,000 people, 48,000 wallet transactions and 80,000 scans: about 85 ms for a day, 205 ms for the whole fest. No summary tables are needed.

| Alert | Opens when | Closes |
|---|---|---|
| Gate congestion | Scans over 5 minutes reach the gate's limit, or the latest crowd report in 30 minutes is high | When neither holds |
| Room conflict | A room request overlaps another request or a booking | When it is decided |
| Resource shortage | Available equipment is at or below its threshold (if one is set), or an item is overdue | When restored or returned |
| Low vendor stock | A tracked item on sale is at or below its threshold, or sold out | When restocked or taken off sale |
| Failed transactions | A cash refill has not reached a wallet, or 5 stall payments are refused in 15 minutes for reasons other than a low balance | When credited or returned, or after the 15 minutes |
| QR conflict | An offline scan clashes | When reviewed |
| Overdue task | Its deadline passes; escalates once per level | When done |
| Ledger mismatch | Two records of the same money differ | When they agree |

The first five are checked every 10 seconds.

---

## 12. Digital Twin

### Campus data: what is available

Source: OpenStreetMap, 30 Dec 2026. The team confirmed the names, layout, services and paths on 31 Dec 2026; floor counts, gate names and accessibility are still open. Answers: [CAMPUS_VERIFICATION.md](CAMPUS_VERIFICATION.md).

| Finding | Consequence |
|---|---|
| 74 building outlines inside the mapped campus boundary, 21 of them named | Shapes and relative positions are available as evidence |
| 262 road and path segments within 1.1 km, some off campus | Walking routes are possible once confirmed |
| Named: Auditorium, Library, LTC Lobby, Central Workshop, Medical Center, Student Activity Center, Dining Halls 1 and 2, several Bhavans, sports grounds, food outlets | These can be labelled with a source |
| Only 4 buildings and 4 of the block labels have floor counts | Others use one uniform placeholder height, marked unverified, until confirmed |
| Eleven academic block labels (Block-A to K) inside two outlines, and six hostel labels inside two more; which part is which is unknown | **Covered by the checklist** |
| 2 gates, both unnamed. No washrooms, ramps, lifts, step-free routes or links between buildings are mapped | **Covered by the checklist** |

Each place has a row in `buildings` with who confirmed it and when. Buildings without a name are drawn darker, say so when opened, and are left out of search. A floor count appears only where the map has one, marked "not confirmed".

Label shown in the interface: *"Schematic model. Building heights are not confirmed."* OpenStreetMap attribution is required by its licence. Names are never guessed. Room lists will be demo data until a real list is supplied.

### Rendering

- A build script turns map data into a versioned `campus.json` in local metres. The 3D view, 2D map and routing all use this file, so they cannot disagree.
- React Three Fiber scene: extruded footprints, merged static geometry, edge lines, one shadow light worked out once. No trees or lamps: their positions are not known.
- Style: dark architectural model at dusk. Buildings are matte; light is used only for selection, live events and data layers.
- Recognition comes from the real layout, paths and grounds. No building has invented detail.
- Camera: orbit, pan and zoom with limits; smooth fly-to on selection; touch gestures.

| Layer | Public | Restricted |
|---|---|---|
| Events, Food | Everyone | – |
| Crowd | Level and "reported/estimated" label | Counts: DOSH, Admin |
| Security | Gate name and hours; own gate | Deployments: DOSH, Admin |
| Accommodation | Own allocation only | All: DOSH, Admin |
| Rooms, Resources | – | Controlz, Admin |

The server returns only permitted layer data. The client never receives and hides restricted data.

**Kept routes:** DOSH reserves a walking route for chosen pass types and times. Others are led around it, and told when no way is left. The map cannot stop anyone, so guards are still needed.

**Routing:** shortest path over confirmed walking paths, computed on the device, so it works offline. Without GPS, the user picks a starting place. Location never leaves the device.

**Performance targets:** 3D code only loads when opened; under 150 draw calls; 60 fps on this Mac; 30 fps on a mid-range phone; rendering pauses when idle. Weak devices, missing WebGL or data-saver mode get the interactive 2D map with the same panels and layers.

---

## 13. Threat model

What was built, how it was checked and what remains open: [SECURITY_AND_FAILURES.md](SECURITY_AND_FAILURES.md).

| Threat | Mitigation | Remaining risk |
|---|---|---|
| Forged or altered pass | Ed25519 signature | Private key theft; handled by rotation |
| Shared screenshot | Token expires within about a minute, entry limit, initials | Works if used within that window before the owner enters |
| Copied pass data | Non-exportable key held by the phone's browser | A fully compromised phone |
| Same pass at two offline gates | Gate binding, later detection | Cannot be prevented offline |
| Stolen guard phone | Public key only, device revocation, no personal data | List of pass IDs is exposed until lease ends |
| False scan uploads | Device credentials, assignment check, server re-verifies signature | A malicious authorised guard |
| Vendor overcharging | Only the attendee can start and confirm a payment; server sets the price | Attendee confirms without reading |
| Vendor reads other vendors' data | Vendor taken from session; isolation tests on every route | – |
| Payment replay or race | Idempotency, row locks, single-use intents | – |
| Fake vendor QR placed over a real one | App shows server-verified stall name; codes only work inside ATMOS | Attendee ignores the name |
| Dishonest refill operator | Shifts, limits, receipts, audit | Collusion needs manual reconciliation |
| Privilege escalation | Only Admin grants; server checks; audit | Admin account compromise |
| Session theft | 15-minute access token in memory; rotating HttpOnly, Secure, SameSite refresh cookie; reuse detection | – |
| CSRF | Bearer token on API calls; origin check on refresh | – |
| XSS | React escaping, strict CSP, plain-text user content | – |
| SQL injection | Parameterised queries only | – |
| Malicious upload | Type read from the bytes, size limit, random names, authorised download | – |
| Password guessing | Argon2id; limits per account and IP | – |
| Socket data leaks | Server-assigned rooms; ID-only messages | – |
| Audit tampering | Append-only table with restricted grants | Database owner |

---

## 14. Testing

Database tests run against real PostgreSQL, because locks and exclusion constraints cannot be tested with mocks.

| Area | Must prove |
|---|---|
| Permissions | Generated test: every route against every role, plus wrong-scope access. A route without a declared policy fails the build |
| Wallet | 50 parallel charges on a balance that covers 10: exactly 10 succeed and the ledger balances |
| Idempotency | Same request 20 times in parallel produces one effect |
| Bookings | Parallel overlapping requests: one succeeds; back-to-back slots both succeed |
| Resources | Parallel requests never exceed inventory |
| QR | Altered, expired, revoked, wrong-day, wrong-gate, unknown-key and unlisted passes are rejected; a screenshot fails after expiry; unlisted rejections are recorded and synced |
| Entry policy | Default second entry rejected; configured re-entry accepted up to its limit; the next day's pass works |
| Payment approval | No vendor route can debit a wallet; a changed price or amount fails; an order never exists without its debit |
| Tickets | Silver is refused at pro-shows; Gold is accepted; parallel student claims never exceed the limit |
| Guest wallet | Cash refill works; SWD refill is refused by both API and database |
| Offline | The full ten-step §20 test |
| Area ownership | Removing a delegate returns the area to Super Admin |
| Vendor isolation | Vendor A cannot read or change vendor B; no personal fields in any vendor response |
| Workflow | Only valid transitions; dependencies respected; no automatic approval |
| Sockets | Users receive nothing from rooms they do not belong to; revocation disconnects |
| End to end | Club event to publication; pro-show; purchase; group booking; refill to payment |

Also: accessibility checks on main screens, mobile and desktop screenshots, and a load test of scan sync and payments.

---

## 15. Deployment

```mermaid
flowchart LR
  U[Browsers] -->|HTTPS / WSS| H[Node host: API, sockets, static web]
  H --> DB[(Managed PostgreSQL)]
  H --> ST[(Persistent file storage)]
  SEC[Secrets: JWT, signing key] --> H
```

Confirmed target (D9). Runbook: [DEPLOYMENT.md](DEPLOYMENT.md). Local database: [DATABASE_SETUP.md](DATABASE_SETUP.md).

- One origin serves the web app, API and sockets. This avoids cross-site cookie problems.
- The host must support long-running processes and WebSockets, so purely serverless hosting is unsuitable.
- Release: checks → build → migrations → deploy → health check. Migrations are forward-only and compatible with the previous version.
- Nightly database backup, with one restore rehearsed before the fest.
- Structured logs with request IDs; no tokens or personal data in logs.
- One instance is the starting point. Multiple instances later need the Socket.IO PostgreSQL adapter and a lock around scheduled jobs.
- Fest-day fallback: guards continue offline; DOSM queues cash refills; vendor payments stop, so stalls need an agreed manual procedure.

---

## 16. Milestones

Each milestone ends with a working demo, passing tests and an update to `IMPLEMENTATION_STATUS.md` and the AI development log.

| # | Milestone | Deliverables | Acceptance criteria |
|---|---|---|---|
| M0 | Foundation | Workspace, database, migrations, auth, RBAC, audit, outbox, sockets, design system, shells, 11 demo accounts | Every demo account reaches its own shell; route-policy test passes; a revoked member loses access immediately |
| M1 | Rooms, resources, workflow | Controlz dashboard, auditorium, workflow engine and tracker, notifications | Parallel booking test passes; a task completes only with its real record |
| M2 | Events | Club, DoRA and DoPE dashboards, calendars, attendee discovery and schedule | Club event goes from submission to publication across departments; overlaps flagged |
| M3 | Passes and offline gates | Day passes, rotating tokens, entry policies, signing, manifests, DOSH dashboard, guard PWA, sync, conflicts | The ten-step offline test passes, automated and on a phone; a screenshot fails after expiry; re-entry follows policy |
| M4 | Wallet and vendors | Ledger, student and guest wallets, refills, shifts, menus, orders, payment, analytics | Double-spend, idempotency, attendee-approval and vendor isolation tests pass |
| M5 | Guests and ticketing | Silver/Gold entitlements, student pro-show claims, groups, schools, invitations, accommodation | A group booking gives each member separate day passes that scan at the gate; Silver is refused at a pro-show |
| M6 | Campus and Digital Twin | **Starts only after sections 1–4 of the campus checklist are signed off.** Campus data, 2D map, routing, 3D scene, layers, panels | Performance targets met; layers respect permissions; 2D fallback works |
| M7 | Communication and crowds | Bulletin, helpdesk, crowd reports, queues | Tickets route correctly; urgent alerts arrive live; estimates are labelled |
| M8 | Command Centre | Live metrics, map, alerts, analytics | Every number matches a direct database query; updates arrive live |
| M9 | Hardening and delivery | Landing page polish, accessibility, load test, deployment, all §27 documents, screenshots | Fresh-clone setup works from the README alone; full test suite passes |

**If time is short,** protect this demo path: M0 → M1 → M2 → M3 → M4, a focused M6 (events, rooms and security layers) and a focused M8. Cut first: school-group extras, waiting-time estimates, the workflow template editor, venue usage history and advanced analytics.

### Main delivery risks

| Risk | Response |
|---|---|
| Scope: around 60 tables and 11 roles | Finish one complete flow at a time, not many half-built screens |
| Twin consumes the schedule | 2D map ships first and is already useful |
| Offline bugs found late | Built in M3, tested on a real phone then |
| Campus facts are wrong | [CAMPUS_VERIFICATION.md](CAMPUS_VERIFICATION.md) is ready; M6 is blocked until it is signed off |

### Needed from you for the final submission

The spec asks for AI chat links in the README. I can maintain the log of tools and prompts, but you will need to supply any shareable links.
