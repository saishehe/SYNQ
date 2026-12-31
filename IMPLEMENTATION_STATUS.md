# Implementation Status

Updated: 31 Dec 2026

**Phase:** everything in the plan is built and tested on one computer. Nothing has been put on a public host or tried on real phones.

## What the words mean

| Status | Meaning |
|---|---|
| Not started | No working code |
| In progress | Partly built |
| Implemented | Built; no test of its own |
| Tested | Automatic tests cover the rules on the server and in the database |
| Verified end-to-end | Also carried out through the real screens in a browser, at desktop and phone size, from the person who starts it to the person who sees the result |

"Verified" here means in Chrome on one computer. See [docs/TESTING.md](docs/TESTING.md) for results and [what was not tested](docs/TESTING.md#not-tested).

## Journeys

| # | Journey | Status | What is missing |
|---|---|---|---|
| 1 | Student registration, sign-in and permissions | **Verified end-to-end** | Email addresses are not verified |
| 2 | Department and club access | **Verified end-to-end** | – |
| 3 | Room booking and equipment | **Verified end-to-end** | – |
| 4 | DoRA approval and publication | **Verified end-to-end** | – |
| 5 | Pro-show schedule and eligibility | **Verified end-to-end** | – |
| 6 | Gates and guard assignment | **Verified end-to-end** | Real gate names |
| 7 | Student and guest refills | **Verified end-to-end** | SWD and cash are mock |
| 8 | Attendee-approved stall payments | **Verified end-to-end** | Money is mock. Payouts to stalls are not modelled |
| 9 | Tickets, groups and invitations | **Verified end-to-end** | Payment is mock. Sales start when DoPE or Super Admin says so |
| 10 | Daily passes and pro-show entry | **Verified end-to-end** | No manual entry for a lost phone |
| 11 | Rotating QR and screenshot limits | **Verified end-to-end** | A screenshot works for up to about a minute; this cannot be removed |
| 12 | Offline scanning and sync | **Verified end-to-end** | Real phones |
| 13 | Clashes between devices | **Verified end-to-end** | Detected, not prevented |
| 14 | Accommodation and guest navigation | **Verified end-to-end** | Step-free routes are not known |
| 15 | Bulletin, notifications, helpdesk, emergency | **Verified end-to-end** | In the app only: no push, SMS or email |
| 16 | Queues | **Verified end-to-end** | Levels are what stalls report. Waiting times are estimates |
| 17 | Command Centre | **Verified end-to-end** | – |
| 18 | Digital Twin and campus navigation | **Verified end-to-end** | Most floor counts, gate names, washrooms, parking and accessibility are [not confirmed](docs/CAMPUS_VERIFICATION.md#still-not-confirmed). Not tried on a real phone |

## Across the platform

| Area | Status | Notes |
|---|---|---|
| Department, club and stall isolation | **Tested** | Every route against 13 kinds of user |
| Escalation and unauthorised access | **Verified end-to-end** | – |
| Database loss, interrupted payments, server killed | **Tested** | Caused on purpose against the real server program |
| Repeated money requests | **Tested** | Many copies at once |
| Offline and online changes | **Verified end-to-end** | – |
| Desktop and phone layout | **Verified end-to-end** | Every screen of every role, at 1280 and 390 pixels wide |
| Installing the app | **Tested** | Chrome reports nothing that would stop it. Not installed on a real phone |
| Speed | **Tested** | 1,000 live screens on a laptop, no failures |
| Public home page | **Verified end-to-end** | – |
| Backup and restore, clean install | Rehearsed once by hand | On a Mac, not on the final host |
| Public deployment | **Not started** | Host not chosen (Q4) |
| Accessibility | **Implemented** | No audit was done |

## Found and fixed in the quality pass

| Problem | Effect |
|---|---|
| Live updates never reconnected after a database outage, and stayed off if the database was down at start | Screens updated only every five seconds, or not at all, until a restart |
| Some database failures were reported as "Something went wrong" | Phones could not tell a short outage from a fault |
| Cash synced late went to the shift open now, not the one it was taken in | Both shifts' cash counts would be wrong |
| The request limit counted a whole campus address as one person | Everyone on campus Wi-Fi could have been locked out together |
| Every ticket sale made every open screen reload | Slow for everyone on the busiest day |
| New rooms, equipment, menu items, fest days, guards and delegated accommodation did not reach screens already open | People had to reload |
| A guard's last result vanished when the phone reconnected | The guard could miss an Admit or Refuse |
| The home page said the platform was under construction | It now shows the real fest records |
| Delivered live-update records were never deleted | The database would have kept growing |
| After a page reload, the live connection could open before the person was recognised (found with the map tests) | That screen got no live updates until it reconnected |

## Milestones

| Milestone | Status |
|---|---|
| M0–M5, M7 | Done |
| M6 Campus and Digital Twin | Done |
| M8 Command Centre | Done |
| M9 Hardening and delivery | In progress: tests and documents done; public host and real phones remain |

## What each team can do

| Who | Built |
|---|---|
| Controlz | Rooms, availability, calendar, requests with messages, direct assignment; inventory, allocation, issue, return, damage and loss, overdue alerts |
| DOSH | Gates and who they admit, open or close, scanner groups, fest days, entry windows, entry policies and who may re-enter, reviewing entries that clashed offline, guard shifts, switching off a guard's phone, crowd levels, emergency alerts; guest rooms; keeping walking routes for some passes |
| DOSM | Cash shifts, cash and mock SWD refills, offline cash queue, correcting failed refills, refund decisions, reconciliation, transaction search, reversing a wrong refill |
| DoRA | Review, approve and publish club events; run its own; see club schedules |
| DoPE | Pro-shows, performers, venue, timing, Gold eligibility, places, requirements; ticket prices, quantities, sales and refunds |
| Clubs | Events with posters, submission, schedule, room and equipment requests |
| Vendors | Menu, prices, stock, sold out, payment codes, orders, refund requests, sales analytics, transactions, schedule, queue reports |
| Guards | Scan passes at their gate during their shift, with or without a connection. They see admit or refuse, the category and initials |
| Students and guests | A pass for each fest day and pro-show; guests buy tickets, book for groups and accept invitations; events, personal schedule with clash warnings and reminders, eligibility and entry gate, queues, bulletin, paying stalls by QR, wallet history, orders and receipts, help tickets; students request rooms; guests see their stay |
| Super Admin | Everything above except counter duties and entry rules, plus the auditorium, invitations, withdrawing passes and signing keys |

## Command Centre

For Super Admin only, at `/admin`. How it works: [ARCHITECTURE_PLAN.md, section 11](docs/ARCHITECTURE_PLAN.md#11-command-centre).

- **Views:** Overview, Registration, Controlz, DOSH, DOSM, DoRA, DoPE, Vendors, Accommodation, Helpdesk. The period (today, 24 hours, 7 days, whole fest) and the demo setting stay in the address, so a view can be bookmarked.
- **Every figure is counted from the database** when it is asked for, all at one moment. Each one links to the records behind it.
- **Demo data:** each part says how many demo records it includes, and **Leave out demo data** removes them. Alerts and task lists still include them. A payment counts as demo if either the payer or the stall is.
- **Alerts** open and close by themselves: crowded gates, clashing room requests, low equipment or stock, sold-out items, cash not credited, repeated refused payments, clashing scans, overdue work, ledger mismatch.
- **Gate crowding** needs a limit: set it under **Gates → Set crowd limit**. Without one, only a reported large crowd raises an alert.
- **Personal data:** the figures contain no names, contact details or single balances. Search shows a person's name and role only.
- **Not measured:** how many people are on campus now (exits are not scanned), and attendance at events other than pro-shows.

## Campus map

At `/map`, for everyone, signed in or not. How it works: [ARCHITECTURE_PLAN.md, section 12](docs/ARCHITECTURE_PLAN.md#12-digital-twin).

- **3D or 2D.** Phones that are weak, save data or lack 3D start with the 2D map. Anyone can switch.
- **Layers:** events, food stalls, gates and crowd levels for everyone; own room for guests; rooms and equipment for Controlz; gate counts, guards and guest rooms for DOSH; all for Super Admin. The server does not send what a person may not see.
- **Directions** are worked out on the phone, also without a connection. The phone's position is used only if the person asks, and never leaves it.
- **Something shows on the map only after it has a place.** Choose it under Rooms, Gates or Vendors. Stalls without one stand at LTC Lobby.

## Workflows

| Workflow | Steps |
|---|---|
| Cultural event | DoRA review → Controlz room and equipment, Super Admin if an auditorium → DOSH security → DoRA publishes, followers notified |
| Pro-show | DoPE plan → Super Admin approval → venue and equipment, notice to DOSM if a wallet is needed → DOSH gate times and security → DoPE eligibility → DoPE publishes, eligible people notified |
| Room request | Controlz (Super Admin for an auditorium) decides → room checked and closed |
| Equipment request | Controlz decides → hands over → takes back |
| Help ticket | Routed by category → assigned → resolved → the person is told |

Super Admin edits steps, deadlines and escalation under **Workflows**, and can create other workflows there. How it works: [ARCHITECTURE_PLAN.md, section 7](docs/ARCHITECTURE_PLAN.md#7-cross-department-workflows).

- **Changed:** a pro-show now needs Super Admin's approval, and both kinds of event need DOSH's step before publishing.
- Records created before the engine have no workflow. They keep the earlier rules until they are submitted again.
- A refused club event ends its workflow; resubmitting starts a new round. A refused pro-show returns to planning in the same workflow.
- Assigning a task shows who is responsible. Others in the team with the permission can still do it.

## Wallets and payments

No real money moves anywhere. The design is in [ARCHITECTURE_PLAN.md, section 8](docs/ARCHITECTURE_PLAN.md#8-wallet-and-transaction-security).

- **Paying:** the attendee scans the stall's code (a printed one opens the menu, one on the stall's screen opens that order), sees the stall, items and exact amount, and presses **Pay ₹X**. Above ₹500 they also enter their password.
- **Stalls** cannot start a payment, choose who pays or change a wallet. They see order codes and items, never who paid.
- **Refunds** are for the whole order. The stall asks with a reason; DOSM or Super Admin decides. Stock is not put back.
- **Refills** need the exact permission (`refills.cash` or `refills.swd`). Nobody can refill their own wallet.
- **Mistakes** are corrected by a new ledger entry, recorded by someone other than the person who took the money. A refill cannot be reversed once the money is spent.
- **Checks:** the server compares every balance with the ledger every five minutes and alerts DOSM about a mismatch.
- **Permission change:** DOSM members may now be given `finance.read` (reconciliation). Existing members do not get it until Super Admin ticks it under **Access**.

## Tickets, invitations and passes

Rules are in [ARCHITECTURE_PLAN.md, sections 8a and 9](docs/ARCHITECTURE_PLAN.md#8a-ticket-rules).

- **Setup order:** DOSH adds fest days, gates, entry windows and guard shifts, and opens the gates. DoPE or Super Admin enters ticket quantities and puts tickets on sale. Prices start at Silver ₹500 and Gold ₹1,000.
- **Buying:** places are held for 10 minutes. A Gold ticket also takes a Gold place in every eligible show, and the sale is refused if any of them is full.
- **Refunds:** full until 48 hours before the first fest day (editable), nothing after. A used ticket cannot be cancelled by its buyer. DoPE or Super Admin can refund at any time with a reason.
- **Groups:** one booking reference, one pass each. People without an account are shown from the leader's phone. People who join by link open their own.
- **Invitations:** the link is shown once and works only for the invited email address. It covers the chosen days and at most one pro-show. Withdrawing it stops the passes at once.
- **Capacity:** Gold places + student places + invited guests cannot exceed the venue limit.
- **Passes:** one phone at a time. Moving a pass to another phone stops the first.
- **Entry:** once per day or show, unless DOSH applies another policy under **Gates → Who may re-enter**.

**A screenshot can still be shared for up to about one minute.** Each code changes every 15 seconds and is accepted for 45 seconds, plus 15 seconds for clock differences. Within that time a copy opens the gate once, and the real holder is then refused. No QR code shown on a screen can prevent this. The guard can check the initials and the moving clock under the code. The same code never admits twice, whatever the re-entry policy.

## Working without a connection

How it works: [ARCHITECTURE_PLAN.md, section 10](docs/ARCHITECTURE_PLAN.md#10-offline-pwa).

| | Offline |
|---|---|
| Opening the app | Works after one visit with a connection. Install it from **Profile**, or from the browser's menu |
| Guards | Scan against a signed list of passes for their gate, refreshed every five minutes while connected. A genuine pass that is not on it goes to the help counter |
| An attendee's pass | Works if that pass was opened once on that phone with a connection |
| Cash refills | Saved with a unique ID and receipt code, and sent once the app is open with a connection. Not spendable until then |
| Wallet payments, SWD deductions | **Never.** Nothing is kept to be sent later |
| Everything else | Needs a connection |

- **Before a shift:** the guard signs in, sets up the phone and checks that **Offline list** says "Works offline until". The list can be downloaded up to two hours early. It ends with the shift, the fest day or the phone's 12-hour set-up, whichever is first.
- **Clashes:** two phones that are both offline can each admit the same pass. **No offline system can prevent this.** After both reconnect, DOSH and Super Admin get an alert and see both entries under **Gates → Entries to review**. Neither entry is deleted.
- **Sending needs the app open.** Nothing is sent in the background while it is closed.
- **Signing out** is blocked while records on the device have not reached the server, and needs a connection.

## What stays empty, and why

- **Footfall and scan records:** fill in as guards scan. **Entries to review:** fill in when an offline phone reconnects.
- **Estimated waiting time:** shown only with a recent head count and 5 or more orders in 30 minutes.
- **Map directions:** shown only for a verified building. No screen verifies buildings yet.

## Known limits

- **An offline phone knows only what its list said.** A pass withdrawn, a gate closed or an entry made elsewhere after the last download is not seen until it reconnects. Entries on withdrawn passes are then flagged.
- **A lost or broken phone takes its unsent scans with it.** If DOSH switches a phone off before it syncs, the server refuses its scans. The phone keeps them, marked.
- **Offline times come from the phone,** corrected by the difference measured at the last download. If its clock is changed while offline, codes are refused as old, or the server rejects the scan and the guard sees it listed.
- **No manual entry.** Someone whose phone is lost or dead cannot be let in through the app yet.
- **Pass scanning was tested in Chrome with pictures of the live code**, not with two real phones. Test speed, brightness and iPhone Safari before the fest.
- Passes need HTTPS (or `localhost`) and a recent browser. Clearing browser data means moving the pass to that phone again.
- An invitation proves the address typed at sign-up, not that the person owns it. The secret link is the real protection.
- Two shows at one gate need separate entry windows. A gate open for a show and for campus entry at the same time admits both.
- **No email verification.** Anyone can register any address on the student domain. Confirm a person's identity before giving them department access.
- Students register with `@hyderabad.bits-pilani.ac.in`. Demo and test students use the made-up `students.atmos.example`.
- No self-service password reset.
- **Clearing browser data deletes records that have not been sent.** The app asks the browser to protect them, but the browser may refuse. On iPhone, the installed app and Safari keep separate data, so sign in inside the installed app.
- **Offline use works only in the built app** (`npm start`), not under `npm run dev`.
- **Payouts to stalls are not modelled.** The app shows what each stall is owed, not whether it has been paid.
- **The camera scanner needs HTTPS** (or `localhost`). Without it, attendees can choose a photo of the code.
- **Print stall codes from the final web address.** A code contains the address it was printed from, and the scanner refuses any other.
- The camera was tested in Chrome with a simulated camera, not yet on real phones or iPhone Safari.
- Reminders and alerts are in the app only: no push, SMS or email.
- Uploaded images are kept on the server's disk. There is no per-user quota or clean-up of unused files.
- Before sign-in, request limits count by network address: 1,200 a minute and 1,000 new accounts an hour. Raise them for registration day if the campus shares one address.
- Uploaded photos keep any location the camera added.
- Attendees are not told of each ticket sale, so the number left can be old until they reopen the page. The server checks it again when they buy.
- No linter: typescript-eslint does not support TypeScript 7 yet.

## Rules PostgreSQL enforces

No double bookings; only Super Admin allocates the auditorium; equipment never over-allocated; no overfilled guest rooms; no negative wallet; balanced, uneditable ledger; only its owner can spend a wallet; no self-refill; reversals exact and once only; refunds decided by someone other than the requester; no SWD refill for guests or offline; no unpaid order; no cross-vendor items; department permission ceilings; fixed account roles; one live pass per ticket, claim or invitation for each day or show; no ticket sold past its quantity; no Gold place given to students; no paid ticket without its ledger entry; a pass revision never goes back; scans cannot be edited; nobody recorded as admitted offline without a list the server signed; reviewed clashes keep a reason; approvals need a person; no workflow step before the steps it waits for; workflow history cannot be edited.

## Open questions

| # | Question | Status |
|---|---|---|
| Q1 | Submission deadline | **Still needed** |
| Q2 | Ticket quantities | Prices are set: Silver ₹500, Gold ₹1,000. **Quantities still needed.** Enter them under **Tickets**; nothing can be sold until then |
| Q4 | Hosting provider | Open, needed by M9 |
| Q5 | Whether sign-up needs email verification | Open. The domain is confirmed: `hyderabad.bits-pilani.ac.in` |
