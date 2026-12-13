#!/usr/bin/env bash
# Replays 20261214150000_policies.sql (twice: it must be safe to re-run) on a
# throwaway local database, on a stub of the live schema (client approval
# applied for real), and runs the tests here. Needs a local PostgreSQL 15/16:
#   PGHOST=/tmp/pgsock PGPORT=55432 PGUSER=postgres supabase/tests/policies/run.sh
# Never point it at the live project: it creates and drops its own database.
set -euo pipefail
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261214150000_policies.sql"
db="policies_test_$$"
psql_q() { psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"; }
createdb "$db"
trap 'dropdb --if-exists "$db"' EXIT
psql_q -f "$here/00_stub_base.sql" >/dev/null
psql_q -f "$here/../../migrations/20261211100000_client_approval.sql" >/dev/null
psql_q -f "$here/01_stub_more.sql" >/dev/null
psql_q -f "$mig" >/dev/null || { echo "FAILED applying"; exit 1; }
psql_q -f "$mig" >/dev/null || { echo "FAILED re-applying"; exit 1; }
status=0
for t in "$here"/test_*.sql; do
  if psql_q -f "$t" >/dev/null 2>"$here/.last_error"; then echo "ok   $(basename "$t")"; else echo "FAIL $(basename "$t")"; cat "$here/.last_error"; status=1; fi
done
rm -f "$here/.last_error"
exit $status
