-- Allow a manual upload is a duty, not a level (17 Dec 2026).
--
-- manual_source_allow / manual_source_revoke still refused everyone but the
-- Firm Admin level ("Only the Firm Admin can allow a manual upload."), while
-- the app already offered the control to whoever holds the duty
-- allow_manual_source (Settings -> User Control -> Roles & Responsibilities).
-- Both now ask the duty, for the client concerned. The duty stays ticked for
-- the Firm Admin, so nothing changes for anyone until it is ticked for
-- another role or person. Everything else in both functions is as before.
-- Safe to run twice.

CREATE OR REPLACE FUNCTION public.manual_source_allow(p_actor_id uuid, p_client_id uuid, p_period text, p_scope text, p_reason text)
RETURNS public.manual_source_allowances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row  public.manual_source_allowances;
  v_live public.manual_source_allowances;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  IF p_actor_id IS NULL OR NOT public.gst_user_can(p_actor_id, 'allow_manual_source', p_client_id) THEN
    RAISE EXCEPTION 'You do not have the duty: Allow a manual upload (Settings, User Control, Roles & Responsibilities).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = p_client_id) THEN
    RAISE EXCEPTION 'Client not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_period IS NULL OR p_period !~ '^(0[1-9]|1[0-2])/[0-9]{4}$' THEN
    RAISE EXCEPTION 'The period must be MM/YYYY.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_scope IS NULL OR p_scope !~ '^[a-z][a-z0-9_]*:\S' THEN
    RAISE EXCEPTION 'Unknown allowance scope.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason of at least 5 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_live FROM public.manual_source_allowances
   WHERE client_id = p_client_id AND period_month = p_period AND scope = p_scope AND revoked_at IS NULL
   FOR UPDATE;
  IF FOUND THEN
    RAISE EXCEPTION '%', CASE WHEN v_live.used_at IS NULL
      THEN 'A manual upload is already allowed for this. Take it back first to give it again.'
      ELSE 'The manual upload allowed for this was used. Take it back first to allow another.' END
      USING ERRCODE = 'unique_violation';
  END IF;

  PERFORM set_config('app.manual_source_write', 'on', true);
  BEGIN
    INSERT INTO public.manual_source_allowances (client_id, period_month, scope, reason, allowed_by)
    VALUES (p_client_id, p_period, p_scope, btrim(p_reason), p_actor_id)
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    PERFORM set_config('app.manual_source_write', '', true);
    RAISE EXCEPTION 'A manual upload is already allowed for this. Take it back first to give it again.'
      USING ERRCODE = 'unique_violation';
  END;
  PERFORM set_config('app.manual_source_write', '', true);
  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.manual_source_revoke(p_actor_id uuid, p_id uuid)
RETURNS public.manual_source_allowances
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.manual_source_allowances;
BEGIN
  p_actor_id := public.gst_actor(p_actor_id);
  SELECT * INTO v_row FROM public.manual_source_allowances WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Allowance not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_actor_id IS NULL OR NOT public.gst_user_can(p_actor_id, 'allow_manual_source', v_row.client_id) THEN
    RAISE EXCEPTION 'You do not have the duty: Allow a manual upload (Settings, User Control, Roles & Responsibilities).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_row.revoked_at IS NOT NULL THEN
    RETURN v_row;
  END IF;
  PERFORM set_config('app.manual_source_write', 'on', true);
  UPDATE public.manual_source_allowances
     SET revoked_at = now(), revoked_by = p_actor_id
   WHERE id = p_id
  RETURNING * INTO v_row;
  PERFORM set_config('app.manual_source_write', '', true);
  RETURN v_row;
END;
$$;
