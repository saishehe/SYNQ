# AI Development Log

The hackathon requires AI use to be disclosed. Updated at each milestone.

| Date | Tool | Request, summarised | Result |
|---|---|---|---|
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Save the project specification | `PROJECT_SPEC.md` |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Analyse the spec; plan architecture and roadmap, no code | `docs/ARCHITECTURE_PLAN.md` |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Apply decisions D1–D10; prepare campus checklist | Revision 2 of the plan and related documents |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Build the project foundation and full schema, no feature modules | Code, migrations and tests |
| 30 Dec 2026 | Claude Code (Claude Sonnet 5.6) | Authentication, role-based access control, role dashboards and tests | Migration 0007, auth and admin modules, web screens, `docs/ACCESS_CONTROL.md` |
| 30 Dec 2026 | Claude Code (Claude Sonnet 5.6) | Department and vendor dashboards; attendee features, accommodation, bulletin, helpdesk, emergency alerts and queues, with tests | Migration 0008, feature modules, screens and browser tests |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Reusable cross-department workflow engine, four workflows, task and approval screens, tests | Migration 0009, workflow module, screens and tests; fixed a deadlock between simultaneous copies of one refill |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Wallets and stall payments: QR payments, receipts, refunds, sales analytics, reconciliation, with concurrency and interruption tests | Migration 0010, payment and finance modules, screens and tests; fixed a crash when a database connection dropped mid-transaction. Added libraries `uqr` (MIT) and `jsqr` (Apache-2.0) |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Guest tickets, group and school bookings, invitations, signed rotating QR passes, entry rules and gate scanning, with attack and concurrency tests | Migration 0011, ticket, invitation and pass modules, screens and tests |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Installable app, offline gate scanning with signed lists, scan sync and conflict review, offline refill queue, with two-phone browser tests | Migration 0012, gate rules, sync and review modules, service worker, screens and tests |
| 30 Dec 2026 | Claude Code (Claude Opus 5.6) | Admin Command Centre: live figures, department views, charts, automatic alerts and search, with accuracy and access tests | Migration 0013, command module, screens and tests |
| 30–31 Dec 2026 | Claude Code (Claude Opus 5.6) | Campus verification checklist for the team to fill in; integration and quality pass over the whole platform | `docs/CAMPUS_VERIFICATION.md` with a numbered drawing; public home page; fixes to live updates, outage handling, request limits, late cash refills and the guard's screen; outage, server-kill, load and restore tests; reference documents generated from the code |
| 31 Dec 2026 | Claude Code (Claude Opus 5.6) | Apply the team's student email domain and ticket prices; prepare the Git repository | Configuration, price seed and tests |
| 31 Dec 2026 | Claude Code (Claude Opus 5.6) | Campus map: 3D Digital Twin, 2D version, directions, live layers and routes kept by DOSH, from the team's confirmed answers | Migration 0014, campus data script, map module, screens and tests; fixed live updates stopping after a page reload. Added libraries `three` and `@react-three/fiber` (MIT) |

The project team made decisions D1–D10 and confirmed the campus facts. The AI wrote the code and documents above.

**Other sources:** campus map data © OpenStreetMap contributors (ODbL).

**Chat links:** (https://claude.ai/code/cshk_01GgkUffVMtFw7AEYykZknjNKjARawPRJvVk8Fu64fmeEQ).
