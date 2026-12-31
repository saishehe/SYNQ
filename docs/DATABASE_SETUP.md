# Local Database Setup (macOS, PostgreSQL 17)

For: developers setting up ATMOS. The [README](../README.md) has the short version.

## 1. Install PostgreSQL 17 (choose one)

**Homebrew**

```bash
brew install postgresql@17
brew services start postgresql@17
```

To stop it, including at login: `brew services stop postgresql@17`.

To use `psql` directly, add it to your PATH, because Homebrew does not link this version:

```bash
echo 'export PATH="$(brew --prefix)/opt/postgresql@17/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
```

**Postgres.app**

1. Download a version that includes PostgreSQL 17 from https://postgresapp.com and move it to Applications.
2. Open it and choose Initialize.

Use one or the other, not both on port 5432.

## 2. Create roles, databases and .env

```bash
npm run db:setup
```

This finds PostgreSQL 17 from either installation and creates:

| Item | Purpose |
|---|---|
| `atmos_owner` | Owns the tables. Used only for migrations and seeds |
| `atmos_app` | Used by the running app. Cannot edit the ledger, balances, permission limits or schema |
| `atmos_dev` | Development database |
| `atmos_test` | **Erased on every test run** |
| `.env` | Connection settings with random passwords, readable only by you |

It is safe to repeat. It never overwrites `.env` or deletes a database. For another port: `PGPORT=5433 npm run db:setup`.

**By hand instead:** run the following, copy `.env.example` to `.env`, and fill in both passwords. URL-encode any special characters.

```bash
createuser --pwprompt atmos_owner
createuser --pwprompt atmos_app
createdb --owner=atmos_owner atmos_dev
createdb --owner=atmos_owner atmos_test
```

## 3. Migrate, load reference data and verify

```bash
npm run db:migrate
npm run db:seed
npm run db:check
```

Every line of `db:check` should say `OK`. It checks the version, extension, migrations, reference data, and that the app role is properly restricted.

## Problems

| Symptom | Fix |
|---|---|
| `PostgreSQL 17 not found` | Do step 1 |
| `PostgreSQL is not running` | `brew services start postgresql@17`, or open Postgres.app |
| `Expected PostgreSQL 17, found ...` | Another version is using the port. Stop it, or set `PGPORT` |
| `password authentication failed` | `.env` does not match the roles. Move `.env` aside and run `npm run db:setup` for new passwords |
| `was edited after it ran` | Restore the migration file and put your change in a new one |
| `permission denied` while the app runs | Usually deliberate: the app role is restricted. Check `0006_protection.sql` |
| Port 4000 or 5173 in use | `lsof -nP -iTCP:4000 -sTCP:LISTEN` shows what is using it |
