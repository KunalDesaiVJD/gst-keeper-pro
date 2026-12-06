#!/usr/bin/env bash
# Login security (20261206100000): applies the staff stub and migrations, then
# the login security migration twice (must be safe to re-run), then the test.
# Needs a local PostgreSQL 15/16; e.g.
#   PGHOST=/tmp/pgsock PGPORT=55432 PGUSER=postgres supabase/tests/login_security/run.sh
# Never point it at the live project: it creates and drops its own database.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations"
db="login_sec_test_$$"
psql_q() { psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"; }
createdb "$db"
trap 'dropdb --if-exists "$db"' EXIT
psql_q -f "$here/../staff/00_stub.sql" >/dev/null
for f in 20261014120000_staff_positions.sql 20261015120000_retire_legacy_roles.sql 20261017100000_staff_levels_guard.sql 20261017110000_staff_end_sessions.sql 20261017140000_staff_end_sessions_harden.sql; do
  psql_q -f "$mig/$f" >/dev/null || { echo "FAILED applying $f"; exit 1; }
done
psql_q -c "ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS gstin text" >/dev/null
psql_q -f "$mig/20261206100000_login_security.sql" >/dev/null || { echo "FAILED applying login security"; exit 1; }
psql_q -f "$mig/20261206100000_login_security.sql" >/dev/null || { echo "FAILED re-applying login security"; exit 1; }
psql_q -f "$here/test_login_security.sql" && echo "ok   test_login_security.sql"
