-- A return is saved only under the client whose GSTIN it carries (26 Dec 2026).
--
-- The portal keeps one login per browser: when another client was logged in
-- while a pull ran, the figures of that client were saved under the first one
-- (18, 21 and 25 Dec 2026). Extension 0.21.13 asks the portal whose login it is
-- before each save; this is the same rule held by the database.
-- 1. A trigger refuses figures whose own GSTIN is not the client's.
-- 2. The figures already saved that way are set aside (kept whole, not deleted)
--    and their months read as failed, to be pulled again.
-- Safe to run twice.

CREATE OR REPLACE FUNCTION public.gst_filed_json_gstin(p jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT g FROM (SELECT upper(btrim(coalesce(NULLIF(p ->> 'gstin', ''), NULLIF(p #>> '{data,gstin}', ''), NULLIF(p #>> '{docdata,gstin}', '')))) AS g) x
   WHERE g ~ '^[0-9]{2}[0-9A-Z]{13}$'
$$;

CREATE OR REPLACE FUNCTION public.gst_filed_returns_own_gstin()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_own text;
  v_in text;
  v_why text;
BEGIN
  -- Only figures this write brings: a note on an older row is not judged.
  IF TG_OP = 'INSERT' OR NEW.summary IS DISTINCT FROM OLD.summary THEN
    v_in := public.gst_filed_json_gstin(NEW.summary);
  END IF;
  SELECT upper(btrim(c.gstin)) INTO v_own FROM public.clients c WHERE c.id = NEW.client_id;
  IF v_own IS NULL OR v_own !~ '^[0-9]{2}[0-9A-Z]{13}$' THEN RETURN NEW; END IF;
  IF (v_in IS NULL OR v_in = v_own) AND (TG_OP = 'INSERT' OR NEW.full_json IS DISTINCT FROM OLD.full_json) THEN
    v_in := public.gst_filed_json_gstin(NEW.full_json);
  END IF;
  IF v_in IS NULL OR v_in = v_own THEN RETURN NEW; END IF;

  v_why := 'PULL FAILED: the figures were those of GSTIN ' || v_in || ', not of this client (' || v_own || '), so they were not saved. Pull again.';
  IF TG_OP = 'UPDATE' THEN
    NEW := OLD;
    IF public.gst_filed_json_hollow(OLD.summary) AND public.gst_filed_json_hollow(OLD.full_json) THEN NEW.status := v_why; END IF;
  ELSE
    NEW.summary := '{}'; NEW.full_json := NULL; NEW.full_json_pulled_at := NULL; NEW.pulled_at := NULL;
    NEW.arn := NULL; NEW.filed_date := NULL; NEW.status := v_why;
  END IF;
  NEW.updated_at := now();
  NEW.last_error := v_why;
  NEW.last_error_at := now();
  RETURN NEW;
END;
$$;

-- By name the last of the BEFORE triggers, so nothing after it clears the reason.
DROP TRIGGER IF EXISTS gst_filed_returns_zz_own_gstin ON public.gst_filed_returns;
CREATE TRIGGER gst_filed_returns_zz_own_gstin
  BEFORE INSERT OR UPDATE ON public.gst_filed_returns
  FOR EACH ROW EXECUTE FUNCTION public.gst_filed_returns_own_gstin();

-- What was set aside: read only in the SQL editor.
CREATE TABLE IF NOT EXISTS public.gst_filed_returns_set_aside (
  return_id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  period_month text NOT NULL,
  return_type text NOT NULL,
  belongs_to_gstin text NOT NULL,
  reason text NOT NULL,
  held jsonb NOT NULL,
  set_aside_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.gst_filed_returns_set_aside IS
  'Pulled figures of another client found under a client, as they stood (held = the whole row). RLS on, no policies: the SQL editor only.';
ALTER TABLE public.gst_filed_returns_set_aside ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gst_filed_returns_set_aside FROM anon, authenticated;
GRANT ALL ON public.gst_filed_returns_set_aside TO service_role;

DO $$
BEGIN
  CREATE TEMP TABLE wrong_rows ON COMMIT DROP AS
  WITH named AS (
    SELECT f.id, f.client_id, f.period_month, f.return_type, x.g
      FROM public.gst_filed_returns f
      JOIN public.clients c ON c.id = f.client_id
      CROSS JOIN LATERAL (SELECT coalesce(public.gst_filed_json_gstin(f.summary), public.gst_filed_json_gstin(f.full_json)) AS g) x
     WHERE x.g IS NOT NULL AND upper(btrim(c.gstin)) ~ '^[0-9]{2}[0-9A-Z]{13}$' AND x.g <> upper(btrim(c.gstin))
  ), pairs AS (
    SELECT DISTINCT n.client_id, n.g, o.id AS owner FROM named n JOIN public.clients o ON upper(btrim(o.gstin)) = n.g
  ), sup AS (
    SELECT DISTINCT f.id, f.client_id, f.period_month, b.value ->> 'ctin' AS ctin
      FROM public.gst_filed_returns f
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(f.summary -> 'b2b') = 'array' THEN f.summary -> 'b2b' ELSE '[]'::jsonb END) b
     WHERE f.return_type = 'GSTR2A' AND (f.client_id IN (SELECT client_id FROM pairs) OR f.client_id IN (SELECT owner FROM pairs))
  )
  SELECT n.id, n.g, 'The figures carry this GSTIN' AS why FROM named n
  UNION ALL
  -- A GSTR-2A names no GSTIN: its month's GSTR-2B was the other client's (read in the same login) ...
  SELECT f.id, n.g, 'The GSTR-2B of the same month and login carried this GSTIN'
    FROM named n JOIN public.gst_filed_returns f
      ON f.client_id = n.client_id AND f.period_month = n.period_month AND f.return_type = 'GSTR2A' AND n.return_type = 'GSTR2B'
   WHERE f.summary IS NOT NULL
  UNION ALL
  -- ... or nearly all its suppliers are those of the other client's own month.
  SELECT a.id, p.g, 'Nearly all its suppliers are those of this GSTIN''s own GSTR-2A of the month'
    FROM pairs p
    JOIN sup a ON a.client_id = p.client_id
    LEFT JOIN sup b ON b.client_id = p.owner AND b.period_month = a.period_month AND b.ctin = a.ctin
   GROUP BY a.id, p.g
  HAVING count(*) >= 2 AND count(b.ctin) >= 0.9 * count(*);

  INSERT INTO public.gst_filed_returns_set_aside (return_id, client_id, period_month, return_type, belongs_to_gstin, reason, held)
  SELECT DISTINCT ON (f.id) f.id, f.client_id, f.period_month, f.return_type, w.g, w.why, to_jsonb(f)
    FROM wrong_rows w JOIN public.gst_filed_returns f ON f.id = w.id
   ORDER BY f.id, w.why
  ON CONFLICT (return_id) DO UPDATE SET belongs_to_gstin = excluded.belongs_to_gstin, reason = excluded.reason, held = excluded.held, set_aside_at = now();

  PERFORM set_config('gst.filed_returns_overwrite', 'on', true);
  -- The pull stamp is off meanwhile, or it would keep the time of the wrong pull.
  ALTER TABLE public.gst_filed_returns DISABLE TRIGGER gst_filed_returns_pull_stamp;
  UPDATE public.gst_filed_returns f
     SET pulled_at = NULL, summary = '{}', full_json = NULL, full_json_pulled_at = NULL, arn = NULL, filed_date = NULL,
         status = 'PULL FAILED: the figures held were another client''s (GSTIN ' || w.g || ') and were set aside. Pull this month again.',
         last_error = 'PULL FAILED: the figures held were another client''s (GSTIN ' || w.g || ') and were set aside. Pull this month again.',
         last_error_at = now(), updated_at = now()
    FROM (SELECT DISTINCT id, g FROM wrong_rows) w
   WHERE f.id = w.id;
  ALTER TABLE public.gst_filed_returns ENABLE TRIGGER gst_filed_returns_pull_stamp;
  PERFORM set_config('gst.filed_returns_overwrite', 'off', true);
  DROP TABLE wrong_rows;
END $$;
