-- Reopen a filed month and Take off Filed are duties, not levels (18 Dec 2026).
--
-- twob_reopen_filed still named the firm_admin / gst_manager levels and
-- filing_status_unfile the firm_admin level, while the app already offered
-- both by the duties "Reopen a filed month" (reopen_filed_month) and "Take a
-- return off Filed" (unfile_returns) in Settings -> User Control -> Roles &
-- Responsibilities. Both now ask the duty, for the client concerned. The
-- duties stay ticked as before (reopen: Firm Admin and GST Manager; take off
-- Filed: Firm Admin), so nothing changes for anyone until they are ticked for
-- another role or person. Everything else in both functions is as before.
-- Safe to run twice.

CREATE OR REPLACE FUNCTION public.twob_reopen_filed(p_actor_id uuid, p_client_id uuid, p_return_type text, p_period text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_through integer;
  v_row record;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF p_actor_id IS NULL OR NOT public.gst_user_can(p_actor_id, 'reopen_filed_month', p_client_id) THEN
    RAISE EXCEPTION 'You do not have the duty: Reopen a filed month (Settings, User Control, Roles & Responsibilities).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Write why Filed was set by mistake.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('twob:' || p_client_id::text, 0));
  FOR v_row IN
    SELECT f.return_type::text AS return_type, f.status::text AS status, f.arn,
           to_jsonb(f) ->> 'filed_source' AS filed_source
      FROM public.filing_status f
     WHERE f.client_id = p_client_id AND f.period_month = p_period
       AND f.return_type::text IN ('GSTR-3B', 'GSTR-3B (Q)')
     ORDER BY (f.return_type::text = p_return_type) DESC
  LOOP
    IF v_row.status = 'Filed' THEN
      RAISE EXCEPTION 'Its status is still Filed. Change the status first, then reopen it.';
    END IF;
    IF v_row.arn IS NOT NULL OR v_row.filed_source IS NOT NULL THEN
      RAISE EXCEPTION 'Filed on the portal: % % still holds % (Unlock keeps it), so the month stays filed. If the month must change, take the return off Filed first (Take off Filed on Filing Status); then it can be reopened.',
        v_row.return_type, p_period,
        CASE WHEN v_row.arn IS NOT NULL THEN 'ARN ' || v_row.arn ELSE 'its filing source (' || v_row.filed_source || ')' END;
    END IF;
  END LOOP;
  UPDATE public.twob_ever_filed
     SET reopened_at = now(), reopened_by = p_actor_id, reopen_reason = btrim(p_reason)
   WHERE client_id = p_client_id AND return_type = p_return_type AND period_month = p_period AND reopened_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This return is not recorded as filed for Import 2B and 2B Reconciliation.';
  END IF;
  v_through := public.twob_prior_through_key(p_client_id);
  DELETE FROM public.twob_filed_figures
   WHERE client_id = p_client_id AND (v_through IS NULL OR public.twob_period_key(period_month) > v_through);
  UPDATE public.twob_carry_log
     SET carried_at = NULL, last_outcome = 'reopened', last_at = now()
   WHERE client_id = p_client_id AND period_month = p_period;
  RETURN public.twob_month_state(p_client_id, p_period);
END;
$$;

CREATE OR REPLACE FUNCTION public.filing_status_unfile(p_actor_id uuid, p_id uuid, p_reason text)
RETURNS public.filing_status
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.filing_status;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason of at least 5 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO v_row FROM public.filing_status WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_actor_id IS NULL OR NOT public.gst_user_can(p_actor_id, 'unfile_returns', v_row.client_id) THEN
    RAISE EXCEPTION 'You do not have the duty: Take a return off Filed (Settings, User Control, Roles & Responsibilities).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM public.filing__route('unfile', 'unfiled', p_actor_id, 'Taken off Filed: ' || btrim(p_reason), NULL, NULL, NULL);
  UPDATE public.filing_status
     SET status = CASE WHEN status::text IN ('Filed', 'Prepared Pending') THEN 'Prepared'::public.filing_status_type ELSE status END,
         arn = NULL,
         filed_date = NULL,
         return_pdf_url = NULL,
         filed_source = NULL,
         manual_allowance_id = NULL,
         pulled_at = NULL,
         pdf_note = NULL,
         date_note = NULL,
         is_locked = CASE WHEN return_type::text IN ('GSTR-3B', 'GSTR-3B (Q)') THEN false ELSE is_locked END,
         updated_by = p_actor_id,
         updated_at = now()
   WHERE id = p_id
  RETURNING * INTO v_row;
  PERFORM public.filing__route_end();
  RETURN v_row;
END;
$$;
