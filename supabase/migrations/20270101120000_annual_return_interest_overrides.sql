-- GSTR-9 / 9C Payables: an interest u/s 50 line left out for good, or its amount amended, by a person with
-- the duty and with a reason (Kunal, 1 Jan 2027; docs/GSTR9_9C_WORKINGS.md section 81,
-- src/lib/gstr9/autoInterest.ts).
--
--  1. annual_return_interest_overrides: one row per client, FY and interest line; staff read it. It is kept
--     outside annual_return_docs, so it stands through every recalculation and pull and is open on a
--     verified or locked working, until a person with the duty takes it off.
--  2. Duties exclude_annual_interest and amend_annual_interest (Settings, User Control, Roles &
--     Responsibilities), ticked once for the Firm Admin and the GST Manager.
--  3. annual_return_interest_override_set: the only write. Every change is in annual_return_change_log.
--  4. add_annual_return_setoff: a DRC-03 may also be used for the interest it paid, not only for its tax.
--     Everything else in it is as 20261218140000 left it.
--
-- Safe to run twice. Names no address, firm or row id.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.gst_require(text, uuid)') IS NULL OR to_regclass('public.gst_duties') IS NULL THEN
    RAISE EXCEPTION 'Run 20261217110000_duties.sql first.';
  END IF;
  IF to_regprocedure('public.live_attach(text, text)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261222130000_live_updates.sql first.';
  END IF;
  IF to_regprocedure('public.annual_return_3b_table_tax(jsonb, text)') IS NULL THEN
    RAISE EXCEPTION 'Run 20261126100000_annual_return_setoff_caps.sql first.';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. What a person decided on an interest line
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.annual_return_interest_overrides (
  client_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  line           text NOT NULL CHECK (line IN ('late3bInterest', 'outInterest', 'r86bInterest', 'itcInterest', 'r42Interest', 'r43Interest', 'carpetInterest', 'cg186Interest', 'woffInterest')),
  action         text NOT NULL CHECK (action IN ('exclude', 'amend')),
  igst           numeric NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cgst           numeric NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst           numeric NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  cess           numeric NOT NULL DEFAULT 0 CHECK (cess >= 0),
  reason         text NOT NULL CHECK (length(btrim(reason)) >= 10),
  computed       jsonb NOT NULL DEFAULT '{}'::jsonb,
  set_by         uuid,
  set_by_name    text,
  set_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, financial_year, line)
);
COMMENT ON TABLE public.annual_return_interest_overrides IS
  'GSTR-9 / 9C Payables: an interest line left out for good or its amount typed, with a reason (autoInterest.ts). Written only by annual_return_interest_override_set.';

ALTER TABLE public.annual_return_interest_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_return_interest_overrides FROM anon, authenticated;
GRANT SELECT ON public.annual_return_interest_overrides TO anon, authenticated;
GRANT ALL ON public.annual_return_interest_overrides TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_return_interest_overrides;
CREATE POLICY gst_session_staff_read ON public.annual_return_interest_overrides FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_return_interest_overrides;
CREATE POLICY staff_client_scope_guard ON public.annual_return_interest_overrides AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));
SELECT public.live_attach('annual_return_interest_overrides', 'annual');

-- ---------------------------------------------------------------------------
-- 2. Duties (mirror src/lib/duties/catalog.ts; scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('exclude_annual_interest', 'annual', 'Leave out an interest line', 'sensitive', 'module_annual_return', 'Leave an interest u/s 50 line out of Payables of a GSTR-9 / 9C working for good, with a reason, or bring it back; it stays out through every recalculation and pull', 480),
  ('amend_annual_interest', 'annual', 'Amend an interest amount', 'sensitive', 'module_annual_return', 'Type the amount of an interest u/s 50 line of Payables of a GSTR-9 / 9C working over the one worked out, with a reason, or take it off; it stands through every recalculation and pull', 481)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;
-- Ticked once (a re-run never puts back a tick the firm took off).
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'exclude_annual_interest'), ('gst_manager', 'exclude_annual_interest'),
  ('firm_admin', 'amend_annual_interest'), ('gst_manager', 'amend_annual_interest')
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now()
 WHERE seeded_at IS NULL AND key IN ('exclude_annual_interest', 'amend_annual_interest');

-- ---------------------------------------------------------------------------
-- 3. The only write
-- ---------------------------------------------------------------------------
-- p_action: 'exclude' (leave the line out), 'amend' (p_amount: {i, c, s, x}) or 'remove' (back to the amount
-- worked out). Changing or removing what stands needs the duty it was set under as well.
CREATE OR REPLACE FUNCTION public.annual_return_interest_override_set(
  p_client_id uuid, p_financial_year text, p_line text, p_action text, p_amount jsonb, p_reason text, p_computed jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  uuid := public.gst_verified_actor();
  v_name text;
  was    public.annual_return_interest_overrides%ROWTYPE;
  fresh  public.annual_return_interest_overrides%ROWTYPE;
  v_had  boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('exclude', 'amend', 'remove') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_INTEREST_INVALID: unknown action.' USING ERRCODE = 'P0001';
  END IF;
  IF p_action <> 'remove' THEN
    PERFORM public.gst_require(CASE p_action WHEN 'exclude' THEN 'exclude_annual_interest' ELSE 'amend_annual_interest' END, p_client_id);
  END IF;
  IF NOT public.gst_client_in_scope(p_client_id) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_NOT_ALLOWED: this client is not one of yours.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('annual_return_interest:' || p_client_id::text || ':' || p_financial_year || ':' || p_line, 0));
  SELECT * INTO was FROM public.annual_return_interest_overrides
   WHERE client_id = p_client_id AND financial_year = p_financial_year AND line = p_line FOR UPDATE;
  v_had := FOUND;
  IF v_had THEN
    PERFORM public.gst_require(CASE was.action WHEN 'exclude' THEN 'exclude_annual_interest' ELSE 'amend_annual_interest' END, p_client_id);
  ELSIF p_action = 'remove' THEN
    PERFORM public.gst_require('exclude_annual_interest', p_client_id);
    RETURN;
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 10 THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_INTEREST_INVALID: give the reason (at least 10 characters).' USING ERRCODE = 'P0001';
  END IF;
  IF p_action = 'amend' AND (p_amount IS NULL OR jsonb_typeof(p_amount) <> 'object'
       OR LEAST(COALESCE((p_amount->>'i')::numeric, 0), COALESCE((p_amount->>'c')::numeric, 0), COALESCE((p_amount->>'s')::numeric, 0), COALESCE((p_amount->>'x')::numeric, 0)) < 0) THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_INTEREST_INVALID: type the interest per head; it cannot be a minus figure.' USING ERRCODE = 'P0001';
  END IF;
  SELECT NULLIF(btrim(COALESCE(first_name, '')), '') INTO v_name
    FROM public.profiles WHERE user_id = v_uid LIMIT 1;

  IF p_action = 'remove' THEN
    DELETE FROM public.annual_return_interest_overrides
     WHERE client_id = p_client_id AND financial_year = p_financial_year AND line = p_line;
  ELSE
    INSERT INTO public.annual_return_interest_overrides AS o
      (client_id, financial_year, line, action, igst, cgst, sgst, cess, reason, computed, set_by, set_by_name, set_at)
    VALUES (p_client_id, p_financial_year, p_line, p_action,
      CASE WHEN p_action = 'amend' THEN COALESCE((p_amount->>'i')::numeric, 0) ELSE 0 END,
      CASE WHEN p_action = 'amend' THEN COALESCE((p_amount->>'c')::numeric, 0) ELSE 0 END,
      CASE WHEN p_action = 'amend' THEN COALESCE((p_amount->>'s')::numeric, 0) ELSE 0 END,
      CASE WHEN p_action = 'amend' THEN COALESCE((p_amount->>'x')::numeric, 0) ELSE 0 END,
      btrim(p_reason), COALESCE(p_computed, '{}'::jsonb), v_uid, COALESCE(v_name, 'Staff'), now())
    ON CONFLICT (client_id, financial_year, line) DO UPDATE
      SET action = excluded.action, igst = excluded.igst, cgst = excluded.cgst, sgst = excluded.sgst, cess = excluded.cess,
          reason = excluded.reason, computed = excluded.computed, set_by = excluded.set_by, set_by_name = excluded.set_by_name, set_at = excluded.set_at
    RETURNING o.* INTO fresh;
  END IF;

  INSERT INTO public.annual_return_change_log
    (client_id, financial_year, doc_key, path, row_label, kind, old_value, new_value, action, changed_by)
  VALUES (p_client_id, p_financial_year, 'payables', ARRAY['interest', p_line], 'Interest u/s 50', 'setoff',
    CASE WHEN v_had THEN to_jsonb(was) - 'client_id' - 'set_by' END,
    CASE WHEN p_action = 'remove' THEN jsonb_build_object('reason', btrim(p_reason)) ELSE to_jsonb(fresh) - 'client_id' - 'set_by' END,
    CASE p_action WHEN 'exclude' THEN 'Left out an interest line' WHEN 'amend' THEN 'Amended an interest amount' ELSE 'Back to the interest worked out' END,
    COALESCE(v_name, 'Staff'));
END;
$$;
REVOKE ALL ON FUNCTION public.annual_return_interest_override_set(uuid, text, text, text, jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.annual_return_interest_override_set(uuid, text, text, text, jsonb, text, jsonb) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. A DRC-03 is used for its interest too
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.add_annual_return_setoff(
  p_client_id uuid,
  p_financial_year text,
  p_side text,
  p_method text,
  p_by text,
  p_igst numeric,
  p_cgst numeric,
  p_sgst numeric,
  p_cess numeric,
  p_drc03_id uuid DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_doc_date date DEFAULT NULL,
  p_gstr3b_period text DEFAULT NULL,
  p_gstr3b_table text DEFAULT NULL,
  p_evidence_url text DEFAULT NULL,
  p_evidence_name text DEFAULT NULL,
  p_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  d public.gst_drc03_filings%ROWTYPE;
  cap public.gst_drc03_filings%ROWTYPE;
  used record;
  fig record;
  r3b public.gst_filed_returns%ROWTYPE;
  v_label text;
  v_arn text := upper(NULLIF(btrim(p_reference), ''));
  v_cap_arn text;
  v_state text;
  v_arn_month date;
  v_twin text;
  v_other date;
BEGIN
  IF p_drc03_id IS NOT NULL THEN
    -- Locked, so two set-offs against the same DRC-03 run one after the other.
    SELECT * INTO d FROM public.gst_drc03_filings WHERE id = p_drc03_id FOR UPDATE;
    IF NOT FOUND OR d.client_id <> p_client_id OR d.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: that DRC-03 is not on record for this client.' USING ERRCODE = 'P0001';
    END IF;
    cap := d;
  ELSIF p_method = 'drc03' AND v_arn IS NOT NULL THEN
    -- An uploaded copy: one at a time per client and ARN, synced row or not.
    PERFORM pg_advisory_xact_lock(hashtextextended('annual_return_setoff:drc03:' || p_client_id::text || ':' || v_arn, 0));
    -- 1. The ARN's shape and the client's state code.
    SELECT left(btrim(c.gstin), 2) INTO v_state FROM public.clients c WHERE c.id = p_client_id;
    IF v_arn !~ '^AD[0-9]{12}[0-9A-Z]$' OR substr(v_arn, 5, 2)::int NOT BETWEEN 1 AND 12 THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: % is not a DRC-03 ARN: it is 15 characters, "AD", the state code, the month (MMYY), six digits and one check character.', btrim(p_reference)
        USING ERRCODE = 'P0001';
    END IF;
    IF v_state ~ '^[0-9]{2}$' AND substr(v_arn, 3, 2) <> v_state THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: ARN % is of state %; this client''s GSTIN is of state %. Check the ARN on the copy.', v_arn, substr(v_arn, 3, 2), v_state
        USING ERRCODE = 'P0001';
    END IF;
    -- 2. The DRC-03 date: the ARN's month or the month after.
    v_arn_month := make_date(2000 + substr(v_arn, 7, 2)::int, substr(v_arn, 5, 2)::int, 1);
    IF p_doc_date IS NOT NULL AND (p_doc_date < v_arn_month OR p_doc_date >= (v_arn_month + interval '2 months')::date) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: ARN % was generated in %, so the DRC-03 date cannot be %. Check the date and the ARN on the copy.',
        v_arn, to_char(v_arn_month, 'FMMonth YYYY'), to_char(p_doc_date, 'DD-MM-YYYY')
        USING ERRCODE = 'P0001';
    END IF;
    -- 4. The ARN of another client's DRC-03 is not this client's payment.
    SELECT f.filed_date INTO v_other FROM public.gst_drc03_filings f
     WHERE f.client_id <> p_client_id AND f.deleted_at IS NULL AND upper(btrim(f.arn)) = v_arn
     LIMIT 1;
    IF FOUND OR EXISTS (SELECT 1 FROM public.annual_return_payable_setoffs o
                   WHERE o.client_id <> p_client_id AND o.deleted_at IS NULL AND o.method = 'drc03'
                     AND upper(btrim(o.reference)) = v_arn) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: DRC-03 % is on record for another client%. Check the ARN on this client''s copy.',
        btrim(p_reference), COALESCE(' (filed ' || to_char(v_other, 'DD-MM-YYYY') || ')', '')
        USING ERRCODE = 'P0001';
    END IF;
    -- 3. One character off a DRC-03 of this client: the same DRC-03 mistyped.
    SELECT k INTO v_twin FROM (
      SELECT upper(btrim(f.arn)) AS k FROM public.gst_drc03_filings f
       WHERE f.client_id = p_client_id AND f.deleted_at IS NULL
      UNION
      SELECT upper(btrim(o.reference)) FROM public.annual_return_payable_setoffs o
       WHERE o.client_id = p_client_id AND o.deleted_at IS NULL AND o.method = 'drc03'
    ) t
     WHERE length(k) = 15 AND k <> v_arn AND left(k, 14) = left(v_arn, 14)
     LIMIT 1;
    IF v_twin IS NOT NULL THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: ARN % differs only in its last character from DRC-03 %, already on record for this client: it is the same DRC-03. Pick it (or use its ARN), so what it paid is not counted twice.', v_arn, v_twin
        USING ERRCODE = 'P0001';
    END IF;
    -- The same ARN synced for this client: capped at what it paid.
    SELECT * INTO cap FROM public.gst_drc03_filings f
     WHERE f.client_id = p_client_id AND f.deleted_at IS NULL AND upper(btrim(f.arn)) = v_arn
     ORDER BY f.pulled_at DESC
     LIMIT 1
       FOR UPDATE;
  END IF;

  IF cap.id IS NOT NULL THEN
    v_cap_arn := upper(NULLIF(btrim(cap.arn), ''));
    -- A DRC-03 cannot be used for more than it paid, head by head (₹1 rounding allowed),
    -- whether a set-off named it by its synced row or by its ARN on an uploaded copy.
    SELECT COALESCE(sum(igst), 0) AS i, COALESCE(sum(cgst), 0) AS c, COALESCE(sum(sgst), 0) AS s, COALESCE(sum(cess), 0) AS x
      INTO used FROM public.annual_return_payable_setoffs o
     WHERE o.deleted_at IS NULL
       AND (o.drc03_id = cap.id
            OR (o.drc03_id IS NULL AND o.method = 'drc03' AND o.client_id = p_client_id
                AND v_cap_arn IS NOT NULL AND upper(btrim(o.reference)) = v_cap_arn));
    -- Above the tax it paid on a head, only the interest the same DRC-03 paid can be used (20270101120000):
    -- the portal gives that interest in one figure, so it is held for all heads together.
    IF greatest(used.i + COALESCE(p_igst, 0) - COALESCE(cap.igst_amount, 0) - 1, 0)
       + greatest(used.c + COALESCE(p_cgst, 0) - COALESCE(cap.cgst_amount, 0) - 1, 0)
       + greatest(used.s + COALESCE(p_sgst, 0) - COALESCE(cap.sgst_amount, 0) - 1, 0)
       + greatest(used.x + COALESCE(p_cess, 0) - COALESCE(cap.cess_amount, 0) - 1, 0) > greatest(COALESCE(cap.interest_amount, 0), 0) THEN
      RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: the amount is more than what is left on DRC-03 %.', COALESCE(cap.arn, '')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_method = 'gstr3b' AND p_gstr3b_period IS NOT NULL AND NULLIF(btrim(p_gstr3b_table), '') IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'annual_return_setoff:gstr3b:' || p_client_id::text || ':' || p_gstr3b_period || ':' || btrim(p_gstr3b_table), 0));
    SELECT * INTO r3b FROM public.gst_filed_returns
     WHERE client_id = p_client_id AND return_type = 'GSTR3B' AND period_month = p_gstr3b_period
       FOR UPDATE;
    IF FOUND THEN
      SELECT * INTO fig FROM public.annual_return_3b_table_tax(r3b.summary, btrim(p_gstr3b_table));
      IF fig.i IS NOT NULL THEN
        -- Every working of the client: one GSTR-3B table is given as an effect only up to its figure.
        SELECT COALESCE(sum(igst), 0) AS i, COALESCE(sum(cgst), 0) AS c, COALESCE(sum(sgst), 0) AS s, COALESCE(sum(cess), 0) AS x
          INTO used FROM public.annual_return_payable_setoffs o
         WHERE o.client_id = p_client_id AND o.deleted_at IS NULL AND o.method = 'gstr3b'
           AND o.gstr3b_period = p_gstr3b_period AND btrim(o.gstr3b_table) = btrim(p_gstr3b_table);
        IF used.i + COALESCE(p_igst, 0) > fig.i + 1
           OR used.c + COALESCE(p_cgst, 0) > fig.c + 1
           OR used.s + COALESCE(p_sgst, 0) > fig.s + 1
           OR used.x + COALESCE(p_cess, 0) > fig.x + 1 THEN
          RAISE EXCEPTION 'ANNUAL_RETURN_SETOFF_INVALID: the amount is more than what is left in % of the GSTR-3B for % as filed.',
            btrim(p_gstr3b_table), p_gstr3b_period
            USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.annual_return_payable_setoffs
    (client_id, financial_year, side, method, drc03_id, reference, doc_date, gstr3b_period, gstr3b_table,
     evidence_url, evidence_name, igst, cgst, sgst, cess, note, created_by)
  VALUES
    (p_client_id, p_financial_year, p_side, p_method, p_drc03_id,
     COALESCE(NULLIF(btrim(p_reference), ''), d.arn), COALESCE(p_doc_date, d.filed_date), p_gstr3b_period, p_gstr3b_table,
     COALESCE(p_evidence_url, d.pdf_url), p_evidence_name,
     COALESCE(p_igst, 0), COALESCE(p_cgst, 0), COALESCE(p_sgst, 0), COALESCE(p_cess, 0), p_note, p_by)
  RETURNING id INTO v_id;

  v_label := CASE WHEN p_method = 'drc03' THEN 'DRC-03 ' || COALESCE(NULLIF(btrim(p_reference), ''), d.arn, '')
                  ELSE 'GSTR-3B ' || COALESCE(p_gstr3b_period, '') END;
  INSERT INTO public.annual_return_change_log
    (client_id, financial_year, doc_key, path, row_label, kind, new_value, action, changed_by)
  SELECT client_id, financial_year, 'payables', ARRAY[side, '#' || id::text], v_label, 'setoff', to_jsonb(s),
         'Set off ' || side || ' payable', p_by
    FROM public.annual_return_payable_setoffs s WHERE id = v_id;
  RETURN v_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.add_annual_return_setoff(uuid, text, text, text, text, numeric, numeric, numeric, numeric, uuid, text, date, text, text, text, text, text) TO anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
