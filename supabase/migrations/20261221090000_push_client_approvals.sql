-- Phone notifications for clients waiting for approval (21 Dec 2026).
--
-- Found: push_due_items() (20261220060000) read the screens' waiting items
-- through approval__existing_items(), which keeps only the clients the
-- *calling session* may see (gst_client_in_scope). The cron call that sends
-- phone notifications has no session, so gst_actor_hidden_clients() hid every
-- client still waiting for approval, and nobody holding the duty
-- "approve_clients" was ever notified on the phone (push-notify answered
-- users 0, items 0 while two clients waited).
--
--   1. approval__existing_items_all(): the same waiting items with no session
--      filter (service role only); approval__existing_items() is that list
--      filtered by the caller's scope, exactly as before.
--   2. push_due_items() reads the unfiltered list; each person still hears
--      only of items they may decide (gst_user_can with the client, which
--      checks the duty from Roles & Responsibilities and the client allotment).
--      A client to approve opens the phone's Approvals screen.
--   3. A new client saved waiting for approval asks push-notify to send at
--      once (pg_net, the cron's own headers), instead of waiting up to 15
--      minutes for the next cron run. A failure never stops the save.
--
-- Safe to run twice. Names no address: tenant_supabase_url() / gst_cron_secret().

-- 1. ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approval__existing_items_all()
RETURNS TABLE (action text, ref_id uuid, client_id uuid, title text, reason text, amount numeric,
               requested_by uuid, requested_at timestamptz, link text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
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
   WHERE w.status = 'SUBMITTED';
$function$;
REVOKE ALL ON FUNCTION public.approval__existing_items_all() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approval__existing_items_all() TO service_role;

CREATE OR REPLACE FUNCTION public.approval__existing_items()
RETURNS TABLE (action text, ref_id uuid, client_id uuid, title text, reason text, amount numeric,
               requested_by uuid, requested_at timestamptz, link text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT x.* FROM public.approval__existing_items_all() x
   WHERE public.gst_client_in_scope(x.client_id);
$function$;

-- 2. ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_due_items(p_limit int DEFAULT 500)
RETURNS TABLE (user_id uuid, item_key text, title text, body text, url text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  RETURN QUERY
  WITH subs AS (
    SELECT DISTINCT s.user_id AS uid FROM public.push_subscriptions s
     WHERE s.user_kind = 'staff' AND s.failures < 10
  ), items AS (
    -- Notices
    SELECT f.assign_to_user_id AS uid, 'notice:' || f.id::text AS k,
           CASE WHEN f.is_overdue THEN 'Notice overdue' WHEN f.days_to_due = 0 THEN 'Notice due today'
                WHEN f.days_to_due = 1 THEN 'Notice due tomorrow' ELSE 'Notice due in ' || f.days_to_due || ' days' END AS t,
           coalesce(nullif(f.form_label, ''), nullif(f.form_code, ''), 'Notice') || ' · ' || coalesce(f.client_name, 'client') AS b,
           '/notices/' || f.id::text AS u
      FROM public.notice_facts f
      JOIN subs ON subs.uid = f.assign_to_user_id
     WHERE f.is_open AND (f.is_overdue OR f.days_to_due BETWEEN 0 AND 2)
    UNION ALL
    -- Approval requests (the engine)
    SELECT subs.uid, 'approval:' || r.id::text,
           'Approval waiting for you',
           coalesce(nullif(r.payload ->> '_title', ''), a.label) || coalesce(' · ' || c.name, ''),
           '/approvals'
      FROM public.approval_requests r
      JOIN public.approval_actions a ON a.key = r.action
      LEFT JOIN public.clients c ON c.id = r.client_id
      CROSS JOIN subs
     WHERE r.status = 'pending'
       AND r.requested_by IS DISTINCT FROM subs.uid
       AND (public.gst_user_can(subs.uid, a.duty, r.client_id)
            OR EXISTS (SELECT 1 FROM public.approval_routes rt
                        WHERE rt.module = a.module AND rt.step <= GREATEST(r.step, 1)
                          AND public.gst_user_can(subs.uid, rt.approver_duty, r.client_id)))
    UNION ALL
    -- The screens' own waiting items (a new client to approve, ...), not
    -- filtered by a session (this runs from cron): each person by their duty.
    SELECT subs.uid, 'approval-item:' || i.action || ':' || coalesce(i.ref_id::text, ''),
           CASE WHEN i.action = 'client_approval' THEN 'New client to approve' ELSE 'Approval waiting for you' END,
           CASE WHEN i.action = 'client_approval' THEN coalesce(i.title, a.label) || coalesce(' · ' || i.reason, '')
                ELSE coalesce(i.title, a.label) END,
           CASE WHEN i.action = 'client_approval' THEN '/approvals' ELSE coalesce(nullif(i.link, ''), '/approvals') END
      FROM public.approval__existing_items_all() i
      JOIN public.approval_actions a ON a.key = i.action
      CROSS JOIN subs
     WHERE i.requested_by IS DISTINCT FROM subs.uid
       AND public.gst_user_can(subs.uid, a.duty, i.client_id)
    UNION ALL
    -- Annual return workings returned for changes
    SELECT x.target, 'annual-returned:' || p.client_id::text || ':' || p.financial_year || ':' || p.returned_at::text,
           'Annual return returned to you',
           'GSTR-9 / 9C FY ' || p.financial_year || coalesce(' · ' || c.name, '') || coalesce(' · from ' || p.returned_by_name, ''),
           '/annual-return?client=' || p.client_id::text
      FROM public.annual_return_periods p
      CROSS JOIN LATERAL (SELECT CASE WHEN p.returned_to = 'verifier' THEN coalesce(p.verifier_id, p.returned_to_user_id)
                                      ELSE coalesce(p.preparer_id, p.returned_to_user_id) END AS target) x
      JOIN subs ON subs.uid = x.target
      LEFT JOIN public.clients c ON c.id = p.client_id
     WHERE p.returned_at IS NOT NULL
  )
  SELECT i.uid, i.k, i.t, i.b, i.u
    FROM items i
   WHERE i.uid IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.push_sent_log l
                      WHERE l.user_id = i.uid AND l.item_key = i.k AND l.sent_on = v_today)
   LIMIT GREATEST(coalesce(p_limit, 500), 1);
END;
$function$;
REVOKE ALL ON FUNCTION public.push_due_items(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_due_items(int) TO service_role;

-- 3. ---------------------------------------------------------------------------
-- Ask push-notify to send now (the same call the cron makes). Asynchronous
-- (pg_net queues it after COMMIT); any failure is swallowed so a save never fails.
CREATE OR REPLACE FUNCTION public.push_notify_now()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF to_regnamespace('net') IS NULL OR public.tenant_supabase_url() IS NULL THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := public.tenant_supabase_url() || '/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'gst_cron_anon_key'), ''),
      'x-gst-cron', public.gst_cron_secret()
    ),
    body := '{"action":"send"}'::jsonb,
    timeout_milliseconds := 30000
  );
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_notify_now: %', SQLERRM;
END;
$function$;
REVOKE ALL ON FUNCTION public.push_notify_now() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_notify_now() TO service_role;

CREATE OR REPLACE FUNCTION public.clients_push_pending_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF NEW.approval_status = 'pending'
     AND (TG_OP = 'INSERT' OR OLD.approval_status IS DISTINCT FROM 'pending') THEN
    PERFORM public.push_notify_now();
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.clients_push_pending_approval() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS z_clients_push_pending_approval ON public.clients;
CREATE TRIGGER z_clients_push_pending_approval
  AFTER INSERT OR UPDATE OF approval_status ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_push_pending_approval();

-- Check (as the service role): SELECT * FROM public.push_due_items(20);
