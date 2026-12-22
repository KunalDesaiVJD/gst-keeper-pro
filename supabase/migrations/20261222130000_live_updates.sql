-- Live updates (22 Dec 2026): a screen shows another person's change by itself.
--
-- Supabase Realtime cannot see GST Keeper's own sign-in (x-gst-session), so
-- nothing about a client may be sent on it. So:
--   1. a statement trigger on each working table (live_note) writes to the
--      private live_changes which table, client and period changed, and by
--      whom: one row a transaction for each, never a figure;
--   2. the same trigger rings a bell on the public Realtime topic 'gst-live':
--      only the kind of work ('annual', 'twob', ...), once a transaction;
--   3. a screen that hears it asks live_changes_since(cursor) with its own
--      session: staff get the clients they are allotted, a client login its own.
-- The cursor is a transaction id, not a sequence: a change that commits after
-- a later one is never skipped (it may be given twice; the app drops repeats).
-- Neither part can fail a save: errors in live_note are only a warning.
-- Off switch: Settings -> Controls, "Live updates" (policy live_updates).
-- Read docs/LIVE_UPDATES.md. Safe to run twice.

-- 1. The list of changes (kept a day) -----------------------------------------
CREATE TABLE IF NOT EXISTS public.live_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  area text NOT NULL,
  table_name text NOT NULL,
  client_id uuid,
  period text,
  actor_id uuid,
  actor_name text,
  tab text
);
-- No key to clients: a deleted client's last change is still told, and a save never waits on it.
CREATE UNIQUE INDEX IF NOT EXISTS live_changes_once
  ON public.live_changes (xid, table_name, COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(period, '')); -- uuid-ok
CREATE INDEX IF NOT EXISTS live_changes_at ON public.live_changes (at);
ALTER TABLE public.live_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_changes FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.live_changes IS 'Which table, client and period changed (one day). No policy on purpose: read only through live_changes_since().';

-- A read-only firm (licence) must not fail here.
CREATE OR REPLACE FUNCTION public.licence_guard_exempt(p_table text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT p_table LIKE 'auth\_%' OR p_table LIKE 'gst\_change\_log%' OR p_table LIKE 'tenant\_%'
      OR p_table IN ('admin_alerts', 'doc_links', 'doc_link_opens', 'app_migrations', 'assistant_usage', 'live_changes');
$$;
DROP TRIGGER IF EXISTS zz_licence_write_guard ON public.live_changes;

-- 2. The switch (Settings -> Controls) ----------------------------------------
INSERT INTO public.gst_policy_defs (key, module, label, kind, allowed, default_value, per_client, locked, risk, help, sort) VALUES
  ('live_updates', 'Screens', 'Live updates', 'choice',
   '{"values":["on","off"]}', '"on"', false, false,
   'Off: a screen shows another person''s change only when it is opened again or the tab is returned to.',
   'On: open screens update by themselves within a few seconds of another person''s save.', 210)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, label = excluded.label, kind = excluded.kind,
  allowed = excluded.allowed, default_value = excluded.default_value, per_client = excluded.per_client,
  locked = excluded.locked, risk = excluded.risk, help = excluded.help, sort = excluded.sort;
UPDATE public.gst_policy_defs SET enforced = true, enforced_where = 'live_note() and live_changes_since()' WHERE key = 'live_updates';

-- 3. The trigger --------------------------------------------------------------
-- TG_ARGV: area, the row's client and the row's period (SQL over the row x).
CREATE OR REPLACE FUNCTION public.live_note()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_row text := format('SELECT DISTINCT (%s)::uuid, (%s)::text FROM ', TG_ARGV[1], TG_ARGV[2]);
  v_src text;
  v_actor uuid;
  v_name text;
  v_tab text;
  v_n bigint;
  v_rung text;
BEGIN
  IF public.gst_policy('live_updates') = '"off"'::jsonb THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    v_src := v_row || 'live_new x';
  ELSIF TG_OP = 'DELETE' THEN
    v_src := v_row || 'live_old x';
  ELSE
    -- Rows whose content changed (a stamp alone is not news), and a client or month they moved out of.
    v_src := format($q$
      SELECT DISTINCT d.c, d.p FROM (
        SELECT to_jsonb(x) - $1 AS j, (%1$s)::uuid AS c, (%2$s)::text AS p FROM live_new x
        EXCEPT SELECT to_jsonb(x) - $1, (%1$s)::uuid, (%2$s)::text FROM live_old x) d
      UNION (SELECT (%1$s)::uuid, (%2$s)::text FROM live_old x EXCEPT SELECT (%1$s)::uuid, (%2$s)::text FROM live_new x)$q$,
      TG_ARGV[1], TG_ARGV[2]);
  END IF;

  v_actor := public.gst_verified_actor();
  IF public.gst_session_kind() = 'client' THEN
    v_name := 'the client';
  ELSIF v_actor IS NOT NULL THEN
    SELECT p.first_name INTO v_name FROM public.profiles p WHERE p.user_id = v_actor;
  END IF;
  v_tab := substring(COALESCE(NULLIF(current_setting('request.headers', true), ''), '{}')::jsonb ->> 'x-gst-request'
                     FROM '([0-9a-f]{8})-[0-9a-f]+$');

  EXECUTE format('INSERT INTO public.live_changes (area, table_name, client_id, period, actor_id, actor_name, tab)
                  SELECT $2, $3, y.c, y.p, $4, $5, $6 FROM (%s) y(c, p) ON CONFLICT DO NOTHING', v_src)
    USING ARRAY['updated_at', 'synced_at', 'last_synced_at', 'last_seen_at', 'heartbeat_at'],
          TG_ARGV[0], TG_TABLE_NAME::text, v_actor, v_name, v_tab;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    RETURN NULL;
  END IF;

  -- The bell: the area only, once a transaction. realtime.send never raises.
  v_rung := COALESCE(current_setting('gst.live_rung', true), '');
  IF position(',' || TG_ARGV[0] || ',' IN v_rung) = 0 AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
    PERFORM set_config('gst.live_rung', v_rung || ',' || TG_ARGV[0] || ',', true);
    EXECUTE 'SELECT realtime.send($1, ''changed'', ''gst-live'', false)' USING jsonb_build_object('area', TG_ARGV[0]);
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'live_note(%): %', TG_TABLE_NAME, SQLERRM;
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.live_note() FROM PUBLIC, anon, authenticated;

-- Puts the trigger on one table; the client and period come from the columns it has.
CREATE OR REPLACE FUNCTION public.live_attach(p_table text, p_area text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  cols text[];
  c text;
  p text;
  args text;
BEGIN
  SELECT array_agg(a.attname::text) INTO cols
    FROM pg_attribute a JOIN pg_class k ON k.oid = a.attrelid
   WHERE k.relnamespace = 'public'::regnamespace AND k.relname = p_table AND k.relkind = 'r'
     AND a.attnum > 0 AND NOT a.attisdropped;
  IF cols IS NULL THEN
    RAISE NOTICE 'live_attach: no table %', p_table;
    RETURN false;
  END IF;
  c := CASE WHEN p_table = 'clients' THEN 'x.id'
            WHEN 'client_id' = ANY (cols) THEN 'x.client_id'
            WHEN 'project_id' = ANY (cols) THEN '(SELECT r.client_id FROM public.builder_projects r WHERE r.id = x.project_id)'
            WHEN 'notice_id' = ANY (cols) THEN '(SELECT r.client_id FROM public.gst_notices r WHERE r.id = x.notice_id)'
            WHEN 'matter_id' = ANY (cols) THEN '(SELECT r.client_id FROM public.litigation_matters r WHERE r.id = x.matter_id)'
            ELSE 'NULL' END;
  p := CASE WHEN 'period_month' = ANY (cols) THEN 'x.period_month'
            WHEN 'update_effect_month' = ANY (cols) THEN 'x.update_effect_month'
            WHEN 'financial_year' = ANY (cols) THEN 'x.financial_year'
            ELSE 'NULL' END;
  args := format('%L, %L, %L', p_area, c, p);
  EXECUTE format('DROP TRIGGER IF EXISTS zz_live_insert ON public.%I', p_table);
  EXECUTE format('DROP TRIGGER IF EXISTS zz_live_update ON public.%I', p_table);
  EXECUTE format('DROP TRIGGER IF EXISTS zz_live_delete ON public.%I', p_table);
  EXECUTE format('CREATE TRIGGER zz_live_insert AFTER INSERT ON public.%I REFERENCING NEW TABLE AS live_new FOR EACH STATEMENT EXECUTE FUNCTION public.live_note(%s)', p_table, args);
  EXECUTE format('CREATE TRIGGER zz_live_update AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS live_old NEW TABLE AS live_new FOR EACH STATEMENT EXECUTE FUNCTION public.live_note(%s)', p_table, args);
  EXECUTE format('CREATE TRIGGER zz_live_delete AFTER DELETE ON public.%I REFERENCING OLD TABLE AS live_old FOR EACH STATEMENT EXECUTE FUNCTION public.live_note(%s)', p_table, args);
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.live_attach(text, text) FROM PUBLIC, anon, authenticated;

-- 4. The tables, by area. src/lib/live/tables.ts holds the same list (verify-live-updates.mjs).
SELECT count(public.live_attach(t, a.area))
  FROM (VALUES
-- live-tables
  ('annual', 'annual_return_docs annual_return_periods annual_return_payable_setoffs annual_return_interest_dates annual_return_builder_closes capital_goods_register capital_goods_use_history client_annual_turnover'),
  ('returns', 'gst_filed_returns einvoice_docs einvoice_pulls gst_drc03_filings gst_challans gst_taxpayer_profile gst_cash_ledger_entries gst_credit_ledger_transactions gst_liability_ledger_entries gst_credit_reversal_reclaim_entries gst_rcm_liability_itc_entries gstr2a_import_docs vendor_lookup_runs vendor_gstin_lookups vendor_einvoice_lookups vendor_master_entries'),
  ('twob', 'twob_import_docs books_register bills_not_in_2b bills_not_in_books twob_versions twob_carry_log twob_ever_filed twob_autopost_state'),
  ('itc', 'itc_summaries itc_versions'),
  ('rcm', 'rcm_data rcm_versions rcm_masters'),
  ('reco', 'suspended_reco gst_receivable_reco reco_opening_log manual_source_allowances'),
  ('gstr1', 'gstr1_data gstr1_manual_entries gstr1_upload_versions gstr1_direct_filing_approvals'),
  ('gstr3b', 'gstr3b_adjustments gstr3b_push_versions'),
  ('advances', 'advance_receipts advance_adjustments advance_opening_balances advance_setoff_overrides'),
  ('running', 'gst_running_updates gst_update_versions gst_update_row_versions'),
  ('filing', 'filing_status filing_status_log'),
  ('clients', 'clients client_scheme_history client_approval_log client_liberal_log client_portal_secrets client_reminder_settings contract_projects contract_ra_bills'),
  ('people', 'profiles user_roles user_permissions staff_positions staff_position_permissions staff_user_extra_permissions staff_client_scope staff_client_allotments gst_level_duties gst_duty_grants gst_teams gst_team_members gst_team_clients password_reset_requests'),
  ('approvals', 'approval_requests approval_actions approval_limits approval_routes'),
  ('alerts', 'admin_alerts staff_task_reminders'),
  ('chat', 'chat_messages chat_channel_messages chat_channels chat_channel_members'),
  ('reminders', 'email_outbox email_templates reminder_period_plans reminder_period_emails return_reminder_schedules'),
  ('settings', 'firm_profile gst_policy_values gst_client_groups gst_client_group_members gst_holidays ai_settings assistant_settings auth_security_settings notice_settings notice_type_settings notice_alert_rules notice_form_rules litigation_rules gst_limitation_years autopilot_settings gst_law_authorities reply_templates engagement_letter_templates'),
  ('notices', 'gst_notices gst_case_folder_items gst_portal_applications gst_refund_applications litigation_matters matter_deadlines matter_documents matter_events matter_hearings matter_payments matter_stage_history notice_events notice_issues notice_drafts notice_doc_requests notice_payments notice_officers notice_reply_options reply_annexures notice_case_links notice_case_link_blocks notice_case_link_overrides notice_case_link_reviews notice_case_advice notice_appeal_drafts notice_appeal_ai_runs notice_tribunal_appeals notice_extractions ai_documents ai_learning_pairs ai_assist_runs case_document_labels engagement_letters portal_emails'),
  ('jobs', 'portal_jobs portal_verifications sync_runs sync_run_items client_sync_log'),
  ('builder', 'builder_advance_adjustments builder_booking_members builder_bookings builder_bounce_offsets builder_bounce_reversals builder_bu_agreement_confirmations builder_bu_confirm_answer_history builder_bu_confirm_requests builder_bu_event_units builder_bu_events builder_cancellations builder_client_settings builder_conversions builder_credit_notes builder_dastavej_late_interest builder_excess_tax builder_fsi_consents builder_fsi_workings builder_historical_receipts builder_invoices builder_itc_reversal_workings builder_itc_reversal_years builder_opening_balance_adjustments builder_opening_balances builder_project_area_versions builder_project_groups builder_projects builder_receipts builder_reclassification_periods builder_reclassifications builder_refund_payments builder_unit_charges builder_unit_classification_history builder_units')
-- /live-tables
  ) a(area, tables), regexp_split_to_table(a.tables, ' ') t;

-- 5. What changed since the caller last asked ----------------------------------
-- p_cursor: the cursor of the last answer (NULL = only give me one). Answer:
-- {enabled, cursor, reset, changes: [{id, at, table, client, period, by, tab}]};
-- reset = too much to list, read the screen again.
CREATE OR REPLACE FUNCTION public.live_changes_since(p_cursor text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_kind text := public.gst_session_kind();
  v_staff boolean := public.gst_is_staff();
  v_client uuid;
  v_scope uuid[];
  v_hidden uuid[];
  v_snap pg_snapshot := pg_current_snapshot();
  v_cursor text := pg_snapshot_xmin(v_snap)::text;
  v_changes jsonb;
  v_n int;
BEGIN
  IF NOT v_staff AND v_kind IS DISTINCT FROM 'client' THEN
    RAISE EXCEPTION 'Sign in to GST Keeper again.' USING ERRCODE = '42501';
  END IF;
  IF public.gst_policy('live_updates') = '"off"'::jsonb THEN
    RETURN jsonb_build_object('enabled', false, 'cursor', NULL, 'reset', false, 'changes', '[]'::jsonb);
  END IF;
  IF p_cursor IS NULL THEN
    RETURN jsonb_build_object('enabled', true, 'cursor', v_cursor, 'reset', false, 'changes', '[]'::jsonb);
  END IF;
  IF p_cursor !~ '^[0-9]{1,19}$' OR p_cursor::xid8 > pg_snapshot_xmax(v_snap) THEN
    RETURN jsonb_build_object('enabled', true, 'cursor', v_cursor, 'reset', true, 'changes', '[]'::jsonb);
  END IF;

  IF v_staff THEN
    v_scope := public.gst_actor_client_scope();
    v_hidden := COALESCE(public.gst_actor_hidden_clients(), '{}'::uuid[]);
  ELSE
    v_client := public.gst_session_client_id();
  END IF;

  SELECT count(*), COALESCE(jsonb_agg(jsonb_build_object(
           'id', l.id, 'at', l.at, 'table', l.table_name, 'client', l.client_id, 'period', l.period,
           -- Who: not for chat, nor to a limited person or a client where the client is not known.
           'by', CASE WHEN l.area <> 'chat' AND (l.client_id IS NOT NULL OR (v_staff AND v_scope IS NULL)) THEN l.actor_name END,
           'tab', l.tab) ORDER BY l.id), '[]'::jsonb)
    INTO v_n, v_changes
    FROM (SELECT * FROM public.live_changes c
           WHERE c.xid >= p_cursor::xid8
             AND CASE WHEN v_staff
                      THEN c.client_id IS NULL OR ((v_scope IS NULL OR c.client_id = ANY (v_scope)) AND NOT (c.client_id = ANY (v_hidden)))
                      ELSE c.client_id = v_client OR c.area = 'chat' END
           ORDER BY c.id LIMIT 1001) l;
  IF v_n > 1000 THEN
    RETURN jsonb_build_object('enabled', true, 'cursor', v_cursor, 'reset', true, 'changes', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('enabled', true, 'cursor', v_cursor, 'reset', false, 'changes', v_changes);
END;
$fn$;
REVOKE ALL ON FUNCTION public.live_changes_since(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.live_changes_since(text) TO anon, authenticated, service_role;
INSERT INTO public.gst_client_rpc_allow (name, note) VALUES ('live_changes_since', 'live updates: the client''s own rows')
ON CONFLICT (name) DO NOTHING;

-- 6. Kept a day ----------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'live-changes-prune') THEN
    PERFORM cron.schedule('live-changes-prune', '23 * * * *', $c$DELETE FROM public.live_changes WHERE at < now() - interval '1 day'$c$);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

-- Checks: SELECT count(DISTINCT tgrelid) FROM pg_trigger WHERE tgname = 'zz_live_insert';  -- 184
-- UNDO: DO $u$ DECLARE r record; BEGIN FOR r IN SELECT tgname, tgrelid::regclass t FROM pg_trigger
--   WHERE tgname LIKE 'zz\_live\_%' LOOP EXECUTE format('DROP TRIGGER %I ON %s', r.tgname, r.t); END LOOP; END $u$;
