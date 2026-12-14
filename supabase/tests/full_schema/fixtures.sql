-- People, clients, sign-in sessions and a paired device, made as the database
-- itself (no request headers: a trusted caller), and the test helpers.
-- Ids are derived from names (t.id('fa')) so the tests can name them.

CREATE SCHEMA IF NOT EXISTS t;
GRANT USAGE ON SCHEMA t TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION t.id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('fx:' || p)::uuid $$;
-- A session token / device key: long enough for gst_session_token() (32..512).
CREATE OR REPLACE FUNCTION t.tok(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'tok-' || p || '-' || md5('tok:' || p) $$;

CREATE OR REPLACE FUNCTION t.ok(p_cond boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'ASSERT FAILED: % (got %)', p_msg, COALESCE(p_cond::text, 'NULL'); END IF;
END $$;
CREATE OR REPLACE FUNCTION t.eq(p_got anyelement, p_want anyelement, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION 'ASSERT FAILED: % (got %, want %)', p_msg, p_got, p_want; END IF;
END $$;
-- Runs p_sql as the current role; passes only if it raises (and, when given, with that SQLSTATE).
CREATE OR REPLACE FUNCTION t.refused(p_sql text, p_msg text, p_state text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_state text; v_text text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_text = MESSAGE_TEXT;
    IF p_state IS NOT NULL AND v_state <> p_state THEN
      RAISE EXCEPTION 'ASSERT FAILED: % (refused with % "%", want %)', p_msg, v_state, v_text, p_state;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'ASSERT FAILED: % (was not refused)', p_msg;
END $$;
CREATE OR REPLACE FUNCTION t.passes(p_sql text, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_state text; v_text text;
BEGIN
  EXECUTE p_sql;
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_text = MESSAGE_TEXT;
  RAISE EXCEPTION 'ASSERT FAILED: % (refused with % "%")', p_msg, v_state, v_text;
END $$;
CREATE OR REPLACE FUNCTION t.n(p_sql text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v bigint; BEGIN EXECUTE 'SELECT count(*) FROM (' || p_sql || ') x' INTO v; RETURN v; END $$;

-- What PostgREST sets for a request (local to the transaction). Then SET LOCAL ROLE anon.
CREATE OR REPLACE FUNCTION t.req(p_headers jsonb DEFAULT '{}'::jsonb, p_role text DEFAULT 'anon',
                                 p_path text DEFAULT '/rest/v1/rpc/x', p_method text DEFAULT 'POST') RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.headers', p_headers::text, true),
         set_config('request.jwt.claims', jsonb_build_object('role', p_role)::text, true),
         set_config('request.path', p_path, true),
         set_config('request.method', p_method, true),
         set_config('gst_change_log.context', '', true);
$$;
CREATE OR REPLACE FUNCTION t.as_session(p text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('x-gst-session', t.tok(p)) $$;
CREATE OR REPLACE FUNCTION t.as_device(p text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('x-gst-device', t.tok(p)) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA t TO anon, authenticated, service_role;

-- Staff: Firm Admin, GST Manager, two employees (one with a role, one without)
SELECT set_config('app.staff_roles_write', 'on', false);
INSERT INTO public.profiles (user_id, first_name, email, password)
SELECT t.id(n), initcap(n) || ' Test', n || '@example.test', 'Pass-' || n || '-123'
  FROM unnest(ARRAY['fa', 'gm', 'emp', 'emp2']) n
ON CONFLICT DO NOTHING;
INSERT INTO public.user_roles (user_id, role, is_first_login)
VALUES (t.id('fa'), 'firm_admin', false), (t.id('gm'), 'gst_manager', false),
       (t.id('emp'), 'employee', false), (t.id('emp2'), 'employee', false)
ON CONFLICT DO NOTHING;
SELECT set_config('app.staff_roles_write', 'off', false);

INSERT INTO public.staff_positions (id, name, description, sort_order)
VALUES (t.id('pos_clerk'), 'Test clerk', 'fixture', 900) ON CONFLICT DO NOTHING;
INSERT INTO public.staff_position_permissions (position_id, permission_key)
VALUES (t.id('pos_clerk'), 'module_clients'), (t.id('pos_clerk'), 'view_change_history')
ON CONFLICT DO NOTHING;
UPDATE public.profiles SET position_id = t.id('pos_clerk') WHERE user_id = t.id('emp');

-- Clients A and B (approved), each with an Import 2B row
INSERT INTO public.clients (id, gstin, name, registration_date, client_user_id, client_password)
VALUES (t.id('cla'), '27AAAAA0000A1Z5', 'Client A Test', '2020-01-01', 'clienta', 'Pass-a-123'),
       (t.id('clb'), '27BBBBB0000B1Z5', 'Client B Test', '2020-01-01', 'clientb', 'Pass-b-123')
ON CONFLICT DO NOTHING;
UPDATE public.clients SET approval_status = 'approved' WHERE id IN (t.id('cla'), t.id('clb'));
INSERT INTO public.twob_import_docs (client_id, period_month, supplier_name, supplier_invoice_number, supplier_gstin)
VALUES (t.id('cla'), '04/2026', 'Supplier A', 'INV-A-1', '27CCCCC0000C1Z5'),
       (t.id('clb'), '04/2026', 'Supplier B', 'INV-B-1', '27DDDDD0000D1Z5');

-- Sign-in sessions (the token's SHA-256 is what is stored)
INSERT INTO public.auth_sessions (id, token_hash, user_kind, user_id, display_name)
SELECT t.id('s_' || n), encode(extensions.digest(t.tok(n), 'sha256'), 'hex'), k, u, n
  FROM (VALUES ('fa', 'staff', t.id('fa')), ('gm', 'staff', t.id('gm')), ('emp', 'staff', t.id('emp')),
               ('emp2', 'staff', t.id('emp2')), ('cla', 'client', t.id('cla')), ('clb', 'client', t.id('clb')),
               ('ended', 'staff', t.id('gm'))) v(n, k, u)
ON CONFLICT DO NOTHING;
UPDATE public.auth_sessions SET ended_at = now(), ended_reason = 'test' WHERE id = t.id('s_ended');

-- Paired devices: one live (paired by emp), one revoked (paired by gm)
INSERT INTO public.extension_devices (id, key_hash, label, paired_by, paired_by_name)
VALUES (t.id('dev'), encode(extensions.digest(t.tok('dev'), 'sha256'), 'hex'), 'Test Chrome', t.id('emp'), 'Emp Test'),
       (t.id('devx'), encode(extensions.digest(t.tok('devx'), 'sha256'), 'hex'), 'Revoked Chrome', t.id('gm'), 'Gm Test')
ON CONFLICT DO NOTHING;
UPDATE public.extension_devices SET revoked_at = now() WHERE id = t.id('devx');
