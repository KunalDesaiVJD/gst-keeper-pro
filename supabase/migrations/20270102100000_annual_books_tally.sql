-- GSTR-9 / 9C: a client's books read from Tally by the GST Keeper Helper (Kunal, 1 Jan 2027;
-- docs/GSTR9_9C_WORKINGS.md section 82, helper/src/main/tally.ts, src/lib/gstr9/books/).
--
--  1. tally_company_matches: which Tally company is which client, confirmed once by a person. The GSTIN must
--     be the client's (or, when Tally holds none, the PAN with a reason).
--  2. annual_books_reads: one read of one FY; annual_books_ledgers: its ledgers with month-wise movement;
--     annual_books_chunks: its entries. Staff read them; only the functions below write them.
--  3. A read is "complete" only when every month is in, every entry balances and every ledger's opening
--     balance plus its entries is the closing balance Tally shows. Decided here, never by the page.
--  4. annual_books_ticket: what the Helper may read, answered only to a paired PC. The Helper never takes a
--     company or GSTIN from the page.
--  5. Duties match_tally_company and read_tally_books, ticked once for the Firm Admin and the GST Manager.
--
-- Nothing here changes a working. Safe to run twice. Names no address, firm or row id.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.gst_require(text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regprocedure('public.live_attach(text, text)') IS NULL OR to_regprocedure('public.gst_require_not_phone()') IS NULL THEN
    RAISE EXCEPTION 'Run 20261222130000_live_updates.sql and 20261219230500_phone_app_foundations.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tally_company_matches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  company_guid    text NOT NULL CHECK (length(company_guid) BETWEEN 1 AND 200),
  company_name    text NOT NULL CHECK (length(company_name) BETWEEN 1 AND 300),
  gstin           text NOT NULL,
  matched_on      text NOT NULL CHECK (matched_on IN ('gstin', 'pan')),
  reason          text,
  matched_by      uuid,
  matched_by_name text,
  matched_at      timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  removed_by_name text
);
CREATE UNIQUE INDEX IF NOT EXISTS tally_company_matches_one ON public.tally_company_matches (client_id) WHERE removed_at IS NULL;
COMMENT ON TABLE public.tally_company_matches IS 'Which Tally company is which client, confirmed by a person. Written only by tally_company_match / tally_company_unmatch.';
ALTER TABLE public.tally_company_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tally_company_matches FROM anon, authenticated;
GRANT SELECT ON public.tally_company_matches TO anon, authenticated;
GRANT ALL ON public.tally_company_matches TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.tally_company_matches;
CREATE POLICY gst_session_staff_read ON public.tally_company_matches FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.tally_company_matches;
CREATE POLICY staff_client_scope_guard ON public.tally_company_matches AS RESTRICTIVE FOR ALL TO public
  USING (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))))
  WITH CHECK (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))));
SELECT public.live_attach('tally_company_matches', 'annual');

CREATE TABLE IF NOT EXISTS public.annual_books_reads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year  text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  match_id        uuid NOT NULL REFERENCES public.tally_company_matches(id) ON DELETE CASCADE,
  company_name    text NOT NULL,
  gstin           text NOT NULL,
  status          text NOT NULL DEFAULT 'reading' CHECK (status IN ('reading', 'complete', 'untied', 'stopped')),
  months_done     text[] NOT NULL DEFAULT '{}',
  entries         integer NOT NULL DEFAULT 0,
  checks          jsonb NOT NULL DEFAULT '{}'::jsonb,
  note            text,
  started_by      uuid,
  started_by_name text,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX IF NOT EXISTS annual_books_reads_client ON public.annual_books_reads (client_id, financial_year, started_at DESC);
COMMENT ON TABLE public.annual_books_reads IS 'One reading of a client''s books for a FY from Tally. status is decided by annual_books_read_finish.';
ALTER TABLE public.annual_books_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_books_reads FROM anon, authenticated;
GRANT SELECT ON public.annual_books_reads TO anon, authenticated;
GRANT ALL ON public.annual_books_reads TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_books_reads;
CREATE POLICY gst_session_staff_read ON public.annual_books_reads FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_books_reads;
CREATE POLICY staff_client_scope_guard ON public.annual_books_reads AS RESTRICTIVE FOR ALL TO public
  USING (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))))
  WITH CHECK (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))));
SELECT public.live_attach('annual_books_reads', 'annual');

CREATE TABLE IF NOT EXISTS public.annual_books_ledgers (
  read_id     uuid NOT NULL REFERENCES public.annual_books_reads(id) ON DELETE CASCADE,
  client_id   uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  name        text NOT NULL,
  path        text[] NOT NULL DEFAULT '{}',
  opening     numeric NOT NULL DEFAULT 0,
  closing     numeric NOT NULL DEFAULT 0,
  gstin       text,
  duty_head   text,
  tax_type    text,
  moved       numeric NOT NULL DEFAULT 0,
  diff        numeric NOT NULL DEFAULT 0,
  debits      numeric[] NOT NULL DEFAULT '{0,0,0,0,0,0,0,0,0,0,0,0}',
  credits     numeric[] NOT NULL DEFAULT '{0,0,0,0,0,0,0,0,0,0,0,0}',
  PRIMARY KEY (read_id, name)
);
COMMENT ON TABLE public.annual_books_ledgers IS 'Ledgers of a Tally read, debit plus. opening, closing, moved and diff are of the whole company; debits / credits (April to March) are of the client''s GSTIN.';
ALTER TABLE public.annual_books_ledgers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_books_ledgers FROM anon, authenticated;
GRANT SELECT ON public.annual_books_ledgers TO anon, authenticated;
GRANT ALL ON public.annual_books_ledgers TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_books_ledgers;
CREATE POLICY gst_session_staff_read ON public.annual_books_ledgers FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_books_ledgers;
CREATE POLICY staff_client_scope_guard ON public.annual_books_ledgers AS RESTRICTIVE FOR ALL TO public
  USING (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))))
  WITH CHECK (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))));

CREATE TABLE IF NOT EXISTS public.annual_books_chunks (
  read_id    uuid NOT NULL REFERENCES public.annual_books_reads(id) ON DELETE CASCADE,
  client_id  uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  month      text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  seq        integer NOT NULL CHECK (seq >= 0),
  vouchers   jsonb NOT NULL CHECK (jsonb_typeof(vouchers) = 'array' AND jsonb_array_length(vouchers) <= 500),
  company    jsonb NOT NULL DEFAULT '{}'::jsonb,
  meta       jsonb NOT NULL DEFAULT '{}'::jsonb,
  mine       jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (read_id, month, seq)
);
COMMENT ON TABLE public.annual_books_chunks IS 'Entries of a Tally read, up to 500 a row: {g guid, d date, t type, b base type, n number, p party, pg its GSTIN, cg our GSTIN, ps place, r reference, x narration, e [[ledger, debit plus]]}. company = {ledger: net} of every registration, mine = {ledger: [debit, credit]} of these entries.';
ALTER TABLE public.annual_books_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_books_chunks FROM anon, authenticated;
GRANT SELECT ON public.annual_books_chunks TO anon, authenticated;
GRANT ALL ON public.annual_books_chunks TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_books_chunks;
CREATE POLICY gst_session_staff_read ON public.annual_books_chunks FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_books_chunks;
CREATE POLICY staff_client_scope_guard ON public.annual_books_chunks AS RESTRICTIVE FOR ALL TO public
  USING (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))))
  WITH CHECK (((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))));

-- What the Helper may read. No policies: reached only through the functions.
CREATE TABLE IF NOT EXISTS public.annual_books_tickets (
  hash       text PRIMARY KEY,
  read_id    uuid NOT NULL REFERENCES public.annual_books_reads(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.annual_books_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_books_tickets FROM anon, authenticated;
GRANT ALL ON public.annual_books_tickets TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Duties (mirror src/lib/duties/catalog.ts; scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('match_tally_company', 'annual', 'Match a Tally company to a client', 'sensitive', 'module_annual_return', 'Confirm which company open in Tally is which client, so its books can be read for GSTR-9 / 9C, or take the match off', 482),
  ('read_tally_books', 'annual', 'Read Tally and prepare 9/9C', 'sensitive', 'module_annual_return', 'Read a matched client''s ledgers, entries and narrations from Tally on this PC into its GSTR-9 / 9C working', 483)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'match_tally_company'), ('gst_manager', 'match_tally_company'),
  ('firm_admin', 'read_tally_books'), ('gst_manager', 'read_tally_books')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('match_tally_company', 'read_tally_books');

-- ---------------------------------------------------------------------------
-- 3. Who may, on which client
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_books__allow(p_duty text, p_client_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text;
BEGIN
  PERFORM public.gst_require_not_phone();
  PERFORM public.gst_require(p_duty, p_client_id);
  IF p_client_id IS NULL OR NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name FROM public.profiles WHERE user_id = public.gst_verified_actor() LIMIT 1;
  RETURN COALESCE(v_name, 'Staff');
END $$;
REVOKE ALL ON FUNCTION public.annual_books__allow(text, uuid) FROM PUBLIC, anon, authenticated;

-- The read a save belongs to: still open, and the person may read this client's books.
CREATE OR REPLACE FUNCTION public.annual_books__open(p_read_id uuid)
RETURNS public.annual_books_reads LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_books_reads;
BEGIN
  SELECT * INTO r FROM public.annual_books_reads WHERE id = p_read_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'ANNUAL_BOOKS: this read is no longer there. Start again.' USING ERRCODE = 'P0001'; END IF;
  PERFORM public.annual_books__allow('read_tally_books', r.client_id);
  IF r.status <> 'reading' THEN RAISE EXCEPTION 'ANNUAL_BOOKS: this read is closed. Start again.' USING ERRCODE = 'P0001'; END IF;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION public.annual_books__open(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.annual_books__months(p_financial_year text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT array_agg(to_char(make_date(left(p_financial_year, 4)::int, 4, 1) + make_interval(months => i), 'YYYY-MM') ORDER BY i) FROM generate_series(0, 11) i;
$$;

-- ---------------------------------------------------------------------------
-- 4. The company match
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tally_company_match(
  p_client_id uuid, p_company_guid text, p_company_name text, p_gstins text[], p_pan text, p_reason text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_by    text := public.annual_books__allow('match_tally_company', p_client_id);
  v_gstin text;
  v_on    text;
  v_id    uuid;
BEGIN
  SELECT upper(btrim(gstin)) INTO v_gstin FROM public.clients WHERE id = p_client_id;
  IF COALESCE(v_gstin, '') = '' THEN RAISE EXCEPTION 'ANNUAL_BOOKS: this client has no GSTIN in GST Keeper.' USING ERRCODE = 'P0001'; END IF;
  IF cardinality(COALESCE(p_gstins, '{}')) > 0 THEN
    IF NOT (v_gstin = ANY (SELECT upper(btrim(g)) FROM unnest(p_gstins) g)) THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: this Tally company is of GSTIN %, not %. Open the right company.', array_to_string(p_gstins, ', '), v_gstin USING ERRCODE = 'P0001';
    END IF;
    v_on := 'gstin';
  ELSIF upper(btrim(COALESCE(p_pan, ''))) = substr(v_gstin, 3, 10) THEN
    IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: Tally holds no GSTIN for this company, only the PAN. Say how you know it is this client (at least 10 characters).' USING ERRCODE = 'P0001';
    END IF;
    v_on := 'pan';
  ELSE
    RAISE EXCEPTION 'ANNUAL_BOOKS: Tally holds neither this client''s GSTIN nor its PAN. Enter the GSTIN in the company''s GST details in Tally (F11), then match again.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tally_match:' || p_client_id::text, 0));
  UPDATE public.tally_company_matches SET removed_at = now(), removed_by_name = v_by WHERE client_id = p_client_id AND removed_at IS NULL;
  INSERT INTO public.tally_company_matches (client_id, company_guid, company_name, gstin, matched_on, reason, matched_by, matched_by_name)
  VALUES (p_client_id, btrim(p_company_guid), btrim(p_company_name), v_gstin, v_on, NULLIF(btrim(COALESCE(p_reason, '')), ''), public.gst_verified_actor(), v_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.tally_company_unmatch(p_client_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_by text := public.annual_books__allow('match_tally_company', p_client_id);
BEGIN
  UPDATE public.tally_company_matches SET removed_at = now(), removed_by_name = v_by WHERE client_id = p_client_id AND removed_at IS NULL;
  UPDATE public.annual_books_reads SET status = 'stopped', note = 'The company match was taken off', finished_at = now()
   WHERE client_id = p_client_id AND status = 'reading';
END $$;

-- ---------------------------------------------------------------------------
-- 5. Reading
-- ---------------------------------------------------------------------------
-- A read stopped in the last day goes on where it stopped (its months stay); anything older starts afresh.
CREATE OR REPLACE FUNCTION public.annual_books_read_start(p_client_id uuid, p_financial_year text, p_fresh boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_by     text := public.annual_books__allow('read_tally_books', p_client_id);
  m        public.tally_company_matches;
  r        public.annual_books_reads;
  v_ticket text := encode(gen_random_bytes(24), 'hex');
BEGIN
  IF p_financial_year !~ '^\d{4}-\d{2}$' THEN RAISE EXCEPTION 'ANNUAL_BOOKS: bad financial year.' USING ERRCODE = 'P0001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('annual_books:' || p_client_id::text || ':' || p_financial_year, 0));
  SELECT x.* INTO m FROM public.tally_company_matches x JOIN public.clients c ON c.id = x.client_id AND upper(btrim(c.gstin)) = x.gstin
   WHERE x.client_id = p_client_id AND x.removed_at IS NULL;
  IF m.id IS NULL THEN RAISE EXCEPTION 'ANNUAL_BOOKS: match the Tally company to this client first.' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO r FROM public.annual_books_reads
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND status = 'reading' AND match_id = m.id
     AND started_at > now() - interval '1 day' AND NOT COALESCE(p_fresh, false)
   ORDER BY started_at DESC LIMIT 1;
  UPDATE public.annual_books_reads SET status = 'stopped', note = COALESCE(note, 'Another read was started'), finished_at = now()
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND status = 'reading' AND id IS DISTINCT FROM r.id;
  IF r.id IS NULL THEN
    INSERT INTO public.annual_books_reads (client_id, financial_year, match_id, company_name, gstin, started_by, started_by_name)
    VALUES (p_client_id, p_financial_year, m.id, m.company_name, m.gstin, public.gst_verified_actor(), v_by) RETURNING * INTO r;
  END IF;
  DELETE FROM public.annual_books_tickets WHERE read_id = r.id OR expires_at < now();
  INSERT INTO public.annual_books_tickets (hash, read_id, user_id, expires_at)
  VALUES (encode(digest(v_ticket, 'sha256'), 'hex'), r.id, public.gst_verified_actor(), now() + interval '12 hours');
  RETURN jsonb_build_object('read_id', r.id, 'ticket', v_ticket, 'months_done', to_jsonb(r.months_done));
END $$;

-- Asked by the Helper itself, with the paired PC's key: which company, GSTIN and year this ticket is for.
CREATE OR REPLACE FUNCTION public.annual_books_ticket(p_ticket text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_device text := public.gst_device_key();
  d        public.extension_devices;
  k        public.annual_books_tickets;
  r        public.annual_books_reads;
  m        public.tally_company_matches;
BEGIN
  IF v_device IS NULL OR public.gst_session_token() IS NOT NULL THEN
    RAISE EXCEPTION 'Only a paired GST Keeper PC reads Tally.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM public.extension_devices WHERE key_hash = encode(digest(v_device, 'sha256'), 'hex');
  IF d.id IS NULL OR d.revoked_at IS NOT NULL OR NOT public.gst_is_staff() THEN
    RAISE EXCEPTION 'This PC is not paired with GST Keeper. Open GST Keeper and sign in.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO k FROM public.annual_books_tickets WHERE hash = encode(digest(COALESCE(p_ticket, ''), 'sha256'), 'hex') AND expires_at > now();
  SELECT * INTO r FROM public.annual_books_reads WHERE id = k.read_id AND status = 'reading';
  SELECT * INTO m FROM public.tally_company_matches WHERE id = r.match_id AND removed_at IS NULL;
  IF m.id IS NULL THEN RAISE EXCEPTION 'This Tally read is closed. Press Read Tally again.' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN jsonb_build_object('company_guid', m.company_guid, 'company_name', m.company_name, 'gstin', m.gstin, 'financial_year', r.financial_year);
END $$;

-- Groups and ledgers, in one go (kept again when a stopped read goes on).
CREATE OR REPLACE FUNCTION public.annual_books_save_masters(p_read_id uuid, p_groups jsonb, p_ledgers jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_books_reads := public.annual_books__open(p_read_id); n integer;
BEGIN
  DELETE FROM public.annual_books_ledgers WHERE read_id = r.id;
  WITH RECURSIVE g AS (SELECT DISTINCT ON (x->>'n') x->>'n' AS n, NULLIF(x->>'p', '') AS p FROM jsonb_array_elements(p_groups) x ORDER BY 1),
  tree AS (
    SELECT g.n, ARRAY[g.n] AS path FROM g WHERE g.p IS NULL OR g.p = g.n OR NOT EXISTS (SELECT 1 FROM g q WHERE q.n = g.p)
    UNION ALL
    SELECT g.n, tree.path || g.n FROM g JOIN tree ON tree.n = g.p WHERE NOT (g.n = ANY (tree.path)) AND cardinality(tree.path) < 30
  )
  INSERT INTO public.annual_books_ledgers (read_id, client_id, name, path, opening, closing, gstin, duty_head, tax_type)
  SELECT DISTINCT ON (x->>'n') r.id, r.client_id, x->>'n', COALESCE(tree.path, CASE WHEN COALESCE(x->>'p', '') = '' THEN '{}' ELSE ARRAY[x->>'p'] END),
         (x->>'o')::numeric, (x->>'c')::numeric, NULLIF(x->>'gstin', ''), NULLIF(x->>'head', ''), NULLIF(x->>'tax', '')
    FROM jsonb_array_elements(p_ledgers) x LEFT JOIN tree ON tree.n = x->>'p'
   WHERE COALESCE(x->>'n', '') <> '' ORDER BY x->>'n';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RAISE EXCEPTION 'ANNUAL_BOOKS: Tally gave no ledgers.' USING ERRCODE = 'P0001'; END IF;
  RETURN n;
END $$;

-- One batch of a month. The first batch of a month takes its place afresh.
CREATE OR REPLACE FUNCTION public.annual_books_save_entries(p_read_id uuid, p_month text, p_seq integer, p_vouchers jsonb, p_company jsonb, p_meta jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_books_reads := public.annual_books__open(p_read_id); v_mine jsonb;
BEGIN
  IF NOT (p_month = ANY (public.annual_books__months(r.financial_year))) THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: % is not a month of FY %.', p_month, r.financial_year USING ERRCODE = 'P0001';
  END IF;
  IF p_month = ANY (r.months_done) THEN RAISE EXCEPTION 'ANNUAL_BOOKS: % is already read.', p_month USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_vouchers) v WHERE left(v->>'d', 7) <> p_month OR COALESCE(v->>'cg', '') NOT IN ('', r.gstin)) THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: an entry of another month or GSTIN was sent.' USING ERRCODE = 'P0001';
  END IF;
  IF p_seq = 0 THEN DELETE FROM public.annual_books_chunks WHERE read_id = r.id AND month = p_month; END IF;
  SELECT COALESCE(jsonb_object_agg(l, jsonb_build_array(d, c)), '{}'::jsonb) INTO v_mine FROM (
    SELECT e->>0 AS l, sum(greatest((e->>1)::numeric, 0)) AS d, sum(greatest(-(e->>1)::numeric, 0)) AS c
      FROM jsonb_array_elements(p_vouchers) v, jsonb_array_elements(v->'e') e GROUP BY 1) s;
  INSERT INTO public.annual_books_chunks (read_id, client_id, month, seq, vouchers, company, meta, mine)
  VALUES (r.id, r.client_id, p_month, p_seq, p_vouchers, COALESCE(p_company, '{}'::jsonb), COALESCE(p_meta, '{}'::jsonb), v_mine);
END $$;

-- A month is done when as many entries are kept as the Helper counted for this GSTIN.
CREATE OR REPLACE FUNCTION public.annual_books_month_done(p_read_id uuid, p_month text, p_entries integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_books_reads := public.annual_books__open(p_read_id); n integer;
BEGIN
  IF p_month = ANY (r.months_done) THEN RETURN; END IF;
  IF NOT (p_month = ANY (public.annual_books__months(r.financial_year))) THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: % is not a month of FY %.', p_month, r.financial_year USING ERRCODE = 'P0001';
  END IF;
  SELECT COALESCE(sum(jsonb_array_length(vouchers)), 0) INTO n FROM public.annual_books_chunks WHERE read_id = r.id AND month = p_month;
  IF n <> p_entries THEN RAISE EXCEPTION 'ANNUAL_BOOKS: % was read in part (% of % entries). Read it again.', p_month, n, p_entries USING ERRCODE = 'P0001'; END IF;
  UPDATE public.annual_books_reads SET months_done = array_append(months_done, p_month), entries = entries + n WHERE id = r.id;
END $$;

CREATE OR REPLACE FUNCTION public.annual_books_read_finish(p_read_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r         public.annual_books_reads := public.annual_books__open(p_read_id);
  v_months  text[] := public.annual_books__months(r.financial_year);
  v_missing int;
  v_checks  jsonb;
  v_ok      boolean;
BEGIN
  SELECT count(*) INTO v_missing FROM unnest(v_months) m WHERE NOT (m = ANY (r.months_done));
  IF v_missing > 0 THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: not every month is read yet (% left).', v_missing USING ERRCODE = 'P0001';
  END IF;

  -- The whole company: opening + entries against Tally's own closing. Tally works out stock value and the
  -- year's profit by itself, so those two are never compared.
  UPDATE public.annual_books_ledgers a
     SET moved = q.n,
         diff = CASE WHEN 'Stock-in-Hand' = ANY (a.path) OR a.name = 'Profit & Loss A/c' THEN 0 ELSE round(a.opening + q.n - a.closing, 2) END
    FROM (SELECT b.name, round(COALESCE(sum(k.value::numeric), 0), 2) AS n
            FROM public.annual_books_ledgers b
            LEFT JOIN (SELECT e.key, e.value FROM public.annual_books_chunks c, jsonb_each_text(c.company) e WHERE c.read_id = r.id) k ON k.key = b.name
           WHERE b.read_id = r.id GROUP BY b.name) q
   WHERE a.read_id = r.id AND a.name = q.name;

  -- The client's GSTIN, month by month.
  UPDATE public.annual_books_ledgers a SET debits = y.d, credits = y.c
    FROM (SELECT l, array_agg(d ORDER BY i) AS d, array_agg(c ORDER BY i) AS c
            FROM (SELECT q.l, s.i, round(COALESCE(sum(m.d), 0), 2) AS d, round(COALESCE(sum(m.c), 0), 2) AS c
                    FROM (SELECT DISTINCT jsonb_object_keys(c.mine) AS l FROM public.annual_books_chunks c WHERE c.read_id = r.id) q
                   CROSS JOIN generate_series(1, 12) s(i)
                    LEFT JOIN (SELECT e.key AS l, array_position(v_months, c.month) AS i, (e.value->>0)::numeric AS d, (e.value->>1)::numeric AS c
                                 FROM public.annual_books_chunks c, jsonb_each(c.mine) e WHERE c.read_id = r.id) m ON m.l = q.l AND m.i = s.i
                   GROUP BY q.l, s.i) z
           GROUP BY l) y
   WHERE a.read_id = r.id AND a.name = y.l;

  SELECT jsonb_build_object(
    'untied', (SELECT count(*) FROM public.annual_books_ledgers WHERE read_id = r.id AND abs(diff) > 0.05),
    'untied_list', (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', name, 'diff', diff)), '[]') FROM (
        SELECT name, diff FROM public.annual_books_ledgers WHERE read_id = r.id AND abs(diff) > 0.05 ORDER BY abs(diff) DESC LIMIT 20) z),
    'unknown', (SELECT COALESCE(jsonb_agg(l), '[]') FROM (SELECT DISTINCT k.l FROM (
        SELECT jsonb_object_keys(c.company) AS l FROM public.annual_books_chunks c WHERE c.read_id = r.id) k
         WHERE NOT EXISTS (SELECT 1 FROM public.annual_books_ledgers b WHERE b.read_id = r.id AND b.name = k.l) LIMIT 20) z),
    'unbalanced', (SELECT COALESCE(sum((meta->>'unbalanced')::int), 0) FROM public.annual_books_chunks WHERE read_id = r.id),
    'unbalanced_list', (SELECT COALESCE(jsonb_agg(x), '[]') FROM (
        SELECT x FROM public.annual_books_chunks c, jsonb_array_elements(COALESCE(c.meta->'unbalanced_list', '[]')) x WHERE c.read_id = r.id LIMIT 20) z),
    'no_gstin', (SELECT COALESCE(sum((meta->>'no_gstin')::int), 0) FROM public.annual_books_chunks WHERE read_id = r.id),
    'others', (SELECT COALESCE(jsonb_object_agg(k, n), '{}') FROM (
        SELECT e.key AS k, sum(e.value::int) AS n FROM public.annual_books_chunks c, jsonb_each_text(COALESCE(c.meta->'others', '{}')) e WHERE c.read_id = r.id GROUP BY 1) z),
    'left_out', (SELECT COALESCE(jsonb_object_agg(k, n), '{}') FROM (
        SELECT e.key AS k, sum(e.value::int) AS n FROM public.annual_books_chunks c, jsonb_each_text(COALESCE(c.meta->'left_out', '{}')) e WHERE c.read_id = r.id GROUP BY 1) z),
    'ledgers', (SELECT count(*) FROM public.annual_books_ledgers WHERE read_id = r.id),
    'opening_gap', (SELECT round(COALESCE(sum(opening), 0), 2) FROM public.annual_books_ledgers WHERE read_id = r.id),
    'own', r.entries) INTO v_checks;

  -- An entry with no GSTIN matters only where the company holds several registrations.
  v_ok := (v_checks->>'untied')::int = 0 AND (v_checks->>'unbalanced')::int = 0 AND jsonb_array_length(v_checks->'unknown') = 0
          AND r.entries > 0 AND (v_checks->'others' = '{}'::jsonb OR (v_checks->>'no_gstin')::int = 0);
  UPDATE public.annual_books_reads SET status = CASE WHEN v_ok THEN 'complete' ELSE 'untied' END, checks = v_checks, finished_at = now() WHERE id = r.id;
  DELETE FROM public.annual_books_tickets WHERE read_id = r.id;
  -- The entries of the last two finished reads are kept (what changed since); older ones go.
  DELETE FROM public.annual_books_reads x
   WHERE x.client_id = r.client_id AND x.financial_year = r.financial_year AND x.status <> 'reading'
     AND x.id NOT IN (SELECT id FROM public.annual_books_reads WHERE client_id = r.client_id AND financial_year = r.financial_year AND status IN ('complete', 'untied')
                       ORDER BY finished_at DESC LIMIT 2);
  RETURN jsonb_build_object('status', CASE WHEN v_ok THEN 'complete' ELSE 'untied' END, 'checks', v_checks);
END $$;

-- The Helper or the person stopped: the months already in are kept for a day.
CREATE OR REPLACE FUNCTION public.annual_books_read_note(p_read_id uuid, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.annual_books_reads := public.annual_books__open(p_read_id);
BEGIN
  UPDATE public.annual_books_reads SET note = left(NULLIF(btrim(COALESCE(p_note, '')), ''), 500) WHERE id = r.id;
END $$;

-- ---------------------------------------------------------------------------
-- 6. The entries of a ledger, one month at a time
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_books_entries(p_read_id uuid, p_ledger text, p_month text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_client uuid;
BEGIN
  SELECT client_id INTO v_client FROM public.annual_books_reads WHERE id = p_read_id;
  IF v_client IS NULL OR NOT public.gst_is_staff() OR NOT public.gst_client_in_scope(v_client) THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('g', v->>'g', 'd', v->>'d', 't', v->>'t', 'n', v->>'n', 'p', v->>'p', 'x', v->>'x',
                   'a', (SELECT sum((e->>1)::numeric) FROM jsonb_array_elements(v->'e') e WHERE e->>0 = p_ledger), 'e', v->'e') ORDER BY v->>'d', v->>'n'), '[]')
            FROM public.annual_books_chunks c, jsonb_array_elements(c.vouchers) v
           WHERE c.read_id = p_read_id AND c.month = p_month AND c.mine ? p_ledger
             AND EXISTS (SELECT 1 FROM jsonb_array_elements(v->'e') e WHERE e->>0 = p_ledger));
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['tally_company_match(uuid, text, text, text[], text, text)', 'tally_company_unmatch(uuid)', 'annual_books_read_start(uuid, text, boolean)',
    'annual_books_ticket(text)', 'annual_books_save_masters(uuid, jsonb, jsonb)', 'annual_books_save_entries(uuid, text, integer, jsonb, jsonb, jsonb)',
    'annual_books_month_done(uuid, text, integer)', 'annual_books_read_finish(uuid)', 'annual_books_read_note(uuid, text)', 'annual_books_entries(uuid, text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO anon, authenticated, service_role', f);
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
