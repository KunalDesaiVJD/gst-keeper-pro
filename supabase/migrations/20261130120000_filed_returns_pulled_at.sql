-- When each filed return was last pulled from the portal (30 Nov 2026).
--
-- Every Reports Hub Pull now asks first, listing month by month what is held
-- and when it was pulled, and every report prints those times. updated_at
-- could not say it: a failed re-pull by an extension before 0.20.0 wrote its
-- 'PULL FAILED' status without touching updated_at, and a successful one could
-- not be told from a failed one by the time alone.
--
--   pulled_at  : the last write that brought usable figures (a non-empty
--                summary, or full_json) with a status that is not a failure.
--                Extension 0.20.0 sends it; this trigger fills it for older ones.
--   updated_at : every write, failures included (the time of the last try).
--
-- Idempotent: safe to run again.

ALTER TABLE public.gst_filed_returns ADD COLUMN IF NOT EXISTS pulled_at timestamptz;

CREATE OR REPLACE FUNCTION public.gst_filed_returns_pull_stamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_failed boolean := coalesce(NEW.status, '') ~* '^(PULL FAILED|NOT FILED|NOT GENERATED|NOT FOUND)';
  v_usable boolean := (NEW.summary IS NOT NULL AND NEW.summary <> '{}'::jsonb AND jsonb_typeof(NEW.summary) = 'object')
                      OR NEW.full_json IS NOT NULL;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- The time of this try, even when the writer did not send one.
    IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
      NEW.updated_at := now();
    END IF;
    IF v_failed OR NOT v_usable THEN
      -- A failure never moves the last good pull.
      NEW.pulled_at := OLD.pulled_at;
    ELSIF NEW.pulled_at IS NOT DISTINCT FROM OLD.pulled_at THEN
      -- A successful write by a writer that did not send the time (an
      -- extension before 0.20.0, an upload): this is when it was pulled.
      NEW.pulled_at := now();
    END IF;
  ELSE
    IF v_failed OR NOT v_usable THEN
      NEW.pulled_at := NULL;
    ELSIF NEW.pulled_at IS NULL THEN
      NEW.pulled_at := coalesce(NEW.updated_at, now());
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- The change log: a new pull time alone is not a change of figures.
DO $$
BEGIN
  IF to_regproc('public.gst_change_log_attach') IS NOT NULL THEN
    PERFORM public.gst_change_log_attach('gst_filed_returns', p_summary => '{full_json}', p_skip => '{pulled_at}');
  END IF;
END $$;

DROP TRIGGER IF EXISTS gst_filed_returns_pull_stamp ON public.gst_filed_returns;

-- Rows held before today: their last write is the best record of the pull.
UPDATE public.gst_filed_returns
   SET pulled_at = coalesce(full_json_pulled_at, updated_at)
 WHERE pulled_at IS NULL
   AND coalesce(status, '') !~* '^(PULL FAILED|NOT FILED|NOT GENERATED|NOT FOUND)'
   AND ((summary IS NOT NULL AND summary <> '{}'::jsonb) OR full_json IS NOT NULL);

CREATE INDEX IF NOT EXISTS gst_filed_returns_client_type_period_idx
  ON public.gst_filed_returns (client_id, return_type, period_month);

CREATE TRIGGER gst_filed_returns_pull_stamp
  BEFORE INSERT OR UPDATE ON public.gst_filed_returns
  FOR EACH ROW EXECUTE FUNCTION public.gst_filed_returns_pull_stamp();
