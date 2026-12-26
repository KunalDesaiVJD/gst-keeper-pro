-- GST Keeper: a vendor lookup run that went silent is closed (26 Dec 2026).
--
-- Why. A run whose portal tab was closed, or whose PC slept, never wrote its
-- end: 16 such runs stood 'started' or 'running' for ever, so the report read
-- a dead run as one that may still answer.
--
-- What. vendor_lookup_runs_close_silent() closes every run still open that has
-- said nothing for 2 hours (its last heartbeat, else when it was asked for):
-- status 'stopped', with the reason. The counts it had saved stay. A run in
-- progress beats every few seconds, and one that does come back writes its own
-- status again. It runs whenever a new run is asked for, and once here.
-- Safe to run twice.

CREATE OR REPLACE FUNCTION public.vendor_lookup_runs_close_silent()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE public.vendor_lookup_runs r
     SET status = 'stopped',
         finished_at = COALESCE(r.finished_at, r.heartbeat_at, r.requested_at),
         stop_reason = COALESCE(NULLIF(r.stop_reason, ''),
           'No word from the extension for 2 hours; closed by the app. Pull again: it asks what is still missing.')
   WHERE r.id IN (
     SELECT x.id FROM public.vendor_lookup_runs x
      WHERE x.status IN ('planned', 'started', 'running')
        AND COALESCE(x.heartbeat_at, x.requested_at) < now() - interval '2 hours'
      FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.vendor_lookup_runs_close_silent() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.vendor_lookup_runs_close_silent_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.vendor_lookup_runs_close_silent();
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.vendor_lookup_runs_close_silent_trg() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS vendor_lookup_runs_close_silent ON public.vendor_lookup_runs;
CREATE TRIGGER vendor_lookup_runs_close_silent
  AFTER INSERT ON public.vendor_lookup_runs
  FOR EACH STATEMENT EXECUTE FUNCTION public.vendor_lookup_runs_close_silent_trg();

SELECT public.vendor_lookup_runs_close_silent();
