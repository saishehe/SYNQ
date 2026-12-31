# ATMOS — BITS PILANI HYDERABAD CAMPUS
## Unified Fest Management & Operations Platform

> **Amended 30 Dec 2026.** Decisions D1–D10 are recorded in the last section, and the affected sections are marked *(amended Dn)*. Where anything conflicts, the decisions win.

Build a complete, visually exceptional, technically robust, multi-role web platform for ATMOS, the annual fest of BITS Pilani Hyderabad Campus.

ATMOS should function as the central operating system of the entire fest, managing students, guests, departments, clubs, vendors, security, room allocations, auditorium bookings, ticketing, wallets, events and campus navigation.

This must be a functional full-stack application, not merely a collection of UI mockups.

# 1. TECH STACK

Strictly use PERN:

- PostgreSQL 17: Database *(amended D8)*
- Express.js: Backend
- React.js: Frontend
- Node.js: Runtime

Use:
- TypeScript throughout.
- Tailwind CSS.
- Socket.IO for real-time communication.
- JWT-based authentication with secure session management.
- Backend-enforced RBAC and granular permissions.
- IndexedDB for offline functionality.
- PWA with service workers.
- PostgreSQL transactions for bookings, wallets and payments.
- Asymmetric cryptography for digitally signed QR passes.

Additional open-source libraries are allowed, but do not replace the PERN stack.

Use mock payment flows only. No real payment gateway or real personal data.

# 2. AUTHENTICATION AND ROLE MANAGEMENT

Create separate interfaces and permission configurations for:

1. Super Admin
2. Students / Attendees
3. Department PORs
4. Cultural Club PORs
5. Vendors
6. External Guests
7. Security Guards

Registration:
- Students register themselves.
- External guests register or book tickets.
- Vendors are onboarded by Admin.
- Department and club accounts are provisioned by Admin.

Only Super Admin can grant a specific individual access to a department or club account.

Admin must be able to:
- Select an existing registered student.
- Assign them to a department or club.
- Assign specific permissions.
- Revoke access.
- View all assigned personnel.

Do not give every POR identical permissions.

For example, Controlz must not access DOSM's wallet operations, and vendors must not access attendee personal information.

Implement granular role-based permissions, enforced on the backend for every protected API and real-time channel.

Maintain an audit log of sensitive operations.

# 3. STUDENT / ATTENDEE PORTAL

Build a beautiful attendee dashboard.

Include:
- Personal profile.
- ATMOS digital QR passes: one per fest day, shown as a rotating code *(amended D3, D4)*.
- Wallet balance.
- Transaction history.
- Event discovery.
- Personal event schedule.
- Pro-show eligibility.
- Ticket information.
- Campus map.
- Notifications.
- Digital fest bulletin.
- Helpdesk.

Students should be able to explore events, performances and pro-shows and add them to their personal schedule.

Schedule features:
- Calendar and timeline views.
- Event timings and venues.
- Automatic overlap detection.
- Reminders for upcoming events.
- Notifications about schedule changes.
- Favourite clubs and events.

Adding an event to the schedule must not automatically reserve a seat or grant entry.

# 4. CONTROLZ — ROOM AND RESOURCE MANAGEMENT

Create a dedicated Controlz dashboard.

## Room management

Controlz PORs should have access to all academic block rooms.

They should be able to:
- See every room.
- View room availability.
- See which rooms are currently occupied.
- See who or which team is using each room.
- View booking time slots.
- View upcoming reservations.
- Approve and reject room requests.
- Assign and release rooms.
- Communicate with requesting teams.

Students, clubs and departments should have a room request interface.

A request should contain:
- Purpose.
- Date.
- Start and end time.
- Expected headcount.
- Equipment requirements.
- Requesting team.

Implement a visual room availability calendar, colour-coded room status and automatic double-booking prevention.

Use PostgreSQL-level conflict prevention and transactions.

## Resource management

Add a complete Resource Management module to the Controlz dashboard.

Controlz should be able to manage:
- Projectors.
- Microphones.
- Speakers.
- Chairs.
- Tables.
- Extension boards.
- Cables.
- Other fest equipment.

Features:
- Resource inventory.
- Available and allocated quantities.
- Resource request and approval.
- Allocation to a specific event, room or department.
- Expected return time.
- Return confirmation.
- Damaged or missing resource reporting.
- Allocation history.
- Low-stock and overdue alerts.

Allow departments and clubs to request resources from Controlz.

Prevent allocation beyond available inventory.

# 5. DOSH — GATE REGISTRATION AND SECURITY

Create a separate DOSH dashboard.

DOSH manages:
- Gate configurations.
- Pro-show entry points.
- Student and non-student access categories.
- Guest and performer access.
- Security guard assignments.
- Gate-specific pass permissions.
- Footfall statistics.
- Invalid scan reports.
- Crowd-related alerts.

Create a visual gate configuration interface.

Attendees must be able to see which gate they are authorised to enter through.

## Gate and department schedules

DOSH PORs should have an editable operational schedule showing:
- Assigned gates.
- Security deployment periods.
- Pro-show entry windows.
- Gate opening and closing timings.
- Planned security activities.

Authorised DOSH personnel should be able to update the schedule, with changes recorded in the audit log.

# 6. DIGITALLY SIGNED QR PASS SYSTEM

Every valid pass must be digitally signed by the server.

Use asymmetric cryptography.

- Server holds the private signing key.
- Guard devices only receive the public verification key.
- Guard devices cannot create or sign passes.
- Passes include unique IDs, expiry, event information, gate and scanner-group assignment.
- Include revocation information and versioning.
- *(amended D4)* Attendees are prompted to open the ATMOS app and activate their pass on their phone beforehand, so it works offline. A saved image or screenshot is not a pass.
- *(amended D3)* A separate pass is issued for each fest day and for each pro-show.
- *(amended D4)* The displayed QR is a rotating, short-lived signed token bound to the pass and fest day.

Before the event, guard devices download the valid pass list for their assigned gate and scanner group.

## Offline verification

The guard scanner must:
1. Verify the digital signature locally.
2. Check expiry and validity.
3. Check gate and scanner-group assignment.
4. Check the locally downloaded authorised pass list. If a valid pass is not listed, reject entry, direct the attendee to the help counter and record the rejection *(amended D2)*.
5. Evaluate repeated scans on the same device against the pass, date, event and re-entry policy *(amended D3)*. By default a second entry is rejected.
6. Store scan records in IndexedDB.
7. Queue scans for later synchronisation.

On reconnection:
- Sync pending records.
- Use unique scan IDs and idempotency.
- Detect duplicate scans across different devices.
- Flag conflicting scans to DOSH and Admin.
- Preserve complete scan history.

IMPORTANT SECURITY LIMITATION:

Two disconnected devices cannot reliably coordinate to prevent the same pass being accepted by both. Prevent repeats on each individual device and detect cross-device conflicts after synchronisation. Do not claim global offline double-scan prevention.

## Simple guard interface

Create an independent mobile-first guard interface.

Only display:
- QR scanner.
- Assigned gate.
- Scan result, with pass category and attendee initials only *(amended D4)*.
- Online/offline status.
- Number of pending sync operations.

Do not expose student profiles, wallet balances or admin functionality.

# 7. DOSM — WALLET AND COUPON SYSTEM

Implement an internal ATMOS wallet.

External guests also receive wallets, with cash refills only and no SWD deductions *(amended D5)*.

Students can:
- View balance.
- View transactions.
- View stall purchases.
- View top-ups.

DOSM PORs can refill student wallets through:

1. Cash payments at the DOSM counter.
2. Mock SWD deductions.

Every refill must record:
- Student account.
- Amount.
- Refill method.
- Operator.
- Transaction ID.
- Timestamp.
- Status.

## Offline refill rules

Cash refills may be queued offline with a unique idempotency ID.

However:
- Offline refills must not become spendable.
- Credit them exactly once after successful sync.
- SWD refills must be blocked offline.
- Wallet payments must NEVER work offline.

Show pending, successful and failed refill statuses.

## Wallet security

- Immutable transaction ledger.
- Atomic wallet deductions.
- Prevent negative balances.
- Prevent double spending.
- Idempotent transaction processing.
- Transaction audit history.

Vendors must never be able to edit or credit attendee wallets.

# 8. VENDOR DASHBOARD

Every vendor must have a completely isolated account.

Vendors should only access their own:
- Stall.
- Menu.
- Prices.
- Stock status.
- Orders.
- Sales.
- Revenue analytics.
- Transaction history.

Never expose attendee names, email addresses, phone numbers, student IDs or other personal information.

## Menu management

Vendors should be able to:
- Add and edit menu items.
- Update prices, subject to admin restrictions.
- Mark items as available/unavailable.
- Block sold-out items.
- Restore items when restocked.
- View item-wise sales.

## Vendor operational schedule

Each vendor should have a schedule showing:
- Stall operating hours.
- Opening and closing times.
- Breaks or temporary closures.
- Menu availability periods.
- Scheduled setup and dismantling timings.

Authorised vendors should be able to update their schedules, and Admin should be able to oversee them.

## QR redemption

*(amended D1: replaces the original flow in which the vendor scanned the attendee)*

The vendor displays a payment QR code. The attendee scans it, sees the vendor identity, items and exact amount, and confirms.

Vendors cannot start a deduction by scanning an attendee's QR.

Backend must:
1. Verify the authenticated attendee, the vendor and the stall.
2. Validate the items, prices and availability.
3. Require the attendee's explicit confirmation of the exact amount.
4. Check wallet balance.
5. Atomically deduct the amount, create the order and record the transaction.
6. Return success or failure to both sides.

Never trust QR contents or client-side wallet balances as proof of payment.

Use atomic PostgreSQL transactions and idempotency to prevent double spending.

# 9. CULTURAL CLUBS AND DORA

Each cultural club gets its own dashboard.

Club PORs should be able to:
- Create performances and events.
- Set timings and venues.
- Upload posters.
- Add descriptions.
- Specify requirements.
- Submit events for approval.
- Edit and cancel events.
- View their event schedule.

## Club operational schedule

Each club should have a dedicated calendar showing:
- Performances.
- Rehearsals.
- Event timings.
- Venue allocations.
- Equipment requirements.
- Setup and dismantling periods.

Club PORs can update their schedules, subject to approval rules.

DoRA should oversee cultural activities, approve submissions and resolve scheduling conflicts.

Approved events appear on the attendee portal.

# 10. DOPE — PRO-SHOW MANAGEMENT

Create a dedicated DoPE dashboard.

DoPE PORs manage:
- Pro-show schedules.
- Artist and performer details.
- Venue allocation.
- Event timings.
- Ticket categories.
- Eligibility requirements.
- Gate assignments.
- Security requirements.
- Artist arrival and departure schedules.

DoPE must have an editable operational calendar showing all pro-shows and associated activities.

Changes should automatically trigger notifications to relevant departments and eligible attendees.

Attendees can add eligible pro-shows to their personal schedules.

Clearly distinguish scheduling an event from actually having an entry pass.

# 11. AUDITORIUM MANAGEMENT

Auditorium booking must be exclusively managed by Super Admin.

Admin can:
- View auditorium availability.
- Create and modify reservations.
- Approve or reject requests.
- Set capacity.
- View usage history.
- Detect scheduling conflicts.

No other department should be able to directly allocate an auditorium.

# 12. EXTERNAL GUESTS AND TICKETING

Build an external guest portal.

Guests can:
- Register.
- Purchase Silver or Gold tickets *(amended D6)*. Silver: campus entry and general events, no pro-shows. Gold: Silver plus eligible pro-shows.
- Book individual tickets.
- Make group bookings.
- Register school groups.
- View booking details.
- Receive individual QR passes.
- View accommodation allocation.
- View event schedules.
- Navigate the campus.

For group bookings:
- Generate a common booking reference.
- Generate an individual pass for each approved member, per fest day *(amended D3, D6)*.
- Support group leader management.
- Allow authorised group members to access their own passes.

Use a mock payment flow.

## Guest invitations

Invited performers, artists, VIPs and other guests receive registration links.

Once registered, generate digitally signed passes.

Their QR passes can be scanned by security guards for campus entry.

# 13. GUEST ACCOMMODATION AND CAMPUS NAVIGATION

Guests should be able to view:
- Accommodation name.
- Allocated room.
- Building.
- Relevant instructions.
- Navigation to accommodation.

Build an interactive campus navigation experience.

Include:
- Academic blocks.
- Hostels.
- Accommodation.
- Auditoriums.
- Pro-show venues.
- Food stalls.
- Registration counters.
- Medical facilities.
- Security gates.
- Parking.
- Washrooms.
- Important landmarks.

Allow guests to:
- Search destinations.
- Select a location.
- See their current position with geolocation permission.
- Get walking directions.
- Navigate between accommodation and event venues.
- Explore nearby locations.

Provide useful fallback navigation if GPS or connectivity is unavailable.

Do not expose guest location to other users.

# 14. DIGITAL FEST BULLETIN

Create a centralised ATMOS bulletin.

Admin and authorised departments can publish announcements.

Support:
- General announcements.
- Department-specific announcements.
- Emergency alerts.
- Event changes.
- Artist announcements.
- Venue changes.
- Food stall updates.
- Important instructions.

Allow users to filter announcements by category.

Urgent alerts should be visually prominent and trigger real-time notifications.

Maintain publishing permissions and announcement history.

# 15. DIGITAL HELPDESK

Build a unified helpdesk for attendees, guests and organisers.

Users can submit tickets for:
- Lost and Found.
- Accommodation issues.
- Room-related issues.
- Wallet and payment problems.
- Registration problems.
- Event queries.
- Security concerns.
- General assistance.

Features:
- Unique ticket ID.
- Category.
- Description.
- Optional image attachment.
- Status tracking.
- Assigned department.
- Comments and communication.
- Priority levels.
- Resolution history.

Automatically route tickets to the appropriate department.

For example:
- Wallet issue → DOSM.
- Room issue → Controlz.
- Entry issue → DOSH.
- Event issue → Relevant club or DoPE.

Departments can update ticket statuses.

Attendees should see their own tickets only.

# 16. CROSS-DEPARTMENT WORKFLOW ENGINE

Build a central workflow engine connecting departments.

This is an important differentiating feature.

Departments must not operate as isolated dashboards.

A department action should automatically create relevant tasks and notifications for other departments.

Example workflow:

A cultural club submits a performance:

1. Club submits event.
2. DoRA reviews and approves it.
3. Venue requirements are forwarded to Controlz.
4. Controlz handles room/resource allocation where applicable.
5. Admin handles auditorium allocation if required.
6. DOSH receives relevant security and gate requirements.
7. DoPE is notified if the event involves pro-show coordination.
8. Approved event becomes visible to attendees.
9. Relevant attendees receive notifications.

Another workflow:

A pro-show is scheduled:

1. DoPE creates the show.
2. Venue requirements are recorded.
3. Admin confirms the venue where necessary.
4. DOSH receives gate and security requirements.
5. DoSM is notified if wallet or coupon arrangements are required.
6. Attendees receive the published schedule.

Workflow engine requirements:
- Task creation.
- Department assignment.
- Task dependencies.
- Approval and rejection.
- Status tracking.
- Deadlines.
- Notifications.
- Escalation for overdue tasks.
- Audit trail.

Create a visual workflow tracker so Admin can see which department is responsible for each stage.

Allow authorised Admins to configure workflows.

Do not automatically approve sensitive actions.

# 17. ATMOS COMMAND CENTRE

Build a premium real-time Super Admin Command Centre.

This should be one of the most impressive dashboards in the platform.

Show:

## Live overview
- Total registrations.
- Student attendees.
- External guests.
- Ticket sales.
- Wallet circulation.
- Vendor sales.
- Total footfall.
- Current gate activity.
- Active events.
- Room occupancy.
- Pending approvals.
- Outstanding helpdesk tickets.
- Department tasks.

## Operational map

Display a live campus map with different layers:

- Room occupancy.
- Event locations.
- Gate activity.
- Crowd density.
- Food stalls.
- Security alerts.
- Operational issues.

## Alerts

Show:
- Gate congestion.
- Room booking conflicts.
- Resource shortages.
- Low vendor stock.
- Failed transactions.
- Conflicting offline QR scans.
- Overdue department tasks.
- Emergency announcements.

## Analytics

Provide charts for:
- Footfall over time.
- Vendor sales.
- Wallet usage.
- Event attendance.
- Department activity.
- Booking trends.

Data must come from actual database records and update in real time where appropriate.

Do not use fabricated numbers in live operational views. Seeded demo records are acceptable when clearly labelled as demo data.

# 18. LIVE CROWD MONITORING AND SMART QUEUES

Create a crowd monitoring module.

Use:
- Gate scan counts.
- Manually reported crowd levels.
- Available event attendance data.

Show crowd levels on the campus map.

Use clear visual indicators for low, moderate and high density.

Build a smart queue system:
- Vendors can report queue conditions.
- Attendees can view stall queue levels.
- Display estimated waiting times when sufficient data is available.
- Suggest less crowded alternatives.

Do not present estimates as verified measurements.

# 19. DIGITAL TWIN OF BITS HYDERABAD CAMPUS

This is a signature feature.

Create an impressive, interactive, futuristic 3D Digital Twin of BITS Pilani Hyderabad Campus.

Do NOT make this look like a normal map, basic dashboard or static campus illustration.

The visual experience should feel like an interactive simulation of the real campus.

## Visual direction

Take inspiration from:
- Futuristic smart-city digital twins.
- High-end architectural visualisations.
- Sci-fi holographic interfaces.
- Modern 3D simulation environments.
- Premium game-world interfaces.
- Apple-quality visual polish.

The aesthetic should be futuristic but sophisticated, not overly cluttered or cartoonish.

Use a dark immersive environment with:
- Beautifully rendered campus buildings.
- Atmospheric lighting.
- Subtle glowing outlines.
- Depth and shadows.
- Smooth camera movements.
- Animated location markers.
- Interactive building highlights.
- Elegant information panels.
- Subtle grid and data visualisations.

The campus should be recognisable as BITS Hyderabad, not a generic futuristic city.

*(amended D10)* Campus facts must be confirmed through `docs/CAMPUS_VERIFICATION.md` before this module or the navigation map is built. Unverified locations are clearly marked.

Use verified campus layout and building information wherever available. Do not invent building locations or falsely label structures. If exact 3D geometry is unavailable, create an attractive schematic 3D representation with accurate relative positioning and clearly distinguish it from a surveyed model.

## 3D interaction

Users should be able to:
- Rotate the campus.
- Zoom in and out.
- Pan across the campus.
- Select buildings.
- Click important locations.
- Search for destinations.
- Switch between different visual layers.

Support desktop mouse controls and mobile touch gestures.

## Interactive buildings

Clicking a building should open a polished information panel showing relevant information.

Examples:

Academic block:
- Available rooms.
- Occupied rooms.
- Current activities.
- Upcoming bookings.

Auditorium:
- Current event.
- Upcoming event.
- Timings.
- Venue availability.

Hostel/accommodation:
- Guest accommodation information.
- Navigation.
- Relevant facilities.

Food stalls:
- Stall name.
- Menu highlights.
- Availability.
- Operating hours.

Event grounds:
- Current event.
- Upcoming performance.
- Entry gates.
- Event timings.

## Live operational layers

Add toggleable layers:

1. Events layer — shows all ongoing and upcoming events.
2. Crowd layer — visualises reported crowd density.
3. Security layer — shows authorised gates and operational security status.
4. Accommodation layer — shows guest accommodation.
5. Food layer — shows stalls and their availability.
6. Room layer — shows room occupancy and availability.
7. Resource layer — shows relevant operational resources.

Each layer must respect user permissions.

Guests should only see public information and their own accommodation details.

Controlz sees room and resource information.

DOSH sees gate and security information.

Admin can access all authorised operational layers.

## Animated event experience

When a user selects an event:
- Highlight the event location.
- Show the venue.
- Show event timing.
- Highlight the assigned entry gate.
- Show navigation from the user's current or selected location.

Add subtle animated indicators for active events.

Show upcoming events as visual markers.

## Digital twin interface

Create:
- Full-screen 3D campus view.
- Floating search bar.
- Collapsible layer controls.
- Beautiful building information panels.
- Current event indicators.
- Mini navigation panel.
- Legend.
- Smooth camera transitions.
- Loading and fallback states.

Use React Three Fiber / Three.js where appropriate.

Keep the 3D experience performant.

Lazy-load the digital twin and provide a 2D fallback for low-powered devices.

The Digital Twin should be a genuinely interactive part of the platform, not just an image placed behind a dashboard.

# 20. OFFLINE PWA

Make ATMOS installable as a Progressive Web App.

Implement offline support for:
- Guard QR scanning.
- Previously downloaded pass lists.
- Local digital pass verification.
- IndexedDB scan storage.
- Cash refill queues.
- Previously loaded campus map information.

Display clear connection status everywhere relevant:

- Online.
- Offline.
- X waiting to sync.
- Syncing.
- Sync completed.
- Sync failed.

Rules:
- Wallet payments never work offline.
- SWD refills never work offline.
- Offline cash refills remain pending until synchronised.
- Guard scans can be verified offline using the public key and downloaded gate pass list.

## Mandatory offline test

1. Go offline.
2. Scan a valid pass.
3. Scan a fake pass.
4. Scan the same pass again.
5. Reconnect.
6. Sync records.
7. Sync again.
8. Confirm idempotency.
9. Test cross-device duplicate conflicts.
10. Confirm conflicts appear in DOSH and Admin dashboards.

# 21. NOTIFICATIONS AND REAL-TIME COMMUNICATION

Implement Socket.IO.

Provide:
- Department-specific channels.
- Room request communication.
- Workflow notifications.
- Event updates.
- Wallet updates.
- Vendor order updates.
- Helpdesk updates.
- Security alerts.
- Emergency announcements.

Ensure all channels enforce backend permissions and do not leak data between departments.

# 22. DATABASE ARCHITECTURE

Create a normalised PostgreSQL schema covering:

- Users.
- Roles.
- Permissions.
- Departments.
- Department memberships.
- Clubs.
- Vendors.
- Vendor menus.
- Inventory.
- Orders.
- Payment intents *(D1)*.
- Wallets.
- Wallet ledger.
- Tickets.
- Group bookings.
- Ticket entitlements and pro-show claims *(D6)*.
- Digital passes, entry policies and pass devices *(D3, D4)*.
- Signing key versions.
- Scanner devices.
- Gate assignments.
- Scan records.
- Room bookings.
- Rooms.
- Resources.
- Resource allocations.
- Venues.
- Events.
- Event schedules.
- Personal schedules.
- Guest registrations.
- Accommodation.
- Notifications.
- Helpdesk tickets.
- Workflows.
- Workflow tasks.
- Operational areas and owners *(D7)*.
- Audit logs.

Use proper foreign keys, constraints, indexes, transactions and unique identifiers.

# 23. SECURITY REQUIREMENTS

- Secure authentication.
- Password hashing.
- Backend permission checks.
- Vendor data isolation.
- Department data isolation.
- Input validation.
- Rate limiting.
- Secure session handling.
- Cryptographic QR signing.
- Idempotent financial operations.
- Audit logs.
- SQL injection protection.
- Protection against forged and replayed transactions.
- No sensitive information inside publicly readable QR payloads.

Never rely on frontend-only security.

# 24. UI AND VISUAL IDENTITY

The entire platform must feel like a premium product.

Create a cohesive ATMOS design system.

Public landing page:
- Immersive hero section.
- ATMOS branding.
- Countdown.
- Artist announcements.
- Event highlights.
- Ticket booking.
- Campus information.
- Login and registration.

Authenticated interfaces:
- Different layouts for each role.
- Relevant side navigation.
- Real-time notifications.
- Beautiful data visualisations.
- Interactive calendars.
- Smooth animations.
- Excellent mobile responsiveness.

Avoid generic admin templates and excessive gradients.

Prioritise usability over unnecessary decoration.

The Digital Twin and Command Centre should have their own distinctive visual experiences while maintaining the same overall design language.

# 25. DEVELOPMENT PROCESS

Do not attempt to generate the entire application as one giant component.

First establish:

1. System architecture.
2. Database schema.
3. Role-permission matrix.
4. API contracts.
5. Frontend architecture.
6. Component structure.
7. Authentication.
8. Seed data and demo accounts.

Then build modules independently and integrate them.

Use database migrations.

Write tests for:
- Permissions.
- Wallet transactions.
- Double spending.
- Booking conflicts.
- QR verification.
- Offline synchronisation.
- Vendor isolation.
- Workflow transitions.

All important actions must have real backend implementations.

Do not leave decorative or non-functional buttons.

# 26. DEMO ACCOUNTS

Seed realistic fictional demo accounts for:

- Super Admin.
- Controlz POR.
- DOSH POR.
- DOSM POR.
- DoRA POR.
- DoPE POR.
- Cultural Club POR.
- Vendor.
- Student.
- External Guest.
- Security Guard.

Provide credentials and setup instructions in the README.

Use fictional student and guest information.

# 27. DELIVERABLES

Produce:

1. Fully functional PERN application.
2. PostgreSQL schema and migrations.
3. Seed data.
4. README.
5. Architecture diagram.
6. Database ER diagram.
7. Role-permission matrix.
8. API documentation.
9. Security and failure-handling document.
10. Offline PWA testing documentation.
11. Demo credentials.
12. Screenshots of key interfaces.
13. AI tools, prompts and workflow disclosure documentation.

The hackathon requires AI usage to be disclosed, so maintain an AI development log documenting the tools used and significant prompts. Include relevant chat links in the README.

# FINAL INSTRUCTION

Think of ATMOS as a real campus-scale operating system.

The objective is not to maximise the number of pages. The objective is to build an interconnected platform where departments, attendees, vendors, guests and security personnel can actually operate the fest.

Prioritise:
- Working end-to-end workflows.
- Strong database design.
- Secure transactions.
- Reliable offline behaviour.
- Real-time coordination.
- Strict role isolation.
- Exceptional UX.
- A visually stunning Digital Twin.
- A genuinely useful Command Centre.

Build it to be demonstrable, testable, scalable and realistic enough that BITS Hyderabad could actually use it to coordinate a fest.

# DECISIONS AND AMENDMENTS (AUTHORITATIVE)

Confirmed on 30 Dec 2026. These override any conflicting text above.

## D1 — Vendor payment approval
- The attendee explicitly approves the exact amount before money is deducted.
- The attendee scans the vendor's payment QR, sees the vendor identity, order and amount, and confirms.
- The vendor cannot start a deduction by scanning an attendee's QR.
- Wallet debit and order creation are atomic on the backend, with idempotency keys preventing duplicate charges.

## D2 — Valid pass missing from the offline list
- Reject entry at that gate and direct the attendee to the help counter.
- Record the rejection for synchronisation and audit. Never silently accept unknown passes offline.

## D3 — Pass usage rules
- A different pass is issued for each fest day.
- Campus entry: one successful entry per pass per fest day by default.
- Pro-show entry: one successful entry per pro-show pass.
- Re-entry is allowed only where DOSH has explicitly configured it.
- Validity, event scope, date, gate permissions, entry limits and re-entry rules are modelled in the database.
- A repeated scan is evaluated against the pass, date, event and re-entry policy, not automatically treated as invalid.

## D4 — Guard-visible information and screenshot protection
- Guards see only pass category, attendee initials, scan result and the operational information they need.
- Attendee QR codes are rotating, short-lived signed tokens bound to the pass and fest day.
- Signature, expiry, pass status, event/date scope and gate permissions are validated, including offline.
- Scans are stored locally and synchronised idempotently. Cross-device conflicts are flagged to DOSH and Admin.
- Residual limitation: a screenshot can be shared within its short validity window, and disconnected devices cannot guarantee duplicate prevention in real time.

## D5 — Guest wallets
- Guests receive wallets with cash refills only and no SWD deductions.
- The same ledger, atomicity and audit rules apply.

## D6 — Ticket definitions
- Silver: campus entry and general fest events; excludes pro-shows.
- Gold: Silver access plus eligible pro-shows.
- Student pro-show access uses limited, controlled pass claims.
- Eligibility, quantities, validity, event scope, transferability, refund/cancellation rules and gate permissions are defined explicitly.
- Group and school bookings issue an individual pass to every member under a common booking reference.

## D7 — Ownership of unassigned areas
- Super Admin owns every unassigned department, area and workflow, and can delegate to an authorised department or individual.
- Every area has a recorded owner, permissions and escalation path.

## D8 — PostgreSQL
- Target PostgreSQL 17. Installation through Homebrew or Postgres.app is documented and never assumed.

## D9 — Hosting
- A single Node.js application host with managed PostgreSQL, kept modular so services can be separated later.
- Environment variables, migrations, backups, deployment, logging and recovery are documented.

## D10 — Campus verification
- A verification checklist precedes the Digital Twin and navigation map.
- Building names, gates, floor counts, positions and routes are never invented. Unverified locations are clearly marked.
- The map represents the actual BITS Pilani Hyderabad campus.
