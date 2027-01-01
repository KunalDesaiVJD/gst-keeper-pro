-- GSTR-9 / 9C prepared from Tally (docs/GSTR9_9C_WORKINGS.md §84): the draft and its one undo, what the client's
-- ledgers were answered to be (kept for the years after), the switch, and how long Tally entries are kept.
--
-- Needs 20270102100000. Safe to run twice. Names no address, firm or row id.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. The switch: until it is on, Prepare only compares and writes nothing
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_policy_defs (key, module, label, kind, allowed, default_value, per_client, locked, risk, help, sort) VALUES
  ('annual_draft_from_tally', 'Annual Return', 'Prepare 9/9C from Tally', 'choice', '{"values":["test","on"]}', '"test"', true, false,
   'On: staff with the duty "Read Tally and prepare 9/9C" can fill a working''s blank cells from the client''s Tally books. A person still reviews, marks prepared, verifies and locks.',
   'Test: the draft is worked out and compared with the working; nothing is written. On: it also fills the blanks, with one undo. Can be set for one client.', 106)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, label = excluded.label, kind = excluded.kind,
  allowed = excluded.allowed, default_value = excluded.default_value, per_client = excluded.per_client,
  locked = excluded.locked, risk = excluded.risk, help = excluded.help, sort = excluded.sort;
UPDATE public.gst_policy_defs SET enforced = true, enforced_where = 'annual_draft_apply()' WHERE key = 'annual_draft_from_tally';

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_ledger_choices (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  key       text NOT NULL CHECK (length(key) BETWEEN 3 AND 400),
  value     text NOT NULL CHECK (length(value) BETWEEN 1 AND 60),
  by_id     uuid,
  by_name   text,
  at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, key)
);
COMMENT ON TABLE public.annual_ledger_choices IS 'What a person said a Tally ledger of the client is (kind|ledger), used again next year. Written only by annual_draft_answer.';

CREATE TABLE IF NOT EXISTS public.annual_drafts (
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  read_id        uuid REFERENCES public.annual_books_reads(id) ON DELETE SET NULL,
  status         text NOT NULL CHECK (status IN ('live', 'undone')),
  written        jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary        jsonb NOT NULL DEFAULT '{}'::jsonb,
  ledgers        text[] NOT NULL DEFAULT '{}',
  by_id          uuid,
  by_name        text,
  at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, financial_year)
);
COMMENT ON TABLE public.annual_drafts IS 'The draft last put into a working from Tally: what it wrote (for the next run and Undo), from which read, the ledgers behind it. Written only by annual_draft_apply.';

ALTER TABLE public.annual_books_reads ADD COLUMN IF NOT EXISTS entries_deleted_at timestamptz;

DO $do$
DECLARE t text;
  g text := '((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))) AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))';
BEGIN
  FOREACH t IN ARRAY ARRAY['annual_ledger_choices', 'annual_drafts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS gst_session_staff_read ON public.%I', t);
    EXECUTE format('CREATE POLICY gst_session_staff_read ON public.%I FOR SELECT TO anon, authenticated USING ((SELECT public.gst_is_staff()))', t);
    EXECUTE format('DROP POLICY IF EXISTS staff_client_scope_guard ON public.%I', t);
    EXECUTE format('CREATE POLICY staff_client_scope_guard ON public.%I AS RESTRICTIVE FOR ALL TO public USING (%s) WITH CHECK (%s)', t, g, g);
  END LOOP;
END $do$;
SELECT public.live_attach('annual_ledger_choices', 'annual');
SELECT public.live_attach('annual_drafts', 'annual');

-- ---------------------------------------------------------------------------
-- 3. Answering, writing, undoing
-- ---------------------------------------------------------------------------
-- Unlike reading Tally, this works on a phone too: nothing reaches Tally or the portal.
CREATE OR REPLACE FUNCTION public.annual_draft__allow(p_client_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_name text;
BEGIN
  PERFORM public.gst_require('read_tally_books', p_client_id);
  IF p_client_id IS NULL OR public.gst_verified_actor() IS NULL OR NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name FROM public.profiles WHERE user_id = public.gst_verified_actor() LIMIT 1;
  RETURN COALESCE(v_name, 'Staff');
END $$;
REVOKE ALL ON FUNCTION public.annual_draft__allow(uuid) FROM PUBLIC, anon, authenticated;

-- p_answers: {key: value}; a null value takes the answer back.
CREATE OR REPLACE FUNCTION public.annual_draft_answer(p_client_id uuid, p_answers jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_by text := public.annual_draft__allow(p_client_id);
BEGIN
  IF jsonb_typeof(p_answers) <> 'object' THEN RAISE EXCEPTION 'ANNUAL_BOOKS: no answer was sent.' USING ERRCODE = 'P0001'; END IF;
  DELETE FROM public.annual_ledger_choices c USING jsonb_each(p_answers) a WHERE c.client_id = p_client_id AND c.key = a.key AND a.value = 'null'::jsonb;
  INSERT INTO public.annual_ledger_choices (client_id, key, value, by_id, by_name)
  SELECT p_client_id, a.key, a.value, public.gst_verified_actor(), v_by FROM jsonb_each_text(p_answers) a WHERE a.value IS NOT NULL
  ON CONFLICT (client_id, key) DO UPDATE SET value = excluded.value, by_id = excluded.by_id, by_name = excluded.by_name, at = now()
   WHERE annual_ledger_choices.value IS DISTINCT FROM excluded.value;
END $$;

-- The sheets and the draft's own record are saved together or not at all. p_read_id null: Undo.
-- Each sheet goes through save_annual_return_doc, so its version check, the freeze, the lock and the change log hold.
CREATE OR REPLACE FUNCTION public.annual_draft_apply(p_client_id uuid, p_financial_year text, p_read_id uuid, p_docs jsonb, p_draft jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_by   text := public.annual_draft__allow(p_client_id);
  v_read public.annual_books_reads;
  d      jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('annual_draft:' || p_client_id::text || ':' || p_financial_year, 0));
  IF p_read_id IS NOT NULL THEN
    IF public.gst_policy('annual_draft_from_tally', p_client_id) IS DISTINCT FROM '"on"'::jsonb THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: Prepare from Tally is in test for this client, so it writes nothing. It is switched on in Settings, Controls.' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_read FROM public.annual_books_reads
     WHERE client_id = p_client_id AND financial_year = p_financial_year AND status IN ('complete', 'untied') ORDER BY finished_at DESC LIMIT 1;
    IF v_read.id IS DISTINCT FROM p_read_id THEN RAISE EXCEPTION 'ANNUAL_BOOKS: Tally was read again meanwhile. Prepare again.' USING ERRCODE = 'P0001'; END IF;
    IF v_read.status <> 'complete' THEN RAISE EXCEPTION 'ANNUAL_BOOKS: the books do not tie, so nothing is prepared from them.' USING ERRCODE = 'P0001'; END IF;
    IF v_read.entries_deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ANNUAL_BOOKS: the Tally entries of this year were deleted after filing. Read Tally again.' USING ERRCODE = 'P0001'; END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.annual_drafts WHERE client_id = p_client_id AND financial_year = p_financial_year AND status = 'live') THEN
    RAISE EXCEPTION 'ANNUAL_BOOKS: there is no draft to undo.' USING ERRCODE = 'P0001';
  END IF;

  FOR d IN SELECT * FROM jsonb_array_elements(p_docs) LOOP
    IF NOT (d->>'key' = ANY (ARRAY['sales', 'purchases', 'duties_output', 'duties_input', 'rcm'])) THEN
      RAISE EXCEPTION 'ANNUAL_BOOKS: the draft does not write this sheet.' USING ERRCODE = 'P0001';
    END IF;
    PERFORM public.save_annual_return_doc(p_client_id, p_financial_year, d->>'key', d->'data', (d->>'version')::int, v_by, true,
      CASE WHEN p_read_id IS NULL THEN 'Undid Prepare from Tally' ELSE 'Prepared from Tally' END, NULL);
  END LOOP;

  INSERT INTO public.annual_drafts (client_id, financial_year, read_id, status, written, summary, ledgers, by_id, by_name, at)
  VALUES (p_client_id, p_financial_year, p_read_id, CASE WHEN p_read_id IS NULL THEN 'undone' ELSE 'live' END,
          CASE WHEN p_read_id IS NULL THEN '{}'::jsonb ELSE COALESCE(p_draft->'written', '{}'::jsonb) END, COALESCE(p_draft->'summary', '{}'::jsonb),
          CASE WHEN p_read_id IS NULL THEN '{}' ELSE ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_draft->'ledgers', '[]'::jsonb))) END,
          public.gst_verified_actor(), v_by, now())
  ON CONFLICT (client_id, financial_year) DO UPDATE SET read_id = excluded.read_id, status = excluded.status, written = excluded.written,
    summary = excluded.summary, ledgers = excluded.ledgers, by_id = excluded.by_id, by_name = excluded.by_name, at = excluded.at;
END $$;

-- ---------------------------------------------------------------------------
-- 4. A newer read never takes away the read a draft stands on
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.annual_books_keep_drafted()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- A client being deleted takes its reads along; the prune after a newer read leaves the drafted one.
  IF EXISTS (SELECT 1 FROM public.annual_drafts d JOIN public.clients c ON c.id = d.client_id WHERE d.read_id = OLD.id AND d.status = 'live') THEN RETURN NULL; END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.annual_books_keep_drafted() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS annual_books_keep_drafted ON public.annual_books_reads;
CREATE TRIGGER annual_books_keep_drafted BEFORE DELETE ON public.annual_books_reads FOR EACH ROW EXECUTE FUNCTION public.annual_books_keep_drafted();

-- ---------------------------------------------------------------------------
-- 5. 90 days after filing, the entries no figure stands on are deleted
-- ---------------------------------------------------------------------------
-- GSTR-9 filed 90 days ago, and GSTR-9C too; where no GSTR-9C is filed, not before 90 days after its due date
-- (31 December). The trial balance stays, and every entry touching a ledger of the draft.
CREATE OR REPLACE FUNCTION public.annual_books_retention()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n integer := 0; v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NOT public.gst_internal_call() THEN RAISE EXCEPTION 'Not for a person to run.' USING ERRCODE = 'insufficient_privilege'; END IF;
  FOR r IN
    SELECT b.id, COALESCE(d.ledgers, '{}') AS ledgers
      FROM public.annual_books_reads b
      JOIN LATERAL (SELECT max(f.filed_date::date) FILTER (WHERE public.annual_row_return(f.return_type) = 'GSTR-9') AS g9,
                           max(f.filed_date::date) FILTER (WHERE public.annual_row_return(f.return_type) = 'GSTR-9C') AS g9c
                      FROM public.gst_filed_returns f
                     WHERE f.client_id = b.client_id AND f.period_month = '03/' || (left(b.financial_year, 4)::int + 1)::text
                       AND f.return_type IN ('GSTR9_STATUS', 'GSTR9C_STATUS', 'GSTR9_CALC', 'GSTR9_FILED') AND public.annual_row_filed(f.status, f.arn)) f ON true
      LEFT JOIN public.annual_drafts d ON d.read_id = b.id AND d.status = 'live'
     WHERE b.entries_deleted_at IS NULL AND b.status <> 'reading'
       AND f.g9 <= v_today - 90
       AND COALESCE(f.g9c, make_date(left(b.financial_year, 4)::int + 1, 12, 31)) <= v_today - 90
     LIMIT 50
  LOOP
    UPDATE public.annual_books_chunks c
       SET vouchers = COALESCE((SELECT jsonb_agg(v ORDER BY o) FROM jsonb_array_elements(c.vouchers) WITH ORDINALITY x(v, o)
                                 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v->'e') e WHERE e->>0 = ANY (r.ledgers))), '[]'::jsonb)
     WHERE c.read_id = r.id;
    UPDATE public.annual_books_reads SET entries_deleted_at = now() WHERE id = r.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.annual_books_retention() FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'annual-books-retention') THEN
    PERFORM cron.schedule('annual-books-retention', '40 21 * * *', $c$SELECT public.annual_books_retention()$c$);
  END IF;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['annual_draft_answer(uuid, jsonb)', 'annual_draft_apply(uuid, text, uuid, jsonb, jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO anon, authenticated, service_role', f);
  END LOOP;
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';
