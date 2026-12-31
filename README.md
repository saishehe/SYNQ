# SYNC

Fest management platform for ATMOS, the annual fest of BITS Pilani Hyderabad Campus.
Built with PostgreSQL 17, Express, React, Node.js and TypeScript.

**Current state:** department, vendor, attendee and communication features work, joined by cross-department workflows. Attendees pay stalls by QR from a mock wallet. Guests buy tickets, and guards scan signed passes that change every 15 seconds, with or without a connection. The app can be installed on a phone. Super Admin has a live Command Centre for the whole fest. A 3D campus map shows events, stalls, gates and walking directions, with a 2D version for weaker phones. See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).

## Run it on macOS

You need [Node.js](https://nodejs.org) 24.7 or later and PostgreSQL 17.

**1. Install and start PostgreSQL 17** (skip if `psql --version` shows 17 and it is running)

```bash
brew install postgresql@17
brew services start postgresql@17
```

Prefer an app? Use Postgres.app: see [docs/DATABASE_SETUP.md](docs/DATABASE_SETUP.md).

**2. Set up the project**, from this folder:

```bash
npm install
npm run db:setup      # creates roles, databases and .env with random passwords
npm run db:migrate    # creates the tables
npm run db:seed       # loads roles, permissions and departments
npm run db:check      # every line should say OK
npm run db:demo       # fictional demo accounts (below)
```

**3. Start it**

```bash
npm run dev
```

Open http://localhost:5173 and sign in. http://localhost:5173/status shows system health. Press Ctrl+C to stop.

**Updating an existing copy:** run `npm install`, then `npm run db:setup` (adds new settings to `.env`), `db:migrate` and `db:seed`.

**Trying the installed and offline app:** this needs the built version. Run `npm run build`, then `NODE_ENV=production npm start`, and open http://localhost:4000. On a phone it needs an HTTPS address.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Runs the API (port 4000) and website (port 5173), reloading on changes |
| `npm test` | API, database and web tests. **Erases `atmos_test`**, never `atmos_dev` |
| `npm run test:e2e` | Browser tests in installed Google Chrome, on port 4300. **Erases `atmos_test`**, so do not run alongside `npm test` |
| `npm run test:load` | Measures speed with 1,000 live screens. **Erases `atmos_test`**, so run it alone |
| `npm run docs` | Rewrites the API, permission and database documents from the code. Run after changing a route, a permission or the schema |
| `npm run typecheck` | Checks types everywhere |
| `npm run build` | Type-checks and builds the website |
| `NODE_ENV=production npm start` | Serves API and built website together on port 4000 |
| `npm run db:demo` | Creates the demo accounts (needs `DEMO_MODE=true`) |
| `npm run admin:create -- email "Name"` | Creates a real Super Admin |
| `npm run db:types` | Regenerates TypeScript types after a schema change |

## Layout

```text
apps/api/src/core       configuration, logging, errors, validation
apps/api/src/db         connection, migration runner, reference data, generated types
apps/api/src/modules    one folder per feature
apps/api/src/realtime   Socket.IO
apps/web/src            app shell, features, design tokens
packages/contracts      permissions and API shapes shared by both sides
db/migrations           SQL schema, applied in order
tests/e2e               browser tests
```

**Changing the schema:** add a new numbered file in `db/migrations`, then run `db:migrate`, `db:types` and `docs`. Never edit a file that has already run; the runner will refuse to continue.

**Changing permissions:** edit `packages/contracts/src/permissions.ts`, then run `db:seed` and `docs`.

## Documents

- [Specification](PROJECT_SPEC.md)
- [Architecture and roadmap](docs/ARCHITECTURE_PLAN.md)
- [Accounts and access control](docs/ACCESS_CONTROL.md), [permission matrix](docs/PERMISSIONS.md)
- [API reference](docs/API.md)
- [Database tables and ER diagrams](docs/DATABASE.md)
- [Security and failures](docs/SECURITY_AND_FAILURES.md)
- [Testing](docs/TESTING.md), [offline test](docs/OFFLINE_TEST.md)
- [Screenshots](docs/SCREENSHOTS.md)
- [Database setup and troubleshooting](docs/DATABASE_SETUP.md)
- [Deployment and recovery](docs/DEPLOYMENT.md)
- [Campus verification checklist](docs/CAMPUS_VERIFICATION.md)
- [AI development log](docs/AI_LOG.md)

## AI use

ATMOS was written with Claude Code, from decisions made by the team. The full record is in the [AI development log](docs/AI_LOG.md).

**Chat links:** (https://claude.ai/code/cshk_01GgkUffVMtFw7AEYykZknjNKjARawPRJvVk8Fu64fmeEQ).

## Demo accounts

Password for all: `Atmos-demo-2026!`. All are fictional. Never create them in production.

| Role | Email |
|---|---|
| Super Admin | admin@atmos.example |
| Student | student@students.atmos.example |
| External guest | guest@atmos.example |
| Controlz POR | controlz@students.atmos.example |
| DOSH POR | dosh@students.atmos.example |
| DOSM POR | dosm@students.atmos.example |
| DoRA POR | dora@students.atmos.example |
| DoPE POR | dope@students.atmos.example |
| Club POR (music, drama) | club@students.atmos.example, club2@students.atmos.example |
| Vendor (chai, dosa) | vendor@atmos.example, vendor2@atmos.example |
| Security guard | guard@atmos.example |
