#!/usr/bin/env bash
# Creates the ATMOS roles, databases and .env on a local PostgreSQL 17. Safe to run again:
# existing databases are kept and an existing .env is never overwritten.
set -euo pipefail
cd "$(dirname "$0")/.."

for dir in /opt/homebrew/opt/postgresql@17/bin /usr/local/opt/postgresql@17/bin \
           /Applications/Postgres.app/Contents/Versions/17/bin; do
  [ -x "$dir/psql" ] && PATH="$dir:$PATH" && break
done
command -v psql >/dev/null || { echo "PostgreSQL 17 not found. See docs/DATABASE_SETUP.md"; exit 1; }

PORT="${PGPORT:-5432}"
admin() { psql -X -q -v ON_ERROR_STOP=1 -h localhost -p "$PORT" -d postgres "$@"; }
admin -c 'SELECT 1' >/dev/null || { echo "PostgreSQL is not running on port $PORT. See docs/DATABASE_SETUP.md"; exit 1; }
MAJOR=$(admin -Atc "SELECT current_setting('server_version_num')::int / 10000")
[ "$MAJOR" = 17 ] || { echo "Expected PostgreSQL 17 on port $PORT, found $MAJOR"; exit 1; }

pass_key() { node -e "process.stdout.write(require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'))"; }

if [ -f .env ]; then
  echo ".env already exists: roles and passwords left unchanged."
  # Add settings introduced since it was created
  if ! grep -q '^JWT_SECRET=' .env; then echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env; echo "Added JWT_SECRET to .env."; fi
  if ! grep -q '^DEMO_MODE=' .env; then echo "DEMO_MODE=true" >> .env; echo "Added DEMO_MODE to .env."; fi
  if ! grep -q '^PASS_SIGNING_KEY=' .env; then echo "PASS_SIGNING_KEY=$(pass_key)" >> .env; echo "Added PASS_SIGNING_KEY to .env."; fi
else
  OWNER_PW=$(openssl rand -hex 24); APP_PW=$(openssl rand -hex 24)
  for pair in "atmos_owner:$OWNER_PW" "atmos_app:$APP_PW"; do
    role="${pair%%:*}"; pw="${pair#*:}"
    if [ -z "$(admin -Atc "SELECT 1 FROM pg_roles WHERE rolname='$role'")" ]; then admin -c "CREATE ROLE $role LOGIN"; fi
    echo "ALTER ROLE $role PASSWORD '$pw'" | admin
  done
  umask 077
  sed -e "s/OWNER_PASSWORD/$OWNER_PW/g" -e "s/APP_PASSWORD/$APP_PW/g" -e "s/:5432/:$PORT/g" -e "s/GENERATED_SECRET/$(openssl rand -hex 32)/" -e "s|GENERATED_PASS_KEY|$(pass_key)|" .env.example > .env
  echo "Created .env with generated passwords."
fi

for db in atmos_dev atmos_test; do
  if [ -z "$(admin -Atc "SELECT 1 FROM pg_database WHERE datname='$db'")" ]; then
    admin -c "CREATE DATABASE $db OWNER atmos_owner"; echo "Created database $db."
  fi
done
echo "Done. Next: npm run db:migrate && npm run db:seed && npm run db:check"
