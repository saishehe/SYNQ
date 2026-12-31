# Deployment and Recovery

For: whoever deploys and runs ATMOS. The commands below were run on 30 Dec 2026 from a clean copy on one Mac, in production mode with a new database. **ATMOS has not been put on a public host:** the provider is not chosen (Q4), so HTTPS, proxy and provider backups are untested.

## Shape

One Node.js process serves the web app, API and sockets from one HTTPS address, connected to managed PostgreSQL 17 and persistent file storage.

**Host must support:** long-running processes, WebSockets, HTTPS, persistent storage, secret variables and health checks.
**Create the `atmos_app` role before the first migration;** migration 0006 grants its limited rights and fails if it is missing.

**Database must support:** PostgreSQL 17, `btree_gist`, a direct (non-pooled) connection for LISTEN/NOTIFY, automated backups and point-in-time recovery.

## Environment variables

| Variable | Purpose | Secret |
|---|---|---|
| `NODE_ENV`, `PORT` | `production`, and the port the host gives | No |
| `WEB_ORIGIN` | The public address, such as `https://atmos.example`. Live updates are refused from any other | No |
| `DATABASE_URL` | App connection, limited role | Yes |
| `MIGRATION_DATABASE_URL` | Schema changes, release step only | Yes |
| `JWT_SECRET` | Signs access tokens | Yes |
| `PASS_SIGNING_KEY`, `PASS_KEY_VERSION` | Signs passes. `db:setup` makes a key for development; make a separate one for production | Key: yes |
| `STUDENT_EMAIL_DOMAIN` | Domain students must register with | No |
| `TRUST_PROXY` | Number of proxies in front of the app (usually 1). Without it, everyone shares one rate limit | No |
| `UPLOAD_DIR` | Persistent file location | No |
| `RATE_LIMIT_PER_MINUTE` | Requests for each signed-in person, and for each network address before sign-in. Default 1200 | No |
| `REGISTRATIONS_PER_HOUR` | New accounts from one network address, default 1000. Campus Wi-Fi may share one address, so raise it for registration day | No |
| `PAYMENT_PASSWORD_ABOVE_PAISE` | Payments above this ask for the password, default 50000 (₹500) | No |
| `LOG_LEVEL` | Log detail | No |
| `DEMO_MODE` | Allows `db:demo`. Leave it out in production, where demo accounts are refused anyway | No |

The app refuses to start if a required value is missing or invalid. Use different secrets in each environment.

Create the first Super Admin with `npm run admin:create -- name@domain "Full Name"`. It prints a one-time password. Never run `db:demo` in production.

## First deployment

Node.js 24.7 or later and PostgreSQL 17 are needed.

1. As the database administrator, make two roles and the database:

   ```sql
   CREATE ROLE atmos_owner LOGIN PASSWORD '...';
   CREATE ROLE atmos_app LOGIN PASSWORD '...';
   CREATE DATABASE atmos OWNER atmos_owner;
   ```

2. Set the variables above. For the secrets: `openssl rand -hex 32` makes `JWT_SECRET`; the command in the next section makes `PASS_SIGNING_KEY`.
3. Install, build and prepare the database:

   ```bash
   npm ci
   npm run build
   npm run db:migrate
   npm run db:seed
   npm run db:check       # nine lines, all OK
   npm run admin:create -- name@domain "Full Name"
   ```

4. Start it with `npm start`, and wait for `/health/ready` to answer 200.
5. Sign in with the one-time password. ATMOS asks for a new one before anything else.

## Step by step on Render

A suggestion, **not yet tried**. Render offers all that ATMOS needs: WebSockets, disks, PostgreSQL 17 with `btree_gist`, HTTPS, and a Singapore region. Its [prices](https://render.com/pricing) on 31 Dec 2026: from $7 a month for the app, $6 for the database, $0.25 for each GB of disk and $0.30 for each GB of database storage. About $14 a month in all.

The free plan is enough for a short demonstration only: the app sleeps after 15 minutes without visitors and takes about a minute to wake, uploaded images are lost at each restart, and the database [is deleted](https://render.com/docs/free) some time after 30 days.

1. **Database.** On [render.com](https://render.com), choose **New → Postgres**. Version **17**, region **Singapore**. When it is ready, copy the *Internal* and the *External* database URL.
2. **App role.** The app must not use the owner's login. On your Mac, with the External URL and a new password (`openssl rand -hex 24`):

   ```bash
   /opt/homebrew/opt/postgresql@17/bin/psql "EXTERNAL_URL" -c "CREATE ROLE atmos_app LOGIN PASSWORD 'NEW_PASSWORD'"
   ```

   Render does not say whether its user may create roles. If this is refused, stop: ATMOS relies on this limit.
3. **Tables and first admin.** Still on your Mac, in the ATMOS folder. `admin:create` prints a one-time password:

   ```bash
   export MIGRATION_DATABASE_URL="EXTERNAL_URL?sslmode=require"
   npm run db:migrate && npm run db:seed && npm run admin:create -- name@domain "Full Name"
   ```

   Close that terminal window afterwards, so later commands use your own database again.
4. **App.** Choose **New → Web Service** and connect the GitHub repository. Region **Singapore**. Build command `npm ci --include=dev && npm run build`. Start command `npm start`. Health check path `/health/ready`.
5. **Disk** (paid plan). Mount path `/data`, 1 GB.
6. **Environment variables.** `NODE_ENV=production`, `NODE_VERSION=26.13.0`, `TRUST_PROXY=1`, `UPLOAD_DIR=/data/uploads`, `WEB_ORIGIN=` the address Render shows, `STUDENT_EMAIL_DOMAIN=hyderabad.bits-pilani.ac.in`, `PASS_KEY_VERSION=1`, and new values for `JWT_SECRET` and `PASS_SIGNING_KEY` (commands below). `DATABASE_URL` is the *Internal* URL with the name and password replaced by `atmos_app` and its password.
7. **Check.** Open the address, sign in as the admin, and work through the smoke test under [Release](#release).

With a disk, Render stops the app for a moment at each release. Release outside fest hours.

## Changing the pass signing key

1. Make a key: `node -e "console.log(require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))"`
2. Set it as `PASS_SIGNING_KEY`, raise `PASS_KEY_VERSION` by one and restart. The server refuses to start if the key changes but the version does not.
3. Passes signed by the old key keep working. If the old key leaked, press **Stop trusting** under **Admin → Passes**. Everyone must then reopen their pass with a connection.

## Release

1. Tests and build pass.
2. Back up the database.
3. Run migrations with the owner role.
4. Deploy and wait for `/health/ready` (database reachable, migrations current).
5. Smoke test: sign in, open a pass, make a demo payment, receive a live update.

Migrations are forward-only and must work with the previous app version, so the app can be rolled back without reversing the database.

## Backups

| Item | Policy |
|---|---|
| Database | Daily, plus point-in-time recovery during the fest |
| Uploads | Daily copy |
| Signing key | Separate secure copy held by Super Admin |
| Restore rehearsal | Once before the fest, with time taken recorded |

```bash
pg_dump --format=custom --file=atmos.dump "$MIGRATION_DATABASE_URL"
# Restore into a new, empty database owned by atmos_owner. The atmos_app role must already exist.
pg_restore --exit-on-error --no-owner --dbname "$NEW_DATABASE_URL" atmos.dump
```

Then point `DATABASE_URL` and `MIGRATION_DATABASE_URL` at it, run `npm run db:check` and start the app. Use the same `PASS_SIGNING_KEY`.

**Rehearsed on 30 Dec 2026** with the test records: 4,192 rows in 96 tables, about a second each way. Every row matched and people could sign in on the copy. Real fest data will take longer, so rehearse again on the chosen host.

## Logging

Structured JSON logs with request ID, route, status, duration and user ID. Never log passwords, tokens, QR contents, names or contact details. Alert on: failed health checks, server errors, payment failures, ledger mismatch, and delayed live events.

## Recovery

| Failure | Response |
|---|---|
| App crash | Host restarts it; clients reconnect and reload state |
| Bad release | Redeploy the previous version |
| Database outage | Guards continue offline; cash refills queue; payments stop. The app reconnects by itself, including live updates |
| Database restored to an earlier time | Devices send only what they had not yet synced. Scans and refills recorded after the restore point are lost from the server, so use point-in-time recovery. Compare payments with vendor records **before** reopening payments |
| Signing key leaked | Change the key and stop trusting the old one (above). Attendees reopen their passes. Guards' phones get the new public key with their next list, within five minutes while connected |
| Guard phone lost | Revoke the device and assign another; unsynced scans on it are lost |

## Separating services later

Modules call each other through service interfaces and outbox events, never through another module's tables. Likely first candidates are sockets and scan sync. Wallet, orders and payments should stay together because they share transactions. Running several copies of the app first needs the Socket.IO PostgreSQL adapter, shared file storage and a lock on scheduled jobs.
