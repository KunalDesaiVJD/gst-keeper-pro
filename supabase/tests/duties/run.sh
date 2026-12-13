#!/usr/bin/env bash
# Applies 20261216110000_duties.sql twice on a throwaway local database over a
# stub of what it reads (00_stub.sql), then runs the SQL tests in this folder.
#   PGHOST=/tmp/pgsock PGPORT=55432 PGUSER=postgres supabase/tests/duties/run.sh
# Never point it at the live project: it creates and drops its own database.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261216110000_duties.sql"
db="duties_test_$$"
psql_q() { PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"; }
createdb "$db"
trap 'dropdb --if-exists "$db"' EXIT
psql_q -f "$here/00_stub.sql" >/dev/null
psql_q -f "$mig" >/dev/null || { echo "FAILED applying the duties migration"; exit 1; }
psql_q -f "$mig" >/dev/null || { echo "FAILED re-applying the duties migration"; exit 1; }
status=0
shopt -s nullglob
for t in "$here"/test_*.sql; do
  if psql_q -f "$t" >/dev/null 2>"$here/.last_error"; then echo "ok   $(basename "$t")"; else echo "FAIL $(basename "$t")"; cat "$here/.last_error"; status=1; fi
done
rm -f "$here/.last_error"
exit $status
