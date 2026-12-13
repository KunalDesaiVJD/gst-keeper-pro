-- White-label Phase 4 (15 Dec 2026): the licence, its limits, and the release
-- record. Read docs/WHITE_LABEL.md ("Phase 4") first.
--
-- On every database (the firm's own and each licensed firm's):
-- 1. tenant_licence: the one licence this copy runs under, exactly as signed
--    (Ed25519, by scripts/licence.mjs with the seller's private key, which never
--    enters any database). Installed only by tenant_licence_install (service
--    role / SQL editor, never the app's key); a licence for another project or
--    older than the one installed is refused. Every install is logged.
-- 2. licence_state(): what the app shows and obeys: unlicensed (no licence:
--    the seller's own database, no limits), active, grace (15 days after
--    expiry, still writable), read_only (after grace) or suspended.
-- 3. Enforcement, only on a database that holds a licence (so the firm's own
--    database gets no new trigger): a statement trigger on every public table
--    refuses writes when the licence is read_only / suspended (viewing,
--    exports, sign-in and document links stay open), and row triggers refuse a
--    client or a staff member beyond the licence's limits. An event trigger
--    puts the guard on tables created later.
--
-- On the seller's database (the control plane):
-- 4. subscriptions gets the release record: slug, Vercel project, ring,
--    modules, licence issued, last deploy. seller_subscription_release saves
--    the three the seller chooses. licence_keys holds the public half of each
--    signing key; the private half is in this database's Vault
--    (licence_signing_key_<key_id>), read only by scripts/licence.mjs through
--    the management API.
--
-- Idempotent: safe to run again.

-- ---------------------------------------------------------------------------
-- 1. The licence
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_licence (
  id            boolean PRIMARY KEY DEFAULT true CHECK (id),
  licence_text  text NOT NULL,            -- the exact signed bytes (canonical JSON)
  licence       jsonb NOT NULL,           -- the same, parsed
  signature     text NOT NULL,            -- base64 Ed25519 signature of licence_text
  key_id        text NOT NULL,            -- which public key (supabase/licence/public-keys.json)
  installed_at  timestamptz NOT NULL DEFAULT now(),
  installed_by  text NOT NULL DEFAULT current_user
);
ALTER TABLE public.tenant_licence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tenant_licence FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.tenant_licence_log (
  id            bigserial PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  by_role       text NOT NULL DEFAULT current_user,
  licence_id    text,
  licence       jsonb,
  key_id        text
);
ALTER TABLE public.tenant_licence_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tenant_licence_log FROM anon, authenticated;

-- Whether this copy may write. No licence = the seller's own database = yes.
CREATE OR REPLACE FUNCTION public.licence_writable()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN l.licence->>'status' = 'suspended' THEN false
      WHEN NULLIF(l.licence->>'expires_on', '') IS NULL THEN true
      ELSE (now() AT TIME ZONE 'Asia/Kolkata')::date
           <= (l.licence->>'expires_on')::date + COALESCE((l.licence->>'grace_days')::int, 15)
    END
    FROM public.tenant_licence l WHERE l.id), true);
$$;
REVOKE ALL ON FUNCTION public.licence_writable() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.licence_writable() TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.licence_state()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  l      public.tenant_licence%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_exp  date;
  v_grace int;
  v_state text;
BEGIN
  SELECT * INTO l FROM public.tenant_licence WHERE id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'unlicensed', 'writable', true);
  END IF;
  v_exp   := NULLIF(l.licence->>'expires_on', '')::date;
  v_grace := COALESCE((l.licence->>'grace_days')::int, 15);
  v_state := CASE
    WHEN l.licence->>'status' = 'suspended' THEN 'suspended'
    WHEN v_exp IS NULL OR v_today <= v_exp THEN 'active'
    WHEN v_today <= v_exp + v_grace THEN 'grace'
    ELSE 'read_only' END;
  RETURN jsonb_build_object(
    'state', v_state,
    'writable', v_state IN ('active', 'grace'),
    'licence_id', l.licence->>'licence_id',
    'firm', l.licence->>'firm',
    'plan', l.licence->>'plan',
    'starts_on', l.licence->>'starts_on',
    'expires_on', v_exp,
    'grace_until', v_exp + v_grace,
    'days_left', CASE WHEN v_exp IS NULL THEN NULL ELSE v_exp - v_today END,
    'max_staff', NULLIF(l.licence->>'max_staff', '')::int,
    'max_clients', NULLIF(l.licence->>'max_clients', '')::int,
    'modules', l.licence->'modules',
    'staff_count', (SELECT count(DISTINCT r.user_id) FROM public.user_roles r
                     WHERE r.role IN ('firm_admin', 'gst_manager', 'employee')),
    'client_count', (SELECT count(*) FROM public.clients),
    'installed_at', l.installed_at);
END;
$$;
REVOKE ALL ON FUNCTION public.licence_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.licence_state() TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Enforcement (attached only where a licence is installed)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.licence_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s jsonb;
BEGIN
  IF public.licence_writable() THEN
    RETURN NULL;
  END IF;
  s := public.licence_state();
  IF s->>'state' = 'suspended' THEN
    RAISE EXCEPTION 'GST Keeper is read-only: this firm''s licence is suspended. Viewing and export still work.'
      USING ERRCODE = 'insufficient_privilege', HINT = 'licence_read_only';
  END IF;
  RAISE EXCEPTION 'GST Keeper is read-only: the licence ended on % (grace to %). Viewing and export still work; renew to save again.',
    to_char((s->>'expires_on')::date, 'DD Mon YYYY'), to_char((s->>'grace_until')::date, 'DD Mon YYYY')
    USING ERRCODE = 'insufficient_privilege', HINT = 'licence_read_only';
END;
$$;

CREATE OR REPLACE FUNCTION public.licence_client_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max int;
BEGIN
  SELECT NULLIF(licence->>'max_clients', '')::int INTO v_max FROM public.tenant_licence WHERE id;
  IF v_max IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('licence_client_limit'));
    IF (SELECT count(*) FROM public.clients) >= v_max THEN
      RAISE EXCEPTION 'The licence allows % clients and all are in use. Ask for a larger plan to add more.', v_max
        USING ERRCODE = 'check_violation', HINT = 'licence_limit';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.licence_staff_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max int;
BEGIN
  IF NEW.role NOT IN ('firm_admin', 'gst_manager', 'employee') THEN
    RETURN NEW;
  END IF;
  SELECT NULLIF(licence->>'max_staff', '')::int INTO v_max FROM public.tenant_licence WHERE id;
  IF v_max IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('licence_staff_limit'));
    IF NOT EXISTS (SELECT 1 FROM public.user_roles r
                    WHERE r.user_id = NEW.user_id AND r.role IN ('firm_admin', 'gst_manager', 'employee'))
       AND (SELECT count(DISTINCT r.user_id) FROM public.user_roles r
             WHERE r.role IN ('firm_admin', 'gst_manager', 'employee')) >= v_max THEN
      RAISE EXCEPTION 'The licence allows % staff logins and all are in use. Remove one, or ask for a larger plan.', v_max
        USING ERRCODE = 'check_violation', HINT = 'licence_limit';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Tables a read-only firm must still write to: sign-in and its records, the
-- short links that exports and document views make, the change log, the
-- licence and ledger themselves, the assistant's token count.
CREATE OR REPLACE FUNCTION public.licence_guard_exempt(p_table text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_table LIKE 'auth\_%' OR p_table LIKE 'gst\_change\_log%' OR p_table LIKE 'tenant\_%'
      OR p_table IN ('admin_alerts', 'doc_links', 'doc_link_opens', 'app_migrations', 'assistant_usage');
$$;

-- Puts the guard and the limits on every public table. Only does so where a
-- licence is installed; returns how many tables carry the guard.
CREATE OR REPLACE FUNCTION public.licence_guard_attach()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t record;
  n int := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenant_licence WHERE id) THEN
    RETURN 0;
  END IF;
  FOR t IN
    SELECT c.relname
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r', 'p') AND NOT c.relispartition
       AND NOT public.licence_guard_exempt(c.relname)
  LOOP
    -- profiles / user_roles: a first sign-in changes its own password and flag,
    -- so only adding and removing people is held.
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_licence_write_guard'
                      AND tgrelid = format('public.%I', t.relname)::regclass) THEN
      EXECUTE format(
        'CREATE TRIGGER zz_licence_write_guard BEFORE %s ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.licence_write_guard()',
        CASE WHEN t.relname IN ('profiles', 'user_roles') THEN 'INSERT OR DELETE' ELSE 'INSERT OR UPDATE OR DELETE' END,
        t.relname);
    END IF;
    n := n + 1;
  END LOOP;

  IF to_regclass('public.clients') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_licence_client_limit' AND tgrelid = 'public.clients'::regclass) THEN
    CREATE TRIGGER zz_licence_client_limit BEFORE INSERT ON public.clients
      FOR EACH ROW EXECUTE FUNCTION public.licence_client_limit();
  END IF;
  IF to_regclass('public.user_roles') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_licence_staff_limit' AND tgrelid = 'public.user_roles'::regclass) THEN
    CREATE TRIGGER zz_licence_staff_limit BEFORE INSERT OR UPDATE OF role ON public.user_roles
      FOR EACH ROW EXECUTE FUNCTION public.licence_staff_limit();
  END IF;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.licence_guard_attach() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tenant_licence_install(p_licence_text text, p_signature text, p_key_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v   jsonb;
  old jsonb;
  v_ref text;
BEGIN
  BEGIN
    v := p_licence_text::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'The licence is not JSON.' USING ERRCODE = 'invalid_parameter_value';
  END;
  IF jsonb_typeof(v) <> 'object' OR v->>'v' IS DISTINCT FROM '1'
     OR NULLIF(v->>'licence_id', '') IS NULL OR NULLIF(v->>'firm', '') IS NULL
     OR NULLIF(v->>'project', '') IS NULL OR NULLIF(v->>'issued_at', '') IS NULL
     OR COALESCE(v->>'status', 'active') NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'The licence is missing v, licence_id, firm, project, issued_at or a valid status.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NULLIF(p_signature, '') IS NULL OR NULLIF(p_key_id, '') IS NULL THEN
    RAISE EXCEPTION 'A licence needs its signature and key id.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF to_regprocedure('public.tenant_supabase_url()') IS NOT NULL THEN
    v_ref := substring(public.tenant_supabase_url() FROM '^https://([a-z0-9]+)\.');
    IF v_ref IS NOT NULL AND v_ref <> v->>'project' THEN
      RAISE EXCEPTION 'This licence is for project %, not this one (%).', v->>'project', v_ref USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  SELECT licence INTO old FROM public.tenant_licence WHERE id FOR UPDATE;
  IF old IS NOT NULL AND (v->>'issued_at')::timestamptz < (old->>'issued_at')::timestamptz THEN
    RAISE EXCEPTION 'A newer licence (issued %) is already installed.', old->>'issued_at' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.tenant_licence (id, licence_text, licence, signature, key_id)
  VALUES (true, p_licence_text, v, p_signature, p_key_id)
  ON CONFLICT (id) DO UPDATE SET licence_text = EXCLUDED.licence_text, licence = EXCLUDED.licence,
    signature = EXCLUDED.signature, key_id = EXCLUDED.key_id, installed_at = now(), installed_by = current_user;
  INSERT INTO public.tenant_licence_log (licence_id, licence, key_id) VALUES (v->>'licence_id', v, p_key_id);
  PERFORM public.licence_guard_attach();
  RETURN public.licence_state();
END;
$$;
REVOKE ALL ON FUNCTION public.tenant_licence_install(text, text, text) FROM PUBLIC, anon, authenticated;

-- New tables get the guard as they are made (only where a licence is installed).
CREATE OR REPLACE FUNCTION public.licence_guard_on_ddl()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands()
              WHERE command_tag = 'CREATE TABLE' AND schema_name = 'public')
     AND EXISTS (SELECT 1 FROM public.tenant_licence WHERE id) THEN
    PERFORM public.licence_guard_attach();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'licence_guard_on_ddl') THEN
    CREATE EVENT TRIGGER licence_guard_on_ddl ON ddl_command_end
      WHEN TAG IN ('CREATE TABLE') EXECUTE FUNCTION public.licence_guard_on_ddl();
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Event trigger not allowed here: run SELECT public.licence_guard_attach() after creating tables.';
END $$;

-- A database that already holds a licence (re-run): attach to any new table.
DO $$ BEGIN PERFORM public.licence_guard_attach(); END $$;

-- ---------------------------------------------------------------------------
-- 4. The release record (the seller's database)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.subscriptions') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.subscriptions
    ADD COLUMN IF NOT EXISTS slug              text,
    ADD COLUMN IF NOT EXISTS vercel_project_id text,
    ADD COLUMN IF NOT EXISTS release_ring      integer NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS modules           text[],
    ADD COLUMN IF NOT EXISTS licence_id        text,
    ADD COLUMN IF NOT EXISTS licence_issued_at timestamptz,
    ADD COLUMN IF NOT EXISTS deployed_commit   text,
    ADD COLUMN IF NOT EXISTS deployed_at       timestamptz,
    ADD COLUMN IF NOT EXISTS release_status    text,
    ADD COLUMN IF NOT EXISTS release_note      text;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscriptions_slug_format') THEN
    ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_slug_format
      CHECK (slug IS NULL OR slug ~ '^[a-z][a-z0-9-]{1,30}$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscriptions_release_ring_range') THEN
    ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_release_ring_range
      CHECK (release_ring BETWEEN 1 AND 3);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscriptions_modules_known') THEN
    ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_modules_known
      CHECK (modules IS NULL OR modules <@ ARRAY['module_clients','module_2b','module_itc','module_rcm',
        'module_update_sheet','module_gstr1','module_gstr3b','module_filing_status','module_annual_return',
        'module_advances','module_builder','module_notices','module_reports','module_assistant']::text[]);
  END IF;
  CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_slug_uq ON public.subscriptions (slug) WHERE slug IS NOT NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.licence_keys (
  key_id      text PRIMARY KEY,
  public_key  text NOT NULL,          -- base64 SPKI DER of the Ed25519 public key
  created_at  timestamptz NOT NULL DEFAULT now(),
  retired_at  timestamptz
);
ALTER TABLE public.licence_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.licence_keys FROM anon, authenticated;

-- The seller's choices for a firm's releases and licence: its slug, ring and
-- modules (NULL = every module).
CREATE OR REPLACE FUNCTION public.seller_subscription_release(
  p_actor_id uuid, p_id uuid, p_slug text, p_release_ring integer, p_modules text[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.seller_require(p_actor_id);
  UPDATE public.subscriptions SET
    slug         = NULLIF(lower(btrim(p_slug)), ''),
    release_ring = COALESCE(p_release_ring, 1),
    modules      = CASE WHEN p_modules IS NULL OR cardinality(p_modules) = 0 THEN NULL ELSE p_modules END,
    updated_by   = p_actor_id,
    updated_at   = now()
  WHERE id = p_id AND database_kind = 'separate';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subscription not found, or it is the firm on this database.' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO public.subscription_log (actor_id, subscription_id, action, detail)
  VALUES (p_actor_id, p_id, 'release_settings',
          jsonb_build_object('slug', p_slug, 'release_ring', p_release_ring, 'modules', p_modules));
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Another firm already has the slug "%".', p_slug USING ERRCODE = 'unique_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.seller_subscription_release(uuid, uuid, text, integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seller_subscription_release(uuid, uuid, text, integer, text[]) TO anon, authenticated, service_role;
