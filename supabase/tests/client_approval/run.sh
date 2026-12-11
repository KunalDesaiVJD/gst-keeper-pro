#!/usr/bin/env bash
# Replays 20261211100000_client_approval.sql (twice: it must be safe to re-run)
# on a throwaway local database and runs the tests here. Needs a local
# PostgreSQL 15/16; connection from the usual PG* variables, e.g.
#   PGHOST=/tmp/pgsock PGPORT=55432 PGUSER=postgres supabase/tests/client_approval/run.sh
# Never point it at the live project: it creates and drops its own database.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261211100000_client_approval.sql"
db="client_approval_test_$$"
psql_q() { psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"; }
createdb "$db"
trap 'dropdb --if-exists "$db"' EXIT
psql_q -f "$here/00_stub.sql" >/dev/null
psql_q -f "$mig" >/dev/null || { echo "FAILED applying"; exit 1; }
psql_q -f "$mig" >/dev/null || { echo "FAILED re-applying"; exit 1; }
status=0
for t in "$here"/test_*.sql; do
  if psql_q -f "$t" >/dev/null 2>"$here/.last_error"; then echo "ok   $(basename "$t")"; else echo "FAIL $(basename "$t")"; cat "$here/.last_error"; status=1; fi
done
rm -f "$here/.last_error"
exit $status
