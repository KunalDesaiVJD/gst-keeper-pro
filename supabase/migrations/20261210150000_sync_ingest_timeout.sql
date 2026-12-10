-- Notices pulled but never saved (10 Dec 2026, Unity Organics and SBL-GJ).
--
-- The extension saves a pull with the public (anon) key, whose role has a 3 s
-- statement_timeout. sync_ingest ends with notices_sweep, which re-links the
-- client's cases (notice_case_links_refresh); every auto link it writes goes
-- through the confidence gate, which reads the client's numbers and case
-- parts again (about 130 ms a link). SBL-GJ (87 notices, 199 case folder
-- items, 27 links) needs about 4.6 s, so every save since 12 Oct ended in
-- "57014 canceling statement due to statement timeout": the portal was read,
-- nothing was written, and Notices & Litigation kept showing the old status.
-- Unity Organics and a few others sit near the limit and fail on a cold cache.
--
-- The doors the extension saves through get their own 60 s limit. PostgREST
-- applies a function's statement_timeout to the call, so this needs no
-- change in the extension. Idempotent.

ALTER FUNCTION public.sync_ingest(uuid, uuid, text, jsonb, text, boolean, text) SET statement_timeout = '60s';
ALTER FUNCTION public.sync_ingest_applications(uuid, uuid, jsonb, text[], text, boolean) SET statement_timeout = '60s';
ALTER FUNCTION public.notices_sweep(uuid) SET statement_timeout = '60s';

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = 'sync_notice_details'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET statement_timeout = %L', f, '60s');
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
