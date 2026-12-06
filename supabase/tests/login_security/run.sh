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
psql_q >/dev/null <<'SQL'
-- The live clients columns and BEFORE triggers the portal password migration meets.
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS gstin text, ADD COLUMN IF NOT EXISTS gst_user_id text,
  ADD COLUMN IF NOT EXISTS gst_password text, ADD COLUMN IF NOT EXISTS gst_password_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS portal_login_issue text, ADD COLUMN IF NOT EXISTS portal_login_issue_message text,
  ADD COLUMN IF NOT EXISTS portal_login_issue_at timestamptz, ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
CREATE OR REPLACE FUNCTION public.clients_notices_switches() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.gst_password IS DISTINCT FROM OLD.gst_password OR NEW.gst_user_id IS DISTINCT FROM OLD.gst_user_id THEN
    NEW.gst_password_changed_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER trg_clients_notices_switches BEFORE UPDATE ON public.clients FOR EACH ROW EXECUTE FUNCTION public.clients_notices_switches();
CREATE OR REPLACE FUNCTION public.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN NEW.updated_at := now(); RETURN NEW; END $f$;
CREATE TRIGGER update_clients_updated_at BEFORE UPDATE ON public.clients FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
CREATE OR REPLACE FUNCTION public.gst_client_in_scope(p_client_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT true $f$;
INSERT INTO public.clients (name, gst_password) VALUES ('Old', 'old-pass');
SQL
psql_q -f "$mig/20261206100000_login_security.sql" >/dev/null || { echo "FAILED applying login security"; exit 1; }
psql_q -f "$mig/20261206100000_login_security.sql" >/dev/null || { echo "FAILED re-applying login security"; exit 1; }
psql_q -f "$here/test_login_security.sql" >/dev/null && echo "ok   test_login_security.sql"
# The Firm Admin split as live has it: firm_admin is the top operational level,
# superadmin the seller's login with none (20261206110000 / 110100).
psql_q -c "ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'firm_admin'" >/dev/null
psql_q >/dev/null <<'SQL'
CREATE OR REPLACE FUNCTION public.staff_level_of(p_user_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
  SELECT CASE WHEN bool_or(role = 'firm_admin') THEN 'firm_admin' WHEN bool_or(role = 'gst_manager') THEN 'gst_manager'
              WHEN bool_or(role = 'employee') THEN 'employee' END FROM public.user_roles WHERE user_id = p_user_id $f$;
SQL
psql_q -f "$mig/20261206120000_client_portal_secrets.sql" >/dev/null || { echo "FAILED applying portal secrets"; exit 1; }
psql_q -f "$mig/20261206120000_client_portal_secrets.sql" >/dev/null || { echo "FAILED re-applying portal secrets"; exit 1; }
psql_q -f "$mig/20261206130000_trusted_devices.sql" >/dev/null || { echo "FAILED applying trusted devices"; exit 1; }
psql_q -f "$mig/20261206130000_trusted_devices.sql" >/dev/null || { echo "FAILED re-applying trusted devices"; exit 1; }
psql_q -c "INSERT INTO public.clients (name, client_password) VALUES ('Plain', 'plain-pass')" >/dev/null
psql_q -f "$mig/20261206140000_login_password_hashes.sql" >/dev/null || { echo "FAILED applying password hashes"; exit 1; }
psql_q -f "$mig/20261206140000_login_password_hashes.sql" >/dev/null || { echo "FAILED re-applying password hashes"; exit 1; }
for t in test_portal_secrets.sql test_trusted_devices.sql test_password_hashes.sql; do
  psql_q -f "$here/$t" >/dev/null && echo "ok   $t"
done
