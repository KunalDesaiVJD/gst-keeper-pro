-- Approvals: one maker-checker engine (Phase 2 of the roles, duties,
-- approvals and policies plan, 14 Dec 2026). docs/ROLES_DUTIES_CONTRACT.md,
-- "Phase 2" and "Phase 2 as built".
--
-- A person asks (approval_request, with a reason); someone else who holds the
-- step's duty decides (approval_decide). On approval the action's registered
-- function fn(payload jsonb) runs in the same transaction, under the
-- approver's own session, so the existing function's own checks and logs are
-- the ones that act. If it fails, the request is marked failed with its
-- message and nothing it did is kept.
--
-- The seven approvals the app already had keep their screens and functions;
-- each is registered as an action whose function calls the existing one, and
-- the items already waiting on their own tables (a client pending, an advance
-- set-off override PENDING, an FSI instruction received but not approved, a
-- reply draft in review, a Builder ITC reversal submitted) are listed in the
-- same inbox (approval_inbox) and decided through approval_decide_item.
--
-- Runs after 20261216100000_trusted_identity.sql (identity helpers) and
-- 20261216110000_duties.sql (gst_can, gst_duty_holders, gst_duties). When the
-- duties migration is not there yet, section 0 makes minimal stand-ins that
-- the duties migration then replaces.
--
-- Idempotent: safe to run twice. No row ids, no addresses, no firm name.

SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 0. Phase 1 stand-ins (only when the duties migration has not run) and the
--    approval duties
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.gst_can(text,uuid)') IS NULL THEN
    -- Stand-in until 20261216110000: the two manager levels hold every duty.
    EXECUTE $f$
      CREATE FUNCTION public.gst_can(p_duty text, p_client uuid DEFAULT NULL)
      RETURNS boolean
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path = public
      AS $b$
        SELECT public.gst_internal_call()
            OR (COALESCE(public.gst_session_staff_level(), '') IN ('firm_admin', 'gst_manager')
                AND public.gst_client_in_scope(p_client));
      $b$
    $f$;
    EXECUTE 'REVOKE ALL ON FUNCTION public.gst_can(text, uuid) FROM public';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.gst_can(text, uuid) TO anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.gst_duty_holders(text,uuid)') IS NULL THEN
    EXECUTE $f$
      CREATE FUNCTION public.gst_duty_holders(p_duty text, p_client uuid DEFAULT NULL)
      RETURNS SETOF uuid
      LANGUAGE sql
      STABLE
      SECURITY DEFINER
      SET search_path = public
      AS $b$
        SELECT DISTINCT r.user_id FROM public.user_roles r
         WHERE r.role::text IN ('firm_admin', 'gst_manager');
      $b$
    $f$;
    EXECUTE 'REVOKE ALL ON FUNCTION public.gst_duty_holders(text, uuid) FROM public, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.gst_duty_holders(text, uuid) TO service_role';
  END IF;
END $$;

-- The approval duties (Phase 1 names them; added here only when missing, and
-- then held as the screens hold them today: every approval by the Firm
-- Admin, the module approvals the GST Manager already gives by a GST Manager).
DO $$
DECLARE
  v_new text[] := '{}';
BEGIN
  IF to_regclass('public.gst_duties') IS NOT NULL THEN
    WITH v(key, module, label, risk, description, sort) AS (VALUES
      ('approve_returns', 'returns', 'Approve returns requests', 'sensitive',
       'Decide requests on returns: manual-upload allowances, reopening a filed month, advance set-off overrides', 9010),
      ('approve_reco', 'reco', 'Approve reconciliation requests', 'sensitive',
       'Decide requests on reconciliations: opening overrides of Suspended Reco and GST Receivable Reco', 9020),
      ('approve_annual', 'annual', 'Approve annual return requests', 'sensitive',
       'Decide requests on GSTR-9 / 9C workings', 9030),
      ('approve_notices', 'notices', 'Approve notice replies', 'sensitive',
       'Approve a reply draft sent for review, or send it back with changes', 9040),
      ('approve_builder', 'builder', 'Approve builder requests', 'critical',
       'Approve a Builder ITC reversal or a client''s FSI reverse charge instruction', 9050),
      ('approve_clients', 'clients', 'Approve new clients', 'sensitive',
       'Approve or reject a client added by someone else', 9060),
      ('approve_any', 'approvals', 'Approve anything', 'critical',
       'Decide any request, at any step and above any approval limit', 9070)
    ), ins AS (
      INSERT INTO public.gst_duties (key, module, label, risk, description, sort)
      SELECT v.key, v.module, v.label, v.risk, v.description, v.sort FROM v
       WHERE NOT EXISTS (SELECT 1 FROM public.gst_duties d WHERE d.key = v.key)
      RETURNING key
    )
    SELECT COALESCE(array_agg(key), '{}') INTO v_new FROM ins;
  END IF;

  IF cardinality(v_new) > 0 AND to_regclass('public.gst_level_duties') IS NOT NULL THEN
    INSERT INTO public.gst_level_duties (level, duty)
    SELECT x.level::public.app_role, x.duty
      FROM (SELECT 'firm_admin' AS level, unnest(v_new) AS duty
            UNION ALL
            SELECT 'gst_manager', d FROM unnest(v_new) d
             WHERE d IN ('approve_returns', 'approve_reco', 'approve_annual', 'approve_notices', 'approve_builder')) x
     WHERE NOT EXISTS (SELECT 1 FROM public.gst_level_duties l
                        WHERE l.level::text = x.level AND l.duty = x.duty);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.approval_actions (
  key         text PRIMARY KEY,
  duty        text NOT NULL,
  module      text NOT NULL,
  label       text NOT NULL,
  fn          text NOT NULL CHECK (fn ~ '^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$'),
  amount_path text
);
COMMENT ON TABLE public.approval_actions IS
  'What can be asked for approval: the duty that decides it, its module (routes) and the function fn(payload jsonb) RETURNS jsonb run on approval under the approver''s session.';

CREATE TABLE IF NOT EXISTS public.approval_routes (
  module        text NOT NULL,
  step          int  NOT NULL CHECK (step >= 1),
  approver_duty text NOT NULL,
  hours         int  NOT NULL CHECK (hours > 0),
  PRIMARY KEY (module, step)
);
COMMENT ON TABLE public.approval_routes IS
  'Who decides a module''s requests, step by step: a request waits `hours` at a step, then approval_escalate moves it to the next. A later step widens who may decide, never narrows it.';

CREATE TABLE IF NOT EXISTS public.approval_limits (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action       text NOT NULL,
  holder_level public.app_role,
  position_id  uuid,
  max_amount   numeric NOT NULL CHECK (max_amount >= 0),
  CHECK (holder_level IS NOT NULL OR position_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS approval_limits_one
  ON public.approval_limits (action, holder_level, position_id) NULLS NOT DISTINCT;
DO $$
BEGIN
  IF to_regclass('public.staff_positions') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approval_limits_position_fkey') THEN
    ALTER TABLE public.approval_limits ADD CONSTRAINT approval_limits_position_fkey
      FOREIGN KEY (position_id) REFERENCES public.staff_positions (id) ON DELETE CASCADE;
  END IF;
END $$;
COMMENT ON TABLE public.approval_limits IS
  'The most a level or a position may approve on an action that carries an amount (action ''*'' = every such action). Above it the request needs a holder of approve_any.';

CREATE TABLE IF NOT EXISTS public.approval_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action        text NOT NULL REFERENCES public.approval_actions (key),
  client_id     uuid REFERENCES public.clients (id) ON DELETE CASCADE,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  amount        numeric,
  reason        text NOT NULL CHECK (length(btrim(reason)) >= 5),
  requested_by  uuid,
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'failed')),
  step          int  NOT NULL DEFAULT 1 CHECK (step >= 1),
  due_at        timestamptz,
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  result        jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approval_requests_pending ON public.approval_requests (due_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS approval_requests_by ON public.approval_requests (requested_by, created_at DESC);
CREATE INDEX IF NOT EXISTS approval_requests_client ON public.approval_requests (client_id);
-- One open request per item already waiting on its own screen.
CREATE UNIQUE INDEX IF NOT EXISTS approval_requests_one_open_item
  ON public.approval_requests (action, (payload ->> 'ref'))
  WHERE status = 'pending' AND payload ? 'ref';
COMMENT ON TABLE public.approval_requests IS
  'Requests for approval. Written only by approval_request / approval_decide / approval_decide_item / approval_cancel / approval_escalate.';

CREATE TABLE IF NOT EXISTS public.approval_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid REFERENCES public.approval_requests (id) ON DELETE CASCADE,
  action     text,
  client_id  uuid,
  event      text NOT NULL CHECK (event IN ('requested', 'approved', 'rejected', 'cancelled', 'failed', 'escalated')),
  by_user    uuid,
  by_name    text,
  step       int,
  note       text,
  detail     jsonb,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approval_log_request ON public.approval_log (request_id, at);
COMMENT ON TABLE public.approval_log IS 'Every step of every approval request: append-only.';

-- RLS: staff read; no one writes with the public key (SECURITY DEFINER doors only).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_actions', 'approval_routes', 'approval_limits', 'approval_requests', 'approval_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS approval_staff_read ON public.%I', t);
    EXECUTE format('CREATE POLICY approval_staff_read ON public.%I AS PERMISSIVE FOR SELECT TO anon, authenticated '
                   'USING ((select public.gst_is_staff()))', t);
  END LOOP;
  -- Client allotment and approval guard (as section 5 of 20261211100000).
  FOREACH t IN ARRAY ARRAY['approval_requests', 'approval_log'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS staff_client_scope_guard ON public.%I', t);
    EXECUTE format('CREATE POLICY staff_client_scope_guard ON public.%I AS RESTRICTIVE FOR ALL TO public USING %s WITH CHECK %s',
      t,
      '(client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))'
      ' AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))',
      '(client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))'
      ' AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))');
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Routes and limits (defaults; a firm changes them later)
-- ---------------------------------------------------------------------------
INSERT INTO public.approval_routes (module, step, approver_duty, hours)
SELECT m, 1, 'approve_' || m, 24 FROM unnest(ARRAY['returns', 'reco', 'annual', 'notices', 'builder', 'clients']) m
ON CONFLICT (module, step) DO NOTHING;
INSERT INTO public.approval_routes (module, step, approver_duty, hours)
SELECT m, 2, 'approve_any', 48 FROM unnest(ARRAY['returns', 'reco', 'annual', 'notices', 'builder', 'clients']) m
ON CONFLICT (module, step) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approval__name(p_user uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NULLIF(btrim(p.first_name), '') FROM public.profiles p WHERE p.user_id = p_user LIMIT 1;
$$;

-- The amount a request carries: as given, else read from the payload.
CREATE OR REPLACE FUNCTION public.approval__amount(p_action text, p_payload jsonb, p_amount numeric)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(p_amount,
    (SELECT CASE WHEN (p_payload #>> string_to_array(a.amount_path, '.')) ~ '^-?[0-9]+(\.[0-9]+)?$'
                 THEN abs((p_payload #>> string_to_array(a.amount_path, '.'))::numeric) END
       FROM public.approval_actions a WHERE a.key = p_action AND a.amount_path IS NOT NULL));
$$;

-- The step an item already waiting on its own screen has reached, by its age.
CREATE OR REPLACE FUNCTION public.approval__age_step(p_module text, p_since timestamptz,
  OUT step int, OUT due_at timestamptz)
RETURNS record LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  v_at timestamptz := COALESCE(p_since, now());
BEGIN
  step := 1;
  due_at := v_at + interval '24 hours';
  FOR r IN SELECT rt.step, rt.hours FROM public.approval_routes rt WHERE rt.module = p_module ORDER BY rt.step LOOP
    step := r.step;
    due_at := v_at + make_interval(hours => r.hours);
    EXIT WHEN due_at > now();
    v_at := due_at;
  END LOOP;
END;
$$;

-- Does the session user hold a duty that decides this action at this step?
CREATE OR REPLACE FUNCTION public.approval__holds(p_action text, p_client uuid, p_step int)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.approval_actions a
     WHERE a.key = p_action
       AND (public.gst_can(a.duty, p_client)
            OR EXISTS (SELECT 1 FROM public.approval_routes rt
                        WHERE rt.module = a.module AND rt.step <= GREATEST(COALESCE(p_step, 1), 1)
                          AND public.gst_can(rt.approver_duty, p_client))));
$$;

-- Why the session user may not decide this (NULL = may).
CREATE OR REPLACE FUNCTION public.approval__blocker(p_action text, p_client uuid, p_step int,
  p_requested_by uuid, p_amount numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me    uuid := public.gst_session_user_id();
  v_level text := public.gst_session_staff_level();
  v_pos   uuid;
  v_max   numeric;
BEGIN
  IF v_me IS NULL OR v_level IS NULL THEN
    RETURN 'Sign in as staff to decide approvals.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.approval_actions WHERE key = p_action) THEN
    RETURN 'This kind of approval is no longer registered.';
  END IF;
  IF p_requested_by IS NOT NULL AND p_requested_by = v_me THEN
    RETURN 'You asked for this: someone else decides it.';
  END IF;
  IF NOT public.gst_client_in_scope(p_client) THEN
    RETURN 'This client is not one you may work on.';
  END IF;
  IF NOT public.approval__holds(p_action, p_client, p_step) THEN
    RETURN 'You do not hold the duty that decides this.';
  END IF;
  IF p_amount IS NOT NULL THEN
    SELECT p.position_id INTO v_pos FROM public.profiles p WHERE p.user_id = v_me;
    SELECT min(l.max_amount) INTO v_max
      FROM public.approval_limits l
     WHERE l.action IN (p_action, '*')
       AND (l.holder_level::text = v_level OR (v_pos IS NOT NULL AND l.position_id = v_pos));
    IF v_max IS NOT NULL AND abs(p_amount) > v_max AND NOT public.gst_can('approve_any', p_client) THEN
      RETURN format('Above your approval limit of Rs %s: a holder of Approve anything decides it.',
                    to_char(v_max, 'FM999,999,999,990'));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- Runs a registered action's function on a payload (no checks here; callers check).
CREATE OR REPLACE FUNCTION public.approval__run(p_action text, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_fn  text;
  v_res jsonb;
BEGIN
  SELECT fn INTO v_fn FROM public.approval_actions WHERE key = p_action;
  IF v_fn IS NULL OR to_regprocedure(v_fn || '(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'The function for % is not there.', p_action USING ERRCODE = 'undefined_function';
  END IF;
  EXECUTE format('SELECT %s($1)', v_fn) INTO v_res USING p_payload;
  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.approval__log(p_request uuid, p_event text, p_note text, p_detail jsonb DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.approval_log (request_id, action, client_id, event, by_user, by_name, step, note, detail)
  SELECT r.id, r.action, r.client_id, p_event, public.gst_session_user_id(),
         public.approval__name(public.gst_session_user_id()), r.step, p_note, p_detail
    FROM public.approval_requests r WHERE r.id = p_request;
$$;

-- ---------------------------------------------------------------------------
-- 4. The seven existing approvals, each through its existing function
--    (payload carries approve, note, request_reason and client_id from the
--    request; an item already waiting on its own screen carries ref).
-- ---------------------------------------------------------------------------

-- 4.1 A new client (client_approval_decide: Firm Admin, by session token).
CREATE OR REPLACE FUNCTION public.approval_fn_client_approval(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN public.client_approval_decide(
    public.gst_session_token(),
    COALESCE(p ->> 'ref', p ->> 'client_id')::uuid,
    CASE WHEN COALESCE((p ->> 'approve')::boolean, true) THEN 'approved' ELSE 'rejected' END,
    COALESCE(NULLIF(p ->> 'note', ''), CASE WHEN COALESCE((p ->> 'approve')::boolean, true) THEN NULL ELSE p ->> 'request_reason' END));
END;
$$;

-- 4.2 A manual upload allowed (manual_source_allow).
CREATE OR REPLACE FUNCTION public.approval_fn_manual_source_allow(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN to_jsonb(public.manual_source_allow(
    public.gst_session_user_id(), (p ->> 'client_id')::uuid, p ->> 'period', p ->> 'scope',
    COALESCE(NULLIF(p ->> 'reason', ''), p ->> 'request_reason')));
END;
$$;

-- 4.3 An opening of Suspended Reco / GST Receivable Reco overridden (reco_override_opening).
CREATE OR REPLACE FUNCTION public.approval_fn_reco_override_opening(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN public.reco_override_opening(
    public.gst_session_user_id(), p ->> 'reco', (p ->> 'client_id')::uuid, p ->> 'period', p -> 'opening',
    COALESCE(NULLIF(p ->> 'reason', ''), p ->> 'request_reason'));
END;
$$;

-- 4.4 A filed month reopened (twob_reopen_filed).
CREATE OR REPLACE FUNCTION public.approval_fn_twob_reopen_filed(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  RETURN public.twob_reopen_filed(
    public.gst_session_user_id(), (p ->> 'client_id')::uuid, p ->> 'return_type', p ->> 'period',
    COALESCE(NULLIF(p ->> 'reason', ''), p ->> 'request_reason'));
END;
$$;

-- 4.5 An advance set-off override asked on the Advances / GSTR-1 / GSTR-3B
--     screens (advance_setoff_overrides, PENDING): decided as the screen's
--     decideOverride does, mirrored to audit_log the same way.
CREATE OR REPLACE FUNCTION public.approval_fn_advance_setoff_override(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me   uuid := public.gst_session_user_id();
  v_name text := COALESCE(public.approval__name(v_me), 'Staff');
  v_ok   boolean := COALESCE((p ->> 'approve')::boolean, true);
  v_note text := btrim(COALESCE(p ->> 'note', ''));
  o      record;
BEGIN
  IF p ->> 'ref' IS NULL THEN
    RAISE EXCEPTION 'Ask for an advance set-off override on the screen that blocked the filing.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.advance_setoff_overrides
     SET status = CASE WHEN v_ok THEN 'APPROVED' ELSE 'REJECTED' END,
         decided_by = v_me, decided_by_name = v_name, decided_at = now(),
         decision_note = v_note, updated_at = now()
   WHERE id = (p ->> 'ref')::uuid AND status = 'PENDING'
  RETURNING id, client_id, status INTO o;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'This override is no longer waiting for a decision.' USING ERRCODE = 'no_data_found';
  END IF;
  BEGIN
    INSERT INTO public.audit_log (module, action, client_id, client_name, user_id, user_role, details)
    SELECT 'advances', CASE WHEN v_ok THEN 'advance_setoff_override_approved' ELSE 'advance_setoff_override_rejected' END,
           o.client_id, c.name, v_me::text, COALESCE(public.gst_session_staff_level(), ''),
           jsonb_build_object('override_id', o.id, 'note', v_note, 'via', 'approvals')
      FROM public.clients c WHERE c.id = o.client_id;
  EXCEPTION WHEN others THEN
    NULL;  -- as the screen: the override row is the record of authority
  END;
  RETURN jsonb_build_object('override_id', o.id, 'status', o.status);
END;
$$;

-- 4.6 A client's written instruction to hold back the FSI reverse charge,
--     received and waiting for approval (builder_fsi_consents). A rejection
--     changes nothing on the instruction: it stays unapproved (filing stays
--     blocked) and leaves the inbox until it is received again.
CREATE OR REPLACE FUNCTION public.approval_fn_builder_fsi_consent(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p ->> 'ref' IS NULL THEN
    RAISE EXCEPTION 'Record the client''s FSI instruction on the Builder screen first.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT COALESCE((p ->> 'approve')::boolean, true) THEN
    RETURN jsonb_build_object('consent_id', p ->> 'ref', 'approved', false);
  END IF;
  UPDATE public.builder_fsi_consents
     SET approved_at = now(), approved_by = public.gst_session_user_id()
   WHERE id = (p ->> 'ref')::uuid AND approved_at IS NULL AND confirmation_received_at IS NOT NULL
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'This instruction is no longer waiting for approval.' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN jsonb_build_object('consent_id', v_id, 'approved', true);
END;
$$;

-- 4.7a A reply draft sent for review (notice_drafts in_review): approved, or
--      sent back with changes, as the notice page's setDraftStatus does (the
--      trigger notice_drafts_flow logs it and moves the stage).
CREATE OR REPLACE FUNCTION public.approval_fn_notice_reply_approval(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me uuid := public.gst_session_user_id();
  v_ok boolean := COALESCE((p ->> 'approve')::boolean, true);
  d    record;
BEGIN
  IF p ->> 'ref' IS NULL THEN
    RAISE EXCEPTION 'Send the reply draft for review on the notice page.' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.notice_drafts
     SET status = CASE WHEN v_ok THEN 'approved' ELSE 'changes_requested' END,
         reviewed_by = v_me, reviewed_by_name = public.approval__name(v_me), reviewed_at = now(),
         review_note = NULLIF(btrim(COALESCE(p ->> 'note', '')), '')
   WHERE id = (p ->> 'ref')::uuid AND status = 'in_review'
  RETURNING id, notice_id, version, status INTO d;
  IF d.id IS NULL THEN
    RAISE EXCEPTION 'This draft is no longer with the reviewer.' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN jsonb_build_object('draft_id', d.id, 'notice_id', d.notice_id, 'version', d.version, 'status', d.status);
END;
$$;

-- 4.7b A Builder ITC reversal submitted: approved with the lines frozen at
--      submission (builder_itc_reversal_approve), or sent back to draft
--      (builder_itc_reversal_withdraw).
CREATE OR REPLACE FUNCTION public.approval_fn_builder_itc_reversal(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_me    uuid := public.gst_session_user_id();
  w       record;
  v_lines jsonb;
  v_ids   uuid[];
BEGIN
  IF p ->> 'ref' IS NULL THEN
    RAISE EXCEPTION 'Submit the ITC reversal working on Builder first.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT id, status, result INTO w FROM public.builder_itc_reversal_workings WHERE id = (p ->> 'ref')::uuid;
  IF w.id IS NULL OR w.status <> 'SUBMITTED' THEN
    RAISE EXCEPTION 'This working is no longer waiting for approval.' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT COALESCE((p ->> 'approve')::boolean, true) THEN
    PERFORM public.builder_itc_reversal_withdraw(w.id, v_me);
    RETURN jsonb_build_object('working_id', w.id, 'status', 'DRAFT');
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'table_ref', l ->> 'tableRef', 'label', l ->> 'label', 'reason', l ->> 'reason',
           'igst', COALESCE((l -> 'amount' ->> 'i')::numeric, 0), 'cgst', COALESCE((l -> 'amount' ->> 'c')::numeric, 0),
           'sgst', COALESCE((l -> 'amount' ->> 's')::numeric, 0), 'cess', COALESCE((l -> 'amount' ->> 'x')::numeric, 0))), '[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(COALESCE(w.result -> 'lines', '[]'::jsonb)) l;
  v_ids := public.builder_itc_reversal_approve(w.id, v_me, v_lines);
  RETURN jsonb_build_object('working_id', w.id, 'status', 'APPROVED', 'adjustment_ids', to_jsonb(v_ids));
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['approval_fn_client_approval', 'approval_fn_manual_source_allow',
    'approval_fn_reco_override_opening', 'approval_fn_twob_reopen_filed', 'approval_fn_advance_setoff_override',
    'approval_fn_builder_fsi_consent', 'approval_fn_notice_reply_approval', 'approval_fn_builder_itc_reversal'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(jsonb) FROM public, anon, authenticated', f);
  END LOOP;
END $$;

INSERT INTO public.approval_actions (key, duty, module, label, fn, amount_path) VALUES
  ('client_approval',          'approve_clients', 'clients', 'New client',                          'public.approval_fn_client_approval', NULL),
  ('manual_source_allow',      'approve_returns', 'returns', 'Allow a manual upload',               'public.approval_fn_manual_source_allow', NULL),
  ('reco_override_opening',    'approve_reco',    'reco',    'Override a reconciliation opening',   'public.approval_fn_reco_override_opening', 'amount'),
  ('twob_reopen_filed',        'approve_returns', 'returns', 'Reopen a month filed by mistake',     'public.approval_fn_twob_reopen_filed', NULL),
  ('advance_setoff_override',  'approve_returns', 'returns', 'Advance set-off override',            'public.approval_fn_advance_setoff_override', NULL),
  ('builder_fsi_consent',      'approve_builder', 'builder', 'FSI reverse charge held back',        'public.approval_fn_builder_fsi_consent', NULL),
  ('notice_reply_approval',    'approve_notices', 'notices', 'Reply draft for review',              'public.approval_fn_notice_reply_approval', NULL),
  ('builder_itc_reversal',     'approve_builder', 'builder', 'Builder ITC reversal',                'public.approval_fn_builder_itc_reversal', NULL)
ON CONFLICT (key) DO UPDATE
  SET duty = excluded.duty, module = excluded.module, label = excluded.label, fn = excluded.fn,
      amount_path = excluded.amount_path;

-- Default limit: a GST Manager approves up to Rs 1,00,000 on an action that
-- carries an amount; above it, a holder of approve_any.
INSERT INTO public.approval_limits (action, holder_level, max_amount)
SELECT a, 'gst_manager'::public.app_role, 100000 FROM unnest(ARRAY['reco_override_opening', 'builder_itc_reversal']) a
 WHERE NOT EXISTS (SELECT 1 FROM public.approval_limits l
                    WHERE l.action = a AND l.holder_level::text = 'gst_manager' AND l.position_id IS NULL);

-- ---------------------------------------------------------------------------
-- 5. Items already waiting on their own screens
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approval__existing_items()
RETURNS TABLE (action text, ref_id uuid, client_id uuid, title text, reason text, amount numeric,
               requested_by uuid, requested_at timestamptz, link text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT * FROM (
    -- 1. A new client added by someone other than the Firm Admin.
    SELECT 'client_approval'::text, c.id, c.id,
           'New client: ' || COALESCE(c.name, '(no name)') || COALESCE(' (' || c.gstin || ')', ''),
           'Added by ' || COALESCE(c.approval_requested_by_name, 'someone'),
           NULL::numeric, c.approval_requested_by, c.created_at, '/clients'::text
      FROM public.clients c
     WHERE c.approval_status = 'pending'
    UNION ALL
    -- 2. An advance set-off override asked for.
    SELECT 'advance_setoff_override', o.id, o.client_id,
           'Advance set-off override: ' || split_part(o.return_type, ':', 1) || ' ' || o.period_month,
           o.request_reason, NULL, o.requested_by, o.requested_at, '/advances'
      FROM public.advance_setoff_overrides o
     WHERE o.status = 'PENDING'
    UNION ALL
    -- 3. An FSI instruction received, waiting for approval (not rejected since).
    SELECT 'builder_fsi_consent', f.id, f.client_id,
           'FSI reverse charge held back: ' || COALESCE(bp.name, 'project') || ' ' || f.period_month,
           COALESCE(NULLIF(btrim(f.notes), ''), 'Client''s written instruction received'),
           f.rcm_at_request, f.received_by, f.confirmation_received_at, '/builder'
      FROM public.builder_fsi_consents f
      LEFT JOIN public.builder_projects bp ON bp.id = f.project_id
     WHERE f.confirmation_received_at IS NOT NULL AND f.approved_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.approval_requests r
                        WHERE r.action = 'builder_fsi_consent' AND r.payload ->> 'ref' = f.id::text
                          AND r.status = 'rejected' AND r.decided_at >= GREATEST(f.updated_at, f.confirmation_received_at))
    UNION ALL
    -- 4. A reply draft with the reviewer.
    SELECT 'notice_reply_approval', d.id, n.client_id,
           'Reply draft v' || d.version || ': ' || COALESCE(n.form_code, n.notice_type, 'notice')
             || COALESCE(' ' || n.reference_number, ''),
           'Sent for review by ' || COALESCE(d.author_name, 'staff'),
           NULL, d.author_id, d.updated_at, '/notices/' || n.id
      FROM public.notice_drafts d
      JOIN public.gst_notices n ON n.id = d.notice_id AND n.deleted_at IS NULL
     WHERE d.status = 'in_review'
    UNION ALL
    -- 5. A Builder ITC reversal working submitted.
    SELECT 'builder_itc_reversal', w.id, w.client_id,
           'Builder ITC reversal into GSTR-3B ' || w.posting_period || ': ' || COALESCE(bp.name, 'project'),
           COALESCE(NULLIF(btrim(w.notes), ''), NULLIF(btrim(w.basis_note), ''), 'Working submitted'),
           (SELECT sum(abs(COALESCE((l -> 'amount' ->> 'i')::numeric, 0)) + abs(COALESCE((l -> 'amount' ->> 'c')::numeric, 0))
                     + abs(COALESCE((l -> 'amount' ->> 's')::numeric, 0)) + abs(COALESCE((l -> 'amount' ->> 'x')::numeric, 0)))
              FROM jsonb_array_elements(COALESCE(w.result -> 'lines', '[]'::jsonb)) l),
           w.submitted_by, w.submitted_at, '/builder'
      FROM public.builder_itc_reversal_workings w
      LEFT JOIN public.builder_projects bp ON bp.id = w.project_id
     WHERE w.status = 'SUBMITTED'
  ) x (action, ref_id, client_id, title, reason, amount, requested_by, requested_at, link)
  WHERE public.gst_client_in_scope(x.client_id);
$$;
REVOKE ALL ON FUNCTION public.approval__existing_items() FROM public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Ask, decide, cancel
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approval_request(
  p_action text, p_client uuid, p_payload jsonb, p_amount numeric, p_reason text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me      uuid := public.gst_session_user_id();
  a         public.approval_actions;
  v_payload jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_client  uuid := p_client;
  v_hours   int;
  v_id      uuid;
BEGIN
  IF v_me IS NULL OR NOT public.gst_is_staff() THEN
    RAISE EXCEPTION 'Sign in as staff to ask for an approval.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO a FROM public.approval_actions WHERE key = p_action;
  IF a.key IS NULL THEN
    RAISE EXCEPTION 'Unknown approval: %.', p_action USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_typeof(v_payload) <> 'object' THEN
    RAISE EXCEPTION 'The request''s details must be an object.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason of at least 5 characters.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_payload ? 'ref' OR v_payload ? 'approve' THEN
    RAISE EXCEPTION 'A request names its item by its own fields, not ref or approve.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_payload ? 'client_id' THEN
    IF v_client IS NULL THEN
      v_client := (v_payload ->> 'client_id')::uuid;
    ELSIF (v_payload ->> 'client_id')::uuid IS DISTINCT FROM v_client THEN
      RAISE EXCEPTION 'The request names two different clients.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;
  IF v_client IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.clients WHERE id = v_client) THEN
      RAISE EXCEPTION 'Client not found.' USING ERRCODE = 'no_data_found';
    END IF;
    IF NOT public.gst_client_in_scope(v_client) THEN
      RAISE EXCEPTION 'This client is not one you may work on.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    v_payload := v_payload || jsonb_build_object('client_id', v_client);
  END IF;

  SELECT r.id INTO v_id FROM public.approval_requests r
   WHERE r.action = p_action AND r.client_id IS NOT DISTINCT FROM v_client AND r.payload = v_payload
     AND r.status = 'pending' AND r.requested_by = v_me
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN v_id;  -- already waiting
  END IF;

  SELECT rt.hours INTO v_hours FROM public.approval_routes rt WHERE rt.module = a.module ORDER BY rt.step LIMIT 1;
  INSERT INTO public.approval_requests (action, client_id, payload, amount, reason, requested_by, step, due_at)
  VALUES (p_action, v_client, v_payload, public.approval__amount(p_action, v_payload, p_amount), btrim(p_reason), v_me,
          1, now() + make_interval(hours => COALESCE(v_hours, 24)))
  RETURNING id INTO v_id;
  PERFORM public.approval__log(v_id, 'requested', btrim(p_reason));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.approval_decide(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me    uuid := public.gst_session_user_id();
  r       public.approval_requests;
  v_note  text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_block text;
  v_item  boolean;
  v_res   jsonb;
  v_msg   text;
BEGIN
  IF p_approve IS NULL THEN
    RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO r FROM public.approval_requests WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'That request is no longer there.' USING ERRCODE = 'no_data_found';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'That request is already %.', r.status USING ERRCODE = 'check_violation';
  END IF;
  v_block := public.approval__blocker(r.action, r.client_id, r.step, r.requested_by,
                                      CASE WHEN p_approve THEN r.amount END);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT p_approve AND v_note IS NULL THEN
    RAISE EXCEPTION 'Give a reason for rejecting.' USING ERRCODE = 'check_violation';
  END IF;

  v_item := r.payload ? 'ref';
  IF p_approve OR v_item THEN
    BEGIN
      v_res := public.approval__run(r.action, r.payload || jsonb_build_object(
        'approve', p_approve, 'note', v_note, 'request_id', r.id, 'request_reason', r.reason,
        'requested_by', r.requested_by, 'client_id', r.client_id));
    EXCEPTION WHEN others THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      UPDATE public.approval_requests
         SET status = 'failed', decided_by = v_me, decided_at = now(), decision_note = v_note,
             result = jsonb_build_object('error', v_msg, 'approve', p_approve)
       WHERE id = r.id;
      PERFORM public.approval__log(r.id, 'failed', v_note, jsonb_build_object('error', v_msg, 'approve', p_approve));
      RETURN jsonb_build_object('id', r.id, 'status', 'failed', 'error', v_msg);
    END;
  END IF;

  UPDATE public.approval_requests
     SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
         decided_by = v_me, decided_at = now(), decision_note = v_note, result = v_res
   WHERE id = r.id;
  PERFORM public.approval__log(r.id, CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, v_note, v_res);
  RETURN jsonb_build_object('id', r.id, 'status', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, 'result', v_res);
END;
$$;

-- An item already waiting on its own screen: recorded as a request (asked by
-- whoever asked on that screen, at that time), then decided as any request.
CREATE OR REPLACE FUNCTION public.approval_decide_item(p_action text, p_ref uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  i     record;
  v_id  uuid;
  s     record;
BEGIN
  IF NOT public.gst_is_staff() THEN
    RAISE EXCEPTION 'Sign in as staff to decide approvals.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO i FROM public.approval__existing_items() x WHERE x.action = p_action AND x.ref_id = p_ref LIMIT 1;
  IF i.ref_id IS NULL THEN
    RAISE EXCEPTION 'That item is no longer waiting for a decision.' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT r.id INTO v_id FROM public.approval_requests r
   WHERE r.action = p_action AND r.payload ->> 'ref' = p_ref::text AND r.status = 'pending'
   FOR UPDATE;
  IF v_id IS NULL THEN
    SELECT * INTO s FROM public.approval__age_step((SELECT module FROM public.approval_actions WHERE key = p_action), i.requested_at);
    INSERT INTO public.approval_requests (action, client_id, payload, amount, reason, requested_by, step, due_at, created_at)
    VALUES (p_action, i.client_id,
            jsonb_build_object('ref', p_ref, '_title', i.title, '_link', i.link),
            i.amount,
            CASE WHEN length(btrim(COALESCE(i.reason, ''))) >= 5 THEN btrim(i.reason) ELSE 'Asked on its own screen' END,
            i.requested_by, s.step, s.due_at, COALESCE(i.requested_at, now()))
    RETURNING id INTO v_id;
    INSERT INTO public.approval_log (request_id, action, client_id, event, by_user, by_name, step, note, detail, at)
    VALUES (v_id, p_action, i.client_id, 'requested', i.requested_by, public.approval__name(i.requested_by), s.step,
            i.reason, jsonb_build_object('from', 'its own screen'), COALESCE(i.requested_at, now()));
  END IF;
  RETURN public.approval_decide(v_id, p_approve, p_note);
END;
$$;

CREATE OR REPLACE FUNCTION public.approval_cancel(p_id uuid, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.approval_requests;
BEGIN
  SELECT * INTO r FROM public.approval_requests WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL THEN
    RAISE EXCEPTION 'That request is no longer there.' USING ERRCODE = 'no_data_found';
  END IF;
  IF public.gst_session_user_id() IS NULL OR r.requested_by IS DISTINCT FROM public.gst_session_user_id() THEN
    RAISE EXCEPTION 'Only the person who asked can take a request back.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'That request is already %.', r.status USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.approval_requests
     SET status = 'cancelled', decided_by = r.requested_by, decided_at = now(),
         decision_note = NULLIF(btrim(COALESCE(p_note, '')), '')
   WHERE id = r.id;
  PERFORM public.approval__log(r.id, 'cancelled', NULLIF(btrim(COALESCE(p_note, '')), ''));
  RETURN jsonb_build_object('id', r.id, 'status', 'cancelled');
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. The inbox: what I may decide, what I asked for, and what was decided
--    (last 90 days), with the items waiting on their own screens.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approval_inbox()
RETURNS TABLE (
  box text, request_id uuid, action text, action_label text, module text, ref_id uuid,
  client_id uuid, client_name text, title text, reason text, amount numeric, payload jsonb,
  requested_by uuid, requested_by_name text, requested_at timestamptz, status text, step int,
  due_at timestamptz, decided_by uuid, decided_by_name text, decided_at timestamptz,
  decision_note text, result jsonb, can_decide boolean, blocked_reason text, link text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := public.gst_session_user_id();
BEGIN
  IF v_me IS NULL OR NOT public.gst_is_staff() THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH req AS (
    SELECT r.*, a.label AS a_label, a.module AS a_module,
           public.approval__holds(r.action, r.client_id, r.step) AS holds
      FROM public.approval_requests r
      JOIN public.approval_actions a ON a.key = r.action
     WHERE public.gst_client_in_scope(r.client_id)
       AND (r.status = 'pending' OR r.created_at > now() - interval '90 days' OR r.decided_at > now() - interval '90 days')
  ), req_box AS (
    SELECT q.*,
           CASE WHEN q.requested_by = v_me THEN 'mine'
                WHEN q.status = 'pending' AND q.holds THEN 'to_decide'
                WHEN q.status <> 'pending' AND (q.decided_by = v_me OR q.holds) THEN 'decided'
           END AS bx
      FROM req q
  )
  SELECT b.bx, b.id, b.action, b.a_label, b.a_module, NULLIF(b.payload ->> 'ref', '')::uuid,
         b.client_id, c.name, COALESCE(b.payload ->> '_title', b.a_label), b.reason, b.amount, b.payload,
         b.requested_by, public.approval__name(b.requested_by), b.created_at, b.status, b.step,
         b.due_at, b.decided_by, public.approval__name(b.decided_by), b.decided_at,
         b.decision_note, b.result,
         CASE WHEN b.bx = 'to_decide' THEN public.approval__blocker(b.action, b.client_id, b.step, b.requested_by, b.amount) IS NULL ELSE false END,
         CASE WHEN b.bx = 'to_decide' THEN public.approval__blocker(b.action, b.client_id, b.step, b.requested_by, b.amount) END,
         b.payload ->> '_link'
    FROM req_box b
    LEFT JOIN public.clients c ON c.id = b.client_id
   WHERE b.bx IS NOT NULL

  UNION ALL

  SELECT CASE WHEN i.requested_by = v_me THEN 'mine' ELSE 'to_decide' END,
         NULL::uuid, i.action, a.label, a.module, i.ref_id,
         i.client_id, c.name, i.title, i.reason, i.amount, NULL::jsonb,
         i.requested_by, public.approval__name(i.requested_by), i.requested_at, 'pending'::text, s.step,
         s.due_at, NULL::uuid, NULL::text, NULL::timestamptz,
         NULL::text, NULL::jsonb,
         CASE WHEN i.requested_by IS DISTINCT FROM v_me THEN public.approval__blocker(i.action, i.client_id, s.step, i.requested_by, i.amount) IS NULL ELSE false END,
         CASE WHEN i.requested_by IS DISTINCT FROM v_me THEN public.approval__blocker(i.action, i.client_id, s.step, i.requested_by, i.amount) END,
         i.link
    FROM public.approval__existing_items() i
    JOIN public.approval_actions a ON a.key = i.action
    LEFT JOIN public.clients c ON c.id = i.client_id
    CROSS JOIN LATERAL public.approval__age_step(a.module, i.requested_at) s
   WHERE i.requested_by = v_me OR public.approval__holds(i.action, i.client_id, s.step);
END;
$$;

-- One request's history.
CREATE OR REPLACE FUNCTION public.approval_history(p_id uuid)
RETURNS TABLE (event text, by_name text, step int, note text, detail jsonb, at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT l.event, l.by_name, l.step, l.note, l.detail, l.at
    FROM public.approval_log l
    JOIN public.approval_requests r ON r.id = l.request_id
   WHERE l.request_id = p_id AND public.gst_is_staff() AND public.gst_client_in_scope(r.client_id)
   ORDER BY l.at, l.id;
$$;

-- ---------------------------------------------------------------------------
-- 8. Escalation (hourly) and the daily digest (09:00 IST)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approval_escalate()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r   record;
  n   int := 0;
BEGIN
  IF NOT public.gst_internal_call() AND NOT public.gst_can('approve_any') THEN
    RAISE EXCEPTION 'Escalation runs on its schedule.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR r IN
    SELECT q.id, q.step, nx.step AS next_step, nx.hours
      FROM public.approval_requests q
      JOIN public.approval_actions a ON a.key = q.action
      CROSS JOIN LATERAL (SELECT rt.step, rt.hours FROM public.approval_routes rt
                           WHERE rt.module = a.module AND rt.step > q.step ORDER BY rt.step LIMIT 1) nx
     WHERE q.status = 'pending' AND q.due_at IS NOT NULL AND q.due_at < now()
     FOR UPDATE OF q SKIP LOCKED
  LOOP
    UPDATE public.approval_requests
       SET step = r.next_step, due_at = now() + make_interval(hours => r.hours)
     WHERE id = r.id;
    INSERT INTO public.approval_log (request_id, action, client_id, event, step, detail)
    SELECT q.id, q.action, q.client_id, 'escalated', r.next_step, jsonb_build_object('from_step', r.step)
      FROM public.approval_requests q WHERE q.id = r.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_outbox_kind_check'
                  AND pg_get_constraintdef(oid) LIKE '%approval_digest%')
     AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'email_outbox_kind_check') THEN
    EXECUTE (
      SELECT format('ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check, '
                    'ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN (%s))',
                    string_agg(quote_literal(k), ', ' ORDER BY k))
        FROM (SELECT DISTINCT m[1] AS k
                FROM pg_constraint c,
                     regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''', 'g') m
               WHERE c.conname = 'email_outbox_kind_check' AND c.conrelid = 'public.email_outbox'::regclass
              UNION SELECT 'approval_digest') ks);
  END IF;
END $$;

-- One e-mail a day to each person with something to decide: how many, how
-- many overdue, and the link to /approvals. Nothing is decided from the
-- e-mail. Sent only when this database knows its app address.
CREATE OR REPLACE FUNCTION public.approval_digest()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_origin text;
  v_day    text := to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD');
  u        record;
  v_id     uuid;
  n        int := 0;
BEGIN
  IF NOT public.gst_internal_call() THEN
    RAISE EXCEPTION 'The digest runs on its schedule.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  BEGIN
    v_origin := rtrim(public.tenant_app_origin(), '/');
  EXCEPTION WHEN others THEN
    RETURN 0;
  END;
  IF COALESCE(v_origin, '') = '' THEN
    RETURN 0;
  END IF;

  FOR u IN
    WITH items AS (
      SELECT 'r:' || q.id::text AS k, q.action, q.client_id, q.step, q.requested_by, q.due_at
        FROM public.approval_requests q WHERE q.status = 'pending'
      UNION ALL
      SELECT 'i:' || i.action || ':' || i.ref_id::text, i.action, i.client_id, s.step, i.requested_by, s.due_at
        FROM public.approval__existing_items() i
        JOIN public.approval_actions a ON a.key = i.action
        CROSS JOIN LATERAL public.approval__age_step(a.module, i.requested_at) s
    ), duties AS (
      SELECT DISTINCT it.k, it.client_id, it.requested_by, it.due_at, d.duty
        FROM items it
        JOIN public.approval_actions a ON a.key = it.action
        CROSS JOIN LATERAL (SELECT a.duty
                            UNION SELECT rt.approver_duty FROM public.approval_routes rt
                                   WHERE rt.module = a.module AND rt.step <= it.step) d(duty)
    ), per AS (
      SELECT DISTINCT du.k, du.due_at, h.uid
        FROM duties du
        CROSS JOIN LATERAL public.gst_duty_holders(du.duty, du.client_id) h(uid)
       WHERE h.uid IS DISTINCT FROM du.requested_by
    )
    SELECT per.uid, p.email, p.first_name, count(*) AS total, count(*) FILTER (WHERE per.due_at < now()) AS overdue
      FROM per
      JOIN public.profiles p ON p.user_id = per.uid
     WHERE p.email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     GROUP BY per.uid, p.email, p.first_name
  LOOP
    INSERT INTO public.email_outbox (to_email, kind, template_key, subject, body, status, dedupe_key)
    VALUES (lower(btrim(u.email)), 'approval_digest', 'approval_digest',
            format('%s approval%s waiting for you%s', u.total, CASE WHEN u.total = 1 THEN '' ELSE 's' END,
                   CASE WHEN u.overdue > 0 THEN format(' (%s overdue)', u.overdue) ELSE '' END),
            format('<p>Dear %s,</p><p>%s request%s in GST Keeper wait%s for your decision%s.</p>'
                   '<p><a href="%s/approvals">Open Approvals</a> to review %s. Requests are decided only in GST Keeper, never from this e-mail.</p>',
                   public.html_escape(COALESCE(NULLIF(btrim(u.first_name), ''), 'colleague')),
                   u.total, CASE WHEN u.total = 1 THEN '' ELSE 's' END, CASE WHEN u.total = 1 THEN 's' ELSE '' END,
                   CASE WHEN u.overdue > 0 THEN format(', %s of them past the time set for them', u.overdue) ELSE '' END,
                   public.html_escape(v_origin), CASE WHEN u.total = 1 THEN 'it' ELSE 'them' END),
            'pending', 'approval_digest:' || u.uid::text || ':' || v_day)
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname IN ('approval-escalate', 'approval-digest');
    PERFORM cron.schedule('approval-escalate', '7 * * * *', 'SELECT public.approval_escalate()');
    -- 09:00 IST = 03:30 UTC
    PERFORM cron.schedule('approval-digest', '30 3 * * *', 'SELECT public.approval_digest()');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 9. Grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.approval__name(uuid)', 'public.approval__amount(text, jsonb, numeric)',
    'public.approval__age_step(text, timestamptz)', 'public.approval__holds(text, uuid, integer)',
    'public.approval__blocker(text, uuid, integer, uuid, numeric)', 'public.approval__run(text, jsonb)',
    'public.approval__log(uuid, text, text, jsonb)', 'public.approval_escalate()', 'public.approval_digest()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.approval_request(text, uuid, jsonb, numeric, text)', 'public.approval_decide(uuid, boolean, text)',
    'public.approval_decide_item(text, uuid, boolean, text)', 'public.approval_cancel(uuid, text)',
    'public.approval_inbox()', 'public.approval_history(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 10. Checks (each should return the value in its comment)
-- ---------------------------------------------------------------------------
-- SELECT count(*) FROM public.approval_actions;                          -- 8
-- SELECT count(*) FROM public.approval_routes;                           -- 12
-- SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'approval-%'; -- 2 rows
-- SELECT count(*) FROM public.approval_inbox();                           -- 0 rows without a staff session
