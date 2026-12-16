-- Annual Return · Payables: a DRC-03 imported by uploading its copy is checked
-- against its ARN (the firm, 16 Dec 2026).
--
-- An uploaded copy carries no amount the system holds, so its ARN is the only
-- thing that ties it to a payment. A mistyped ARN either named another client's
-- DRC-03 (refused, but the message did not say why) or slipped past every cap:
-- AD2412260073828 was recorded for ₹33,646.09 beside the synced
-- AD241226007382I of ₹2,180, one character apart, dated a month before its ARN.
--
-- add_annual_return_setoff keeps every behaviour of 20261126100000 and, for an
-- uploaded copy (method drc03, no synced row named), refuses:
--  1. an ARN that is not "AD" + the client's 2-digit state code + MMYY + six
--     digits + one check character;
--  2. a DRC-03 date outside the ARN's month or the month after (all 303 synced
--     DRC-03s on 16 Dec 2026 fall in it, one in the month after);
--  3. an ARN that differs only in its last character from a DRC-03 on record for
--     the client (synced or in a set-off): it is that DRC-03 mistyped;
--  4. another client's ARN, as before, now with that DRC-03's date so the person
--     sees the ARN on the copy is not the one typed.
-- Set-offs already recorded are not touched. Mirrored in the dialog by
-- src/lib/gstr9/drc03Arn.ts. Safe to run twice.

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
    IF used.i + COALESCE(p_igst, 0) > COALESCE(cap.igst_amount, 0) + 1
       OR used.c + COALESCE(p_cgst, 0) > COALESCE(cap.cgst_amount, 0) + 1
       OR used.s + COALESCE(p_sgst, 0) > COALESCE(cap.sgst_amount, 0) + 1
       OR used.x + COALESCE(p_cess, 0) > COALESCE(cap.cess_amount, 0) + 1 THEN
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
