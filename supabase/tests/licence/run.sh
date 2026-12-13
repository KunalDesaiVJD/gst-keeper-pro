#!/usr/bin/env bash
# Licence (white-label Phase 4): install, limits, grace, read-only, suspended,
# exempt tables, new tables, refusals. Needs a local Postgres you can create
# databases on:  PGHOST=/tmp/pgt PGPORT=55432 PGUSER=postgres ./run.sh
set -euo pipefail
cd "$(dirname "$0")"
DB=licence_test_$$
createdb "$DB"
trap 'dropdb --if-exists "$DB"' EXIT
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f stub.sql
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f ../../migrations/20261215110000_licence_and_releases.sql >/dev/null
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f ../../migrations/20261215110000_licence_and_releases.sql >/dev/null
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" -f test.sql
echo "licence tests: ok"
