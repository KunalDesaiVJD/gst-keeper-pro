#!/usr/bin/env bash
# Builds a firm's database the way scripts/db-migrate.mjs --fresh does (the
# baseline, then every migration the baseline's manifest does not hold), on a
# throwaway local PostgreSQL 16 with stubs of what Supabase adds (setup.sql),
# applies the security migrations of 16 Dec 2026 (and the identity cache of
# 17 Dec 2026, which rewrites four of their functions, and the phone app of
# 19 Dec 2026, and its passkeys and notifications) a second time (they must be
# safe to re-run), and runs the behaviour tests here (test_*.sql).
#   PGHOST=/tmp/fs_pgsock PGPORT=55440 PGUSER=postgres supabase/tests/full_schema/run.sh
# Never point it at a real project: it creates and drops its own database.
# Each test runs in one transaction and rolls back (fixtures.sql is loaded once).
# KEEP_DB=1 keeps the database for a look afterwards.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
base="$root/supabase/baseline"
migs="$root/supabase/migrations"
db="full_schema_test_$$"
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"
psql_q() { psql -X -q -v ON_ERROR_STOP=1 -d "$db" "$@"; }
createdb "$db"
if [ -z "${KEEP_DB:-}" ]; then trap 'dropdb --if-exists "$db"' EXIT; else echo "database: $db"; fi

PGOPTIONS="-c client_min_messages=error" psql_q -f "$here/setup.sql" >/dev/null
# The dump names extensions a plain PostgreSQL does not have; setup.sql stands in for them.
sed -E '/^CREATE EXTENSION IF NOT EXISTS "(pg_cron|pg_net|supabase_vault|pg_graphql|pgsodium|pg_stat_statements)"/d;
        /^SET transaction_timeout/d
        /^GRANT /s/,MAINTAIN//; /^GRANT /s/MAINTAIN,//' "$base/schema.sql" > "/tmp/$db.schema.sql"
psql_q -f "/tmp/$db.schema.sql" >/dev/null || { echo "FAILED loading baseline/schema.sql"; exit 1; }
rm -f "/tmp/$db.schema.sql"
psql_q -f "$base/seed.sql" >/dev/null || { echo "FAILED loading baseline/seed.sql"; exit 1; }
echo "ok   baseline"

ours="20261217100000_trusted_identity.sql 20261217110000_duties.sql 20261217120000_approvals.sql 20261217130000_policies.sql 20261218100000_helper_captcha_key.sql 20261219150000_session_identity_cache.sql 20261219200000_annual_return_verified_freeze.sql 20261219220000_annual_return_review_lock.sql 20261219230500_phone_app_foundations.sql 20261220060000_passkeys_and_push.sql 20261220060100_push_vapid_keys.sql 20261220110000_annual_return_signed_edit.sql 20261222130000_live_updates.sql 20261223150000_annual_return_source_duty.sql 20261225160000_annual_return_itc_hard_stop.sql 20261226190000_sync_link_refresh_once.sql 20261226200000_advice_only_on_news.sql 20261226210000_portal_pull_safe.sql 20261226211000_vendor_runs_close.sql 20261226212000_wrong_client_returns.sql 20261230160000_annual_ai_tables.sql 20261231100000_annual_return_after_pull_edits.sql 20261231120000_annual_return_itc_remarks_answered.sql 20261231140000_annual_file_needs_lock.sql 20261231160000_vendor_risk_decisions.sql 20261231170000_signin_places.sql 20261231180000_signin_same_browser.sql 20261231190000_annual_return_rule4243_override.sql 20270101120000_annual_return_interest_overrides.sql 20270102100000_annual_books_tally.sql 20270102110000_annual_papers.sql 20270102120000_annual_draft_from_tally.sql 20270102130000_tally_match_by_name.sql 20270103100000_annual_one_pull.sql 20270104100000_annual_last_year.sql"
for f in $(ls "$migs" | grep '\.sql$' | sort); do
  grep -qxF "$f" "$base/manifest.txt" && continue
  psql_q -f "$migs/$f" >/dev/null 2>"/tmp/$db.err" || { echo "FAIL $f"; cat "/tmp/$db.err"; exit 1; }
  echo "ok   $f"
done
for f in $ours; do
  psql_q -f "$migs/$f" >/dev/null 2>"/tmp/$db.err" || { echo "FAIL $f (second run)"; cat "/tmp/$db.err"; exit 1; }
  echo "ok   $f (second run)"
done
rm -f "/tmp/$db.err"

psql_q -f "$here/fixtures.sql" >/dev/null || { echo "FAILED loading fixtures.sql"; exit 1; }

status=0
pass=0
fail=0
shopt -s nullglob
for t in "$here"/test_*.sql; do
  if out=$(psql_q -f "$t" 2>&1 >/dev/null); then
    echo "ok   $(basename "$t")"; pass=$((pass + 1))
  else
    echo "FAIL $(basename "$t")"; echo "$out"; status=1; fail=$((fail + 1))
  fi
done
echo "tests: $pass passed, $fail failed"
exit $status
