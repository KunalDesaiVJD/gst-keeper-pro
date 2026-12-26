-- A portal pull never costs data already held (26 Dec 2026, extension 0.21.13).
--
-- 1. What the ledgers did not keep: cess, date, reference and running balance
--    of the credit ledger; reference, period, interest, late fee, penalty and
--    other of the cash and liability ledgers, and the split per tax head.
-- 2. gst_filed_returns: a failed or empty pull written over a month that holds
--    good figures keeps the figures and is noted in last_error / last_error_at
--    (GSTR-1, 2A, 2B and 3B; the annual rows have their own rules).
-- 3. gst_pull_status + portal_pull_replace: the ledgers, challans, credit
--    reversal, RCM statement, refunds and DRC-03 record each try, and their old
--    rows go only in the transaction that brings the new ones.
-- 4. Refunds: the ledger a refund is claimed from and the amount sanctioned are
--    read from what the portal's own papers say.
-- Safe to run twice.

-- 1. Columns -----------------------------------------------------------------
ALTER TABLE public.gst_credit_ledger_transactions
  ADD COLUMN IF NOT EXISTS cess numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS entry_date date,
  ADD COLUMN IF NOT EXISTS reference_no text,
  ADD COLUMN IF NOT EXISTS balance numeric;

ALTER TABLE public.gst_cash_ledger_entries
  ADD COLUMN IF NOT EXISTS reference_no text,
  ADD COLUMN IF NOT EXISTS return_period text,
  ADD COLUMN IF NOT EXISTS interest numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS late_fee numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS other_amount numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS heads jsonb;

ALTER TABLE public.gst_liability_ledger_entries
  ADD COLUMN IF NOT EXISTS reference_no text,
  ADD COLUMN IF NOT EXISTS return_period text,
  ADD COLUMN IF NOT EXISTS interest numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS late_fee numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS other_amount numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS heads jsonb;

ALTER TABLE public.gst_filed_returns
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS last_error_at timestamptz;

COMMENT ON COLUMN public.gst_filed_returns.last_error IS
  'Why the latest pull did not replace the figures held here; cleared by the next good pull.';
COMMENT ON COLUMN public.gst_cash_ledger_entries.heads IS
  'Per tax head: {"igst":{"tx":0,"intr":0,"fee":0,"pen":0,"oth":0},...}; interest, late_fee, penalty and other_amount are its totals.';
COMMENT ON COLUMN public.gst_liability_ledger_entries.heads IS
  'Per tax head: {"igst":{"tx":0,"intr":0,"fee":0,"pen":0,"oth":0},...}; interest, late_fee, penalty and other_amount are its totals.';

-- The change log writes each table by a function made from its columns.
DO $$
BEGIN
  IF to_regproc('public.gst_change_log_attach') IS NOT NULL THEN
    PERFORM public.gst_change_log_attach('gst_credit_ledger_transactions');
    PERFORM public.gst_change_log_attach('gst_cash_ledger_entries');
    PERFORM public.gst_change_log_attach('gst_liability_ledger_entries');
    PERFORM public.gst_change_log_attach('gst_filed_returns', p_summary => '{full_json}', p_skip => '{pulled_at,last_error_at}');
  END IF;
END $$;

-- The credit ledger rows held before today keep the portal's whole table row
-- as their description: S.No, date, reference, period, words, then ten numbers
-- (IGST, CGST, SGST, cess, total of the entry, and the same five of the balance).
UPDATE public.gst_credit_ledger_transactions t
   SET cess = replace(x.a[4], ',', '')::numeric,
       balance = replace(x.a[10], ',', '')::numeric,
       entry_date = CASE WHEN x.d IS NOT NULL THEN to_date(x.d, 'DD/MM/YYYY') END,
       reference_no = x.r
  FROM (SELECT id,
               ARRAY(SELECT m[1] FROM regexp_matches(description, '(?:^|\s)(-?[0-9][0-9,]*\.[0-9]+)(?=\s|$)', 'g') m) AS a,
               substring(description FROM '(?:^|\s)((?:0[1-9]|[12][0-9]|3[01])/(?:0[1-9]|1[0-2])/20[0-9]{2})(?:\s|$)') AS d,
               substring(description FROM '(?:0[1-9]|[12][0-9]|3[01])/(?:0[1-9]|1[0-2])/20[0-9]{2}\s+([A-Z]{2}[A-Z0-9]{11,18})(?:\s|$)') AS r
          FROM public.gst_credit_ledger_transactions
         WHERE balance IS NULL AND description IS NOT NULL) x
 WHERE t.id = x.id AND cardinality(x.a) = 10;

-- 2. Good figures are never replaced by a failure -----------------------------
CREATE OR REPLACE FUNCTION public.gst_filed_json_hollow(p jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT p IS NULL OR jsonb_typeof(p) <> 'object' OR (p - '_gstk' - '_meta') = '{}'::jsonb
$$;

-- The documents of a GSTR-2A pull ({b2b:[{inv:[]}], cdn:[{nt:[]}], b2ba, cdna}).
CREATE OR REPLACE FUNCTION public.gst_filed_2a_docs(p jsonb)
RETURNS bigint
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(sum(CASE
           WHEN jsonb_typeof(c.value -> 'inv') = 'array' THEN jsonb_array_length(c.value -> 'inv')
           WHEN jsonb_typeof(c.value -> 'nt') = 'array' THEN jsonb_array_length(c.value -> 'nt')
           ELSE 0 END), 0)
    FROM unnest(ARRAY['b2b', 'cdn', 'b2ba', 'cdna']) s(k),
         LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p -> s.k) = 'array' THEN p -> s.k ELSE '[]'::jsonb END) c
$$;

-- Suppliers of a GSTR-2A pull that did not answer, and sections not read at all.
CREATE OR REPLACE FUNCTION public.gst_filed_2a_missing(p jsonb)
RETURNS bigint
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(sum(CASE WHEN jsonb_typeof(p #> ARRAY['_meta', k]) = 'array' THEN jsonb_array_length(p #> ARRAY['_meta', k]) ELSE 0 END), 0)
       + coalesce(sum(CASE WHEN coalesce(p #>> ARRAY['_meta', q], '') <> '' THEN 1000000 ELSE 0 END), 0)
    FROM (VALUES ('failedCtins', 'b2bProblem'), ('cdnFailedCtins', 'cdnProblem'),
                 ('b2baFailedCtins', 'b2baProblem'), ('cdnaFailedCtins', 'cdnaProblem')) v(k, q)
$$;

CREATE OR REPLACE FUNCTION public.gst_filed_returns_keep_good()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c_unproven constant text := 'Figures pulled (filing not confirmed)';
  v_fail_re constant text := '^(PULL FAILED|NOT FILED|NOT FOUND|NOT GENERATED|PENDING)';
  v_fail boolean := coalesce(NEW.status, '') ~* v_fail_re;
  v_try boolean := coalesce(NEW.status, '') ~* '^(PULL FAILED|PENDING)';
  v_held boolean;
  v_sum boolean;       -- the summary held is good
  v_full boolean;      -- the full JSON held is good
  v_why text;
BEGIN
  IF NEW.return_type NOT IN ('GSTR1', 'GSTR2A', 'GSTR2B', 'GSTR3B')
     OR coalesce(current_setting('gst.filed_returns_overwrite', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_try THEN NEW.last_error := NEW.status; NEW.last_error_at := now(); END IF;
    RETURN NEW;
  END IF;

  v_sum := NOT public.gst_filed_json_hollow(OLD.summary);
  v_full := NOT public.gst_filed_json_hollow(OLD.full_json);
  IF OLD.return_type = 'GSTR2A' THEN v_sum := public.gst_filed_2a_docs(OLD.summary) > 0; END IF;
  v_held := v_sum OR v_full;

  IF NOT v_held THEN
    -- No figures, but the portal confirmed the filing once: it stays filed.
    IF NEW.return_type IN ('GSTR1', 'GSTR3B') AND OLD.status ~* '^Filed' AND OLD.arn IS NOT NULL
       AND coalesce(NEW.status, '') !~* '^Filed' THEN
      NEW.last_error := NEW.status; NEW.last_error_at := now();
      NEW.status := OLD.status; NEW.arn := OLD.arn; NEW.filed_date := OLD.filed_date;
    ELSIF v_try THEN NEW.last_error := NEW.status; NEW.last_error_at := now();
    ELSE NEW.last_error := NULL; NEW.last_error_at := NULL; END IF;
    RETURN NEW;
  END IF;

  IF v_fail THEN
    v_why := NEW.status;
  ELSIF NEW.return_type = 'GSTR2A' THEN
    IF public.gst_filed_2a_docs(NEW.summary) = 0 THEN
      v_why := 'The latest pull brought no documents';
    ELSIF public.gst_filed_2a_docs(NEW.summary) < public.gst_filed_2a_docs(OLD.summary)
          AND public.gst_filed_2a_missing(NEW.summary) > public.gst_filed_2a_missing(OLD.summary) THEN
      v_why := 'The latest pull was less complete (suppliers that did not answer)';
    END IF;
  ELSIF NEW.return_type = 'GSTR2B' THEN
    IF public.gst_filed_json_hollow(NEW.summary) THEN
      v_why := 'The latest pull brought no figures';
    ELSIF OLD.summary ? 'docdata' AND NOT (NEW.summary ? 'docdata') THEN
      v_why := coalesce('The latest pull brought the summary only: ' || (NEW.summary #>> '{_gstk,problem}'),
                        'The latest pull brought the summary only');
    END IF;
  ELSIF NEW.return_type = 'GSTR3B' THEN
    IF public.gst_filed_json_hollow(NEW.summary) AND v_sum THEN
      v_why := 'The latest pull brought no figures';
    ELSIF OLD.status ~* '^Filed' AND coalesce(NEW.status, '') !~* '^Filed' THEN
      v_why := 'The latest pull read the return as "' || coalesce(NEW.status, 'no status') || '", not filed';
    END IF;
  END IF;

  IF v_why IS NOT NULL THEN
    -- A failed try may still bring a part this row never had: that part stays.
    IF v_sum OR public.gst_filed_json_hollow(NEW.summary) THEN NEW.summary := OLD.summary; END IF;
    IF v_full OR public.gst_filed_json_hollow(NEW.full_json) THEN
      NEW.full_json := OLD.full_json;
      NEW.full_json_pulled_at := OLD.full_json_pulled_at;
    END IF;
    NEW.status := CASE WHEN coalesce(OLD.status, '') !~* v_fail_re THEN OLD.status
                       WHEN OLD.return_type = 'GSTR2A' THEN 'Pulled'
                       WHEN OLD.return_type = 'GSTR2B' THEN 'Generated'
                       WHEN OLD.arn IS NOT NULL THEN 'Filed'
                       ELSE c_unproven END;
    NEW.pulled_at := OLD.pulled_at;
    NEW.arn := coalesce(OLD.arn, NEW.arn);
    NEW.filed_date := coalesce(OLD.filed_date, NEW.filed_date);
    NEW.last_error := v_why;
    NEW.last_error_at := now();
    RETURN NEW;
  END IF;

  NEW.last_error := NULL;
  NEW.last_error_at := NULL;

  IF NEW.return_type = 'GSTR1' THEN
    -- The summary and the documents come by different pulls: each is replaced
    -- only by a good one, and documents read in part never replace a full set.
    IF v_sum AND public.gst_filed_json_hollow(NEW.summary) THEN NEW.summary := OLD.summary; END IF;
    IF v_full AND (public.gst_filed_json_hollow(NEW.full_json)
                   OR ((NEW.full_json #>> '{_gstk,complete}') = 'false'
                       AND (OLD.full_json #>> '{_gstk,complete}') IS DISTINCT FROM 'false')) THEN
      IF NOT public.gst_filed_json_hollow(NEW.full_json) THEN
        NEW.last_error := 'The latest pull read the documents only in part';
        NEW.last_error_at := now();
        NEW.pulled_at := OLD.pulled_at;
      END IF;
      NEW.full_json := OLD.full_json;
      NEW.full_json_pulled_at := OLD.full_json_pulled_at;
    END IF;
    -- A filing the portal confirmed once stays confirmed.
    IF OLD.status ~* '^Filed' AND OLD.arn IS NOT NULL THEN
      NEW.arn := coalesce(NEW.arn, OLD.arn);
      NEW.filed_date := coalesce(NEW.filed_date, OLD.filed_date);
      IF coalesce(NEW.status, '') !~* '^Filed' THEN NEW.status := OLD.status; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- BEFORE triggers run by name: this one must see the row after gst_filed_returns_pull_stamp.
DROP TRIGGER IF EXISTS gst_filed_returns_z_keep_good ON public.gst_filed_returns;
CREATE TRIGGER gst_filed_returns_z_keep_good
  BEFORE INSERT OR UPDATE ON public.gst_filed_returns
  FOR EACH ROW EXECUTE FUNCTION public.gst_filed_returns_keep_good();

-- Rows whose good figures were already labelled by a later failure: the label
-- moves to last_error (the time is the row's last try, pulled_at stays).
-- The pull stamp is off meanwhile, or it would call this a new pull.
DO $$
BEGIN
PERFORM set_config('gst.filed_returns_overwrite', 'on', true);
ALTER TABLE public.gst_filed_returns DISABLE TRIGGER gst_filed_returns_pull_stamp;
UPDATE public.gst_filed_returns r
   SET last_error = r.status,
       last_error_at = r.updated_at,
       status = CASE WHEN r.return_type = 'GSTR2A' THEN 'Pulled'
                     WHEN r.return_type = 'GSTR2B' THEN 'Generated'
                     WHEN r.arn IS NOT NULL THEN 'Filed'
                     ELSE 'Figures pulled (filing not confirmed)' END
 WHERE r.return_type IN ('GSTR1', 'GSTR2A', 'GSTR2B', 'GSTR3B')
   AND r.status ~* '^(PULL FAILED|NOT FILED|NOT FOUND|NOT GENERATED|PENDING)'
   AND CASE WHEN r.return_type = 'GSTR2A' THEN public.gst_filed_2a_docs(r.summary) > 0
            ELSE NOT public.gst_filed_json_hollow(r.summary) OR NOT public.gst_filed_json_hollow(r.full_json) END;
UPDATE public.gst_filed_returns
   SET last_error = status, last_error_at = updated_at
 WHERE return_type IN ('GSTR1', 'GSTR2A', 'GSTR2B', 'GSTR3B') AND last_error IS NULL
   AND status ~* '^(PULL FAILED|PENDING)';
ALTER TABLE public.gst_filed_returns ENABLE TRIGGER gst_filed_returns_pull_stamp;
PERFORM set_config('gst.filed_returns_overwrite', 'off', true);
END $$;

-- 3. Each try of the other pulls ---------------------------------------------
CREATE TABLE IF NOT EXISTS public.gst_pull_status (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  area text NOT NULL CHECK (area IN ('credit_ledger', 'cash_ledger', 'liability_ledger', 'challans',
                                     'credit_reversal', 'rcm_statement', 'refunds', 'drc03')),
  period_key text NOT NULL,
  ok boolean NOT NULL,
  last_ok_at timestamptz,
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  error text,
  rows_saved integer,
  PRIMARY KEY (client_id, area, period_key)
);
COMMENT ON TABLE public.gst_pull_status IS
  'The latest try of each portal pull that has no status of its own. period_key: MM/YYYY (ledgers), YYYY-YYYY (credit_reversal, rcm_statement), all (challans, refunds, drc03). Written only by portal_pull_replace.';

ALTER TABLE public.gst_pull_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_pull_status FROM anon, authenticated;
GRANT SELECT ON public.gst_pull_status TO anon, authenticated;
GRANT ALL ON public.gst_pull_status TO service_role;
DROP POLICY IF EXISTS gst_pull_status_staff_read ON public.gst_pull_status;
CREATE POLICY gst_pull_status_staff_read ON public.gst_pull_status FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.gst_pull_status;
CREATE POLICY staff_client_scope_guard ON public.gst_pull_status AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))
          AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))
          AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));

-- live-tables
SELECT count(public.live_attach(t, a.area)) FROM (VALUES
  ('returns', 'gst_pull_status')
) a(area, names), LATERAL unnest(string_to_array(a.names, ' ')) t;
-- /live-tables

-- What is held today was a good pull at the time its rows say.
INSERT INTO public.gst_pull_status (client_id, area, period_key, ok, last_ok_at, last_attempt_at, rows_saved)
SELECT client_id, area, period_key, true, max(at), max(at), count(*)
  FROM (SELECT client_id, 'credit_ledger' AS area, period_month AS period_key, pulled_at AS at FROM public.gst_credit_ledger_transactions
        UNION ALL SELECT client_id, 'cash_ledger', period_month, pulled_at FROM public.gst_cash_ledger_entries
        UNION ALL SELECT client_id, 'liability_ledger', period_month, pulled_at FROM public.gst_liability_ledger_entries
        UNION ALL SELECT client_id, 'challans', 'all', pulled_at FROM public.gst_challans
        UNION ALL SELECT client_id, 'credit_reversal', financial_year, pulled_at FROM public.gst_credit_reversal_reclaim_entries
        UNION ALL SELECT client_id, 'rcm_statement', financial_year, pulled_at FROM public.gst_rcm_liability_itc_entries
        UNION ALL SELECT client_id, 'refunds', 'all', pulled_at FROM public.gst_refund_applications WHERE deleted_at IS NULL
        UNION ALL SELECT client_id, 'drc03', 'all', pulled_at FROM public.gst_drc03_filings) h
 WHERE client_id IS NOT NULL AND period_key IS NOT NULL
 GROUP BY 1, 2, 3
ON CONFLICT DO NOTHING;

-- The one door. p_error null: p_rows replace what is held for the client and
-- period, in one transaction. p_error given: nothing held is touched, the try
-- is recorded. For refunds and drc03 (saved by the notices sync, never wiped)
-- only the try is recorded; p_rows may be an array (its length is kept) or null.
CREATE OR REPLACE FUNCTION public.portal_pull_replace(
  p_area text, p_client_id uuid, p_period text, p_rows jsonb DEFAULT NULL, p_error text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_table text;
  v_period_col text;
  v_error text := NULLIF(left(btrim(coalesce(p_error, '')), 1000), '');
  v_now timestamptz := now();
  v_n integer;
  v_cols text;
  v_force jsonb;
  v_defaults jsonb := '{}'::jsonb;
BEGIN
  PERFORM public.gst_require_not_phone();
  IF NOT (public.gst_is_staff() OR public.gst_internal_call()) THEN
    RAISE EXCEPTION 'A portal pull is saved only for a signed-in staff member.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_client_id IS NULL OR NOT public.gst_client_in_scope(p_client_id)
     OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_client_id) THEN
    RAISE EXCEPTION 'This client is not open to you.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  CASE p_area
    WHEN 'credit_ledger' THEN v_table := 'gst_credit_ledger_transactions'; v_period_col := 'period_month';
    WHEN 'cash_ledger' THEN v_table := 'gst_cash_ledger_entries'; v_period_col := 'period_month';
    WHEN 'liability_ledger' THEN v_table := 'gst_liability_ledger_entries'; v_period_col := 'period_month';
    WHEN 'credit_reversal' THEN v_table := 'gst_credit_reversal_reclaim_entries'; v_period_col := 'financial_year';
    WHEN 'rcm_statement' THEN v_table := 'gst_rcm_liability_itc_entries'; v_period_col := 'financial_year';
    WHEN 'challans' THEN v_table := 'gst_challans';
    WHEN 'refunds', 'drc03' THEN NULL;
    ELSE RAISE EXCEPTION 'Unknown pull "%".', p_area USING ERRCODE = 'invalid_parameter_value';
  END CASE;
  IF (v_period_col = 'period_month' AND coalesce(p_period, '') !~ '^(0[1-9]|1[0-2])/20[0-9]{2}$')
     OR (v_period_col = 'financial_year' AND coalesce(p_period, '') !~ '^20[0-9]{2}-(20)?[0-9]{2}$')
     OR (v_period_col IS NULL AND coalesce(p_period, '') <> 'all') THEN
    RAISE EXCEPTION 'The period "%" does not fit this pull.', p_period USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('portal_pull:' || p_area || ':' || p_client_id || ':' || p_period, 0));

  IF v_error IS NULL AND v_table IS NOT NULL THEN
    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
      RAISE EXCEPTION 'The pull sent no rows to save.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'object') THEN
      RAISE EXCEPTION 'A row of the pull is not a record.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_force := jsonb_build_object('client_id', p_client_id, 'pulled_at', v_now, 'created_at', v_now, 'updated_at', v_now);
    IF v_period_col IS NOT NULL THEN v_force := v_force || jsonb_build_object(v_period_col, p_period); END IF;
    IF p_area = 'credit_reversal' THEN v_defaults := '{"is_opening_balance": false}'::jsonb; END IF;
    IF p_area = 'credit_ledger' THEN v_defaults := '{"cess": 0}'::jsonb; END IF;
    IF p_area IN ('cash_ledger', 'liability_ledger') THEN
      v_defaults := '{"interest": 0, "late_fee": 0, "penalty": 0, "other_amount": 0}'::jsonb;
    END IF;
    EXECUTE format('DELETE FROM public.%I WHERE client_id = $1', v_table)
            || CASE WHEN v_period_col IS NOT NULL THEN format(' AND %I = $2', v_period_col) ELSE '' END
      USING p_client_id, p_period;
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_cols
      FROM pg_attribute
     WHERE attrelid = ('public.' || v_table)::regclass AND attnum > 0 AND NOT attisdropped
       AND attgenerated = '' AND attname <> 'id';
    EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_array_elements($1) e, '
                   'LATERAL jsonb_populate_record(NULL::public.%1$I, $2 || jsonb_strip_nulls(e - ''id'') || $3) r', v_table, v_cols)
      USING p_rows, v_defaults, v_force;
    GET DIAGNOSTICS v_n = ROW_COUNT;
  ELSIF v_error IS NULL AND jsonb_typeof(p_rows) = 'array' THEN
    v_n := jsonb_array_length(p_rows);
  END IF;

  INSERT INTO public.gst_pull_status AS s (client_id, area, period_key, ok, last_ok_at, last_attempt_at, error, rows_saved)
  VALUES (p_client_id, p_area, p_period, v_error IS NULL, CASE WHEN v_error IS NULL THEN v_now END, v_now, v_error, v_n)
  ON CONFLICT (client_id, area, period_key) DO UPDATE
    SET ok = excluded.ok,
        last_ok_at = CASE WHEN excluded.ok THEN excluded.last_ok_at ELSE s.last_ok_at END,
        last_attempt_at = excluded.last_attempt_at,
        error = excluded.error,
        rows_saved = CASE WHEN excluded.ok THEN excluded.rows_saved ELSE s.rows_saved END;
  RETURN jsonb_build_object('ok', v_error IS NULL, 'rows', v_n, 'kept', v_error IS NOT NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.portal_pull_replace(text, uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.portal_pull_replace(text, uuid, text, jsonb, text) TO anon, authenticated, service_role;

-- 4. Refunds: ledger and sanctioned amount from the portal's own papers --------
CREATE OR REPLACE FUNCTION public.gst_refund_derive()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_debit text;
  v_order numeric;
  v_prov numeric;
BEGIN
  -- Excess cash balance is the cash ledger; the accumulated-credit refunds are
  -- the credit ledger; else the ledger is named by the debit entry of the RFD-01.
  IF NEW.source_ledger IS NULL THEN
    NEW.source_ledger := CASE NEW.refund_type WHEN 'EXBCL' THEN 'Cash' WHEN 'INVITC' THEN 'ITC' WHEN 'EXPWOP' THEN 'ITC' END;
    IF NEW.source_ledger IS NULL AND NEW.arn IS NOT NULL THEN
      SELECT upper(f.raw_json ->> 'debitNo') INTO v_debit
        FROM public.gst_case_folder_items f
       WHERE f.client_id = NEW.client_id AND f.case_id = NEW.arn AND f.deleted_at IS NULL
         AND upper(f.folder_section) = 'APLCN' AND coalesce(f.raw_json ->> 'debitNo', '') <> ''
       LIMIT 1;
      NEW.source_ledger := CASE left(v_debit, 2) WHEN 'DI' THEN 'ITC' WHEN 'DC' THEN 'Cash' END;
    END IF;
    IF NEW.source_ledger IS NULL AND TG_OP = 'UPDATE' THEN NEW.source_ledger := OLD.source_ledger; END IF;
  END IF;

  -- RFD-06: provisional + granted by this order, all heads. Before it, RFD-04.
  IF NEW.arn IS NOT NULL THEN
    SELECT public.refund_order_amount(f.raw_json -> 'sdtls' -> 'sancordervo', 'provamt')
           + public.refund_order_amount(f.raw_json -> 'sdtls' -> 'sancordervo', 'grsamt')
      INTO v_order
      FROM public.gst_case_folder_items f
     WHERE f.client_id = NEW.client_id AND f.case_id = NEW.arn AND f.deleted_at IS NULL
       AND jsonb_typeof(f.raw_json #> '{sdtls,sancordervo,sancamtdtl}') = 'object'
     ORDER BY f.last_seen_at DESC, f.first_seen_at DESC LIMIT 1;
    IF v_order IS NULL THEN
      SELECT (SELECT sum(CASE WHEN v.value ~ '^\s*\d+(\.\d+)?\s*$' THEN btrim(v.value)::numeric ELSE 0 END)
                FROM jsonb_each_text(f.raw_json #> '{sdtls,proordervo,proamtdtl,provamt}') v)
        INTO v_prov
        FROM public.gst_case_folder_items f
       WHERE f.client_id = NEW.client_id AND f.case_id = NEW.arn AND f.deleted_at IS NULL
         AND jsonb_typeof(f.raw_json #> '{sdtls,proordervo,proamtdtl,provamt}') = 'object'
       ORDER BY f.last_seen_at DESC, f.first_seen_at DESC LIMIT 1;
    END IF;
    NEW.sanctioned_amount := coalesce(v_order, v_prov, NEW.sanctioned_amount);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_refund_derive() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS gst_refund_derive ON public.gst_refund_applications;
CREATE TRIGGER gst_refund_derive BEFORE INSERT OR UPDATE ON public.gst_refund_applications
  FOR EACH ROW EXECUTE FUNCTION public.gst_refund_derive();

-- An order that arrives after its application fills the application.
CREATE OR REPLACE FUNCTION public.gst_refund_papers_note()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.gst_refund_applications r
     SET source_ledger = r.source_ledger
   WHERE (r.client_id, r.arn) IN (
           SELECT n.client_id, n.case_id FROM new_items n
            WHERE jsonb_typeof(n.raw_json #> '{sdtls,sancordervo,sancamtdtl}') = 'object'
               OR jsonb_typeof(n.raw_json #> '{sdtls,proordervo,proamtdtl}') = 'object'
               OR coalesce(n.raw_json ->> 'debitNo', '') ~* '^(DI|DC)')
     AND (r.source_ledger IS NULL OR r.sanctioned_amount IS NULL
          OR EXISTS (SELECT 1 FROM new_items n WHERE n.client_id = r.client_id AND n.case_id = r.arn
                        AND jsonb_typeof(n.raw_json #> '{sdtls,sancordervo,sancamtdtl}') = 'object'
                        AND public.refund_order_amount(n.raw_json #> '{sdtls,sancordervo}', 'provamt')
                          + public.refund_order_amount(n.raw_json #> '{sdtls,sancordervo}', 'grsamt')
                          IS DISTINCT FROM r.sanctioned_amount));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_refund_papers_note() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS gst_refund_papers_ins ON public.gst_case_folder_items;
CREATE TRIGGER gst_refund_papers_ins AFTER INSERT ON public.gst_case_folder_items
  REFERENCING NEW TABLE AS new_items FOR EACH STATEMENT EXECUTE FUNCTION public.gst_refund_papers_note();
DROP TRIGGER IF EXISTS gst_refund_papers_upd ON public.gst_case_folder_items;
CREATE TRIGGER gst_refund_papers_upd AFTER UPDATE ON public.gst_case_folder_items
  REFERENCING NEW TABLE AS new_items FOR EACH STATEMENT EXECUTE FUNCTION public.gst_refund_papers_note();

-- The applications already held (the trigger fills them).
UPDATE public.gst_refund_applications r
   SET source_ledger = r.source_ledger
 WHERE r.source_ledger IS NULL OR r.sanctioned_amount IS NULL;
