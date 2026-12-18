-- A reco pull that saved nothing says why (18 Dec 2026, extension 0.21.8).
--
-- NCP, Nov 2026: every Suspended Reco Pull read the credit ledger (GST
-- Receivable Reco saved) but saved nothing from the reversal ledger, and the
-- page showed only "Not pulled", so nobody could tell why. The extension now
-- calls reco_pull_failed on every path that saves nothing (form did not load,
-- the month would not load, no balance row and no "no records" words, save
-- refused), with its reason and what the portal page said. It is written as a
-- 'pull_failed' line of reco_opening_log, which the reco pages already read
-- (History) and show under "Not pulled". It changes no figure and no source.
--
-- Safe to run twice (CREATE OR REPLACE); names no address and no row.

CREATE OR REPLACE FUNCTION public.reco_pull_failed(
  p_actor_id uuid, p_reco text, p_client_id uuid, p_period text,
  p_reason text, p_page text DEFAULT NULL, p_ext_version text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF p_actor_id IS NULL OR public.staff_level_of(p_actor_id) IS NULL THEN
    RAISE EXCEPTION 'Only a staff member''s pull is recorded.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_reco IS NULL OR p_reco NOT IN ('suspended', 'receivable') THEN
    RAISE EXCEPTION 'Unknown reco "%".', p_reco USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_period IS NULL OR p_period !~ '^(0[1-9]|1[0-2])/[0-9]{4}$' THEN
    RAISE EXCEPTION 'The month must be MM/YYYY.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_client_id) THEN
    RAISE EXCEPTION 'No such client.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- A runaway caller cannot flood the log: 20 a client, month and reco an hour.
  IF (SELECT count(*) FROM public.reco_opening_log
       WHERE reco = p_reco AND client_id = p_client_id AND period_month = p_period
         AND action = 'pull_failed' AND logged_at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'skipped', 'rate');
  END IF;
  INSERT INTO public.reco_opening_log (reco, client_id, period_month, action, source, actor_id, reason, ext_version, after, logged_at)
  VALUES (p_reco, p_client_id, p_period, 'pull_failed', 'portal', p_actor_id,
    left(btrim(coalesce(p_reason, 'The pull saved nothing.')), 500),
    left(p_ext_version, 40),
    CASE WHEN nullif(btrim(p_page), '') IS NOT NULL THEN jsonb_build_object('page', left(btrim(p_page), 600)) END,
    now())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.reco_pull_failed(uuid, text, uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reco_pull_failed(uuid, text, uuid, text, text, text, text) TO anon, authenticated, service_role;

-- Check: SELECT to_regprocedure('public.reco_pull_failed(uuid,text,uuid,text,text,text,text)') IS NOT NULL;
