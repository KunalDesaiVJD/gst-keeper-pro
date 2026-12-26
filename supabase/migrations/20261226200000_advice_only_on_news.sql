-- GST Keeper: the AI looks at a case again only when something new arrived
-- (the firm, 26 Dec 2026: "only new notices & any documents pulled inside our
-- database should be read by AI so that we can smartly save the database load").
--
-- Why. Each notice and each document is already read once (ai_documents,
-- notice_extractions, notice_read_hash). But "What to do now" was looked for
-- every 5 minutes over up to 120 open cases (notice_case_advice_claim: 5.2 s
-- of the live database each time), although nothing had come.
--
-- What.
--   1. notice_case_advice_news(since) names the clients with news and when: a
--      paper new, changed or removed, a document read, an edit by staff, a link
--      made by a person, or advice asked for or due to be tried again.
--   2. ai_runner_status.advice_checked_at remembers up to when all was looked at.
--   3. The claim looks only at those clients, and at a case already advised only
--      when the news is later than its advice. No news: it reads no case at all,
--      and the schedule does not call the Edge Function.
-- A case is no longer sent again only because a date passed; "Ask again" does.
-- Safe to run twice.

ALTER TABLE public.ai_runner_status ADD COLUMN IF NOT EXISTS advice_checked_at timestamptz;
COMMENT ON COLUMN public.ai_runner_status.advice_checked_at IS 'Up to when every case with news was looked at for "What to do now" (notice_case_advice_claim).';

CREATE OR REPLACE FUNCTION public.notice_case_advice_news(p_since timestamptz)
RETURNS TABLE (client_id uuid, at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT x.client_id, max(x.at)
    FROM (
      SELECT i.client_id, i.created_at AS at FROM public.sync_run_items i
       WHERE i.created_at >= p_since AND i.rows_new + i.rows_changed + i.rows_removed > 0
      UNION ALL
      SELECT g.client_id, greatest(g.created_at, g.edited_at, g.deleted_at, g.stage_changed_at) FROM public.gst_notices g
       WHERE greatest(g.created_at, g.edited_at, g.deleted_at, g.stage_changed_at) >= p_since
      UNION ALL
      SELECT e.client_id, e.created_at FROM public.notice_events e WHERE e.created_at >= p_since
      UNION ALL
      SELECT f.client_id, greatest(f.first_seen_at, f.deleted_at) FROM public.gst_case_folder_items f
       WHERE greatest(f.first_seen_at, f.deleted_at) >= p_since
      UNION ALL
      SELECT d.client_id, d.updated_at FROM public.ai_documents d WHERE d.status = 'done' AND d.updated_at >= p_since
      UNION ALL
      -- The system's own links are written afresh at every refresh, so they are no news.
      SELECT l.client_id, l.created_at FROM public.notice_case_links l WHERE l.source <> 'auto' AND l.created_at >= p_since
      UNION ALL
      SELECT a.client_id, CASE a.status WHEN 'queued' THEN a.updated_at
                                        WHEN 'running' THEN a.started_at + interval '10 minutes'
                                        ELSE a.finished_at + interval '6 hours' END
        FROM public.notice_case_advice a WHERE a.status IN ('queued', 'running', 'failed')
    ) x
   WHERE x.at >= p_since AND x.at <= now()
   GROUP BY x.client_id
$$;
REVOKE ALL ON FUNCTION public.notice_case_advice_news(timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notice_case_advice_claim(p_agent text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r       record;
  v_since timestamptz;
  v_news  jsonb;
BEGIN
  IF NOT coalesce((SELECT read_enabled FROM public.ai_settings WHERE id), false) THEN RETURN NULL; END IF;
  -- Never run here before: the last two days.
  v_since := coalesce((SELECT advice_checked_at FROM public.ai_runner_status WHERE id), now() - interval '2 days');
  SELECT jsonb_object_agg(n.client_id, n.at) INTO v_news FROM public.notice_case_advice_news(v_since) n;
  IF v_news IS NOT NULL THEN
    FOR r IN
      SELECT c.client_id, c.case_key, a.status, a.inputs_hash
        FROM public.notice_cases c
        LEFT JOIN public.notice_case_advice a ON a.client_id = c.client_id AND a.case_key = c.case_key
       WHERE c.client_id IN (SELECT k::uuid FROM jsonb_object_keys(v_news) k)
         AND c.is_open AND c.track <> 'other'
         AND (a.client_id IS NULL OR a.status = 'queued'
              OR (a.status = 'running' AND a.started_at < now() - interval '10 minutes')
              OR (a.status = 'done' AND coalesce(a.started_at, '-infinity') <= (v_news ->> c.client_id::text)::timestamptz)
              OR (a.status = 'failed' AND a.finished_at < now() - interval '6 hours'))
       ORDER BY (a.status = 'queued') DESC NULLS LAST, (a.client_id IS NULL) DESC, c.is_overdue DESC, c.is_due_in_7 DESC,
                (c.new_items > 0) DESC, c.next_due ASC NULLS LAST
    LOOP
      IF r.status IS NULL OR r.status IN ('queued', 'running', 'failed')
         OR r.inputs_hash IS DISTINCT FROM public.notice_case_advice_hash(r.client_id, r.case_key) THEN
        RETURN public.notice_case_advice_begin(r.client_id, r.case_key, p_agent, NULL);
      END IF;
    END LOOP;
  END IF;
  -- All looked at. Two minutes are kept back for a save that began earlier and is not committed yet.
  UPDATE public.ai_runner_status SET advice_checked_at = now() - interval '2 minutes' WHERE id;
  RETURN NULL;
END;
$$;

-- The schedule calls the Edge Function only when there is news. The function's
-- text is this database's own (its address and headers), so it is patched.
DO $do$
DECLARE
  v_def text := pg_get_functiondef('public.notice_case_advice_dispatch()'::regprocedure);
  v_at  text := 'THEN RETURN false; END IF;';
  v_pos int  := position(v_at IN v_def);
BEGIN
  IF position('notice_case_advice_news' IN v_def) > 0 THEN RETURN; END IF;
  IF v_pos = 0 THEN RAISE EXCEPTION 'notice_case_advice_dispatch is not the version this migration knows'; END IF;
  EXECUTE overlay(v_def PLACING v_at || $x$
  -- Nothing new since every case was looked at: no call (20261226200000).
  IF NOT EXISTS (SELECT 1 FROM public.notice_case_advice_news(
       coalesce((SELECT advice_checked_at FROM public.ai_runner_status WHERE id), now() - interval '2 days'))) THEN
    RETURN false;
  END IF;$x$ FROM v_pos FOR length(v_at));
END
$do$;
