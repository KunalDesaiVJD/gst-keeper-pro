-- Login password hashes out of the public key's reach (6 Dec 2026).
--
-- Before: the anon key (in every browser) could read profiles.password and
-- clients.client_password, and write them, so anyone could read the hashes
-- (and 50 clients' passwords stored as plain text) or set a known hash on an
-- account. Read docs/LOGIN_SECURITY.md §9.
--
-- After:
-- 1. Every plain-text value in those columns is hashed in place (bcrypt), so
--    the same password keeps working and nothing readable is left.
-- 2. The public key (anon, authenticated) may SELECT every column of
--    clients and profiles except those two (column grants). The sign-in and
--    password functions are SECURITY DEFINER and read them as their owner,
--    unchanged. So `select('*')` on clients / profiles fails for the app: name
--    the columns. A migration that adds a column to clients or profiles must
--    end with `SELECT public.login_hash_columns_regrant();` (an event trigger
--    does it by itself where the database allows one).
-- 3. A trigger refuses any change of a password column made directly with the
--    public key (only the password functions, which run as their owner, may),
--    and hashes any plain-text value a new row brings (Add client, bulk add).
--
-- Tenant-neutral. Idempotent: safe to run again in the SQL editor.

-- ── 1. Hash what is still plain text ────────────────────────────────────────
DO $$
DECLARE
  t text;
  v_disabled text[] := '{}';
BEGIN
  -- The clients triggers that would stamp or log this one-time change.
  FOREACH t IN ARRAY ARRAY['a_client_portal_secret_move', 'trg_clients_notices_switches', 'update_clients_updated_at',
                           'client_password_email_changed', 'gst_change_log_upd'] LOOP
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.clients'::regclass AND tgname = t AND NOT tgisinternal) THEN
      EXECUTE format('ALTER TABLE public.clients DISABLE TRIGGER %I', t);
      v_disabled := v_disabled || t;
    END IF;
  END LOOP;
  UPDATE public.clients SET client_password = extensions.crypt(client_password, extensions.gen_salt('bf', 10))
   WHERE client_password IS NOT NULL AND client_password !~ '^\$2[abxy]\$\d\d\$';
  FOREACH t IN ARRAY v_disabled LOOP
    EXECUTE format('ALTER TABLE public.clients ENABLE TRIGGER %I', t);
  END LOOP;
END $$;
UPDATE public.profiles SET password = extensions.crypt(password, extensions.gen_salt('bf', 10))
 WHERE password IS NOT NULL AND password !~ '^\$2[abxy]\$\d\d\$';

-- ── 2. Writes: only the password functions; plain text is hashed ──────────
CREATE OR REPLACE FUNCTION public.login_password_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  v_col text := TG_ARGV[0];          -- 'password' (profiles) or 'client_password' (clients)
  v_new text := to_jsonb(NEW) ->> TG_ARGV[0];
BEGIN
  IF TG_OP = 'UPDATE' AND v_new IS DISTINCT FROM (to_jsonb(OLD) ->> v_col)
     AND current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'A password changes only through the password screens.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_new IS NOT NULL AND v_new !~ '^\$2[abxy]\$\d\d\$' THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(v_col, extensions.crypt(v_new, extensions.gen_salt('bf', 10))));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS a_login_password_guard ON public.profiles;
CREATE TRIGGER a_login_password_guard BEFORE INSERT OR UPDATE OF password ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.login_password_guard('password');
DROP TRIGGER IF EXISTS a_login_password_guard ON public.clients;
CREATE TRIGGER a_login_password_guard BEFORE INSERT OR UPDATE OF client_password ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.login_password_guard('client_password');

-- ── 3. Reads: every column but the hashes ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.login_hash_columns_regrant()
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  r record;
  v_cols text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('clients', 'client_password'), ('profiles', 'password')) AS x(tbl, hidden) LOOP
    IF to_regclass('public.' || r.tbl) IS NULL THEN CONTINUE; END IF;
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO v_cols
      FROM pg_attribute a
     WHERE a.attrelid = ('public.' || r.tbl)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> r.hidden;
    EXECUTE format('REVOKE SELECT ON public.%I FROM anon, authenticated', r.tbl);
    EXECUTE format('REVOKE SELECT (%I) ON public.%I FROM anon, authenticated', r.hidden, r.tbl);
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO anon, authenticated', v_cols, r.tbl);
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.login_hash_columns_regrant() FROM PUBLIC, anon, authenticated;
SELECT public.login_hash_columns_regrant();

-- Where the database allows event triggers: a column added to clients or
-- profiles is readable at once. Skipped quietly where it does not.
CREATE OR REPLACE FUNCTION public.login_hash_columns_on_ddl()
RETURNS event_trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands() c
              WHERE c.object_type = 'table' AND c.object_identity IN ('public.clients', 'public.profiles')) THEN
    PERFORM public.login_hash_columns_regrant();
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'login_hash_columns_regrant: %', SQLERRM;
END;
$$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'login_hash_columns_on_ddl') THEN
    CREATE EVENT TRIGGER login_hash_columns_on_ddl ON ddl_command_end WHEN TAG IN ('ALTER TABLE')
      EXECUTE FUNCTION public.login_hash_columns_on_ddl();
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Event trigger not allowed here (%): run SELECT public.login_hash_columns_regrant(); after adding a column to clients or profiles.', SQLERRM;
END $$;

-- ── Check ───────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF has_column_privilege('anon', 'public.clients', 'client_password', 'SELECT')
     OR has_column_privilege('anon', 'public.profiles', 'password', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.clients', 'name', 'SELECT') THEN
    RAISE EXCEPTION 'login_password_hashes: the column grants did not take.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients WHERE client_password !~ '^\$2[abxy]\$\d\d\$')
     OR EXISTS (SELECT 1 FROM public.profiles WHERE password !~ '^\$2[abxy]\$\d\d\$') THEN
    RAISE EXCEPTION 'login_password_hashes: a plain-text password is left.';
  END IF;
END $$;
