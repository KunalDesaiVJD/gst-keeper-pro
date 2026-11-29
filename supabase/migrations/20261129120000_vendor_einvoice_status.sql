-- Vendor GSTIN Risk Report: e-invoice enablement per vendor GSTIN (29 Nov 2026).
--
-- 1. vendor_einvoice_lookups: every check of a supplier GSTIN on the IRP's
--    public "e-Invoice Status of Taxpayer" search (extension 0.19.4, mode
--    einvoice_status; the CAPTCHA is filled by the firm's own CAPTCHA
--    extension or a person, never solved by GST Keeper), and every firm
--    record of a vendor's e-invoice status or exemption uploaded on the
--    report's vendor lookup sheet (source manual_upload). Public data, the
--    same for every client, so no client_id (via_client_id only records whose
--    run made the check), as vendor_gstin_lookups.
-- 2. vendor_einvoice_latest: the latest usable row per GSTIN (an error never
--    hides an answer).
-- 3. vendor_lookup_runs.kind: which lookup a run is (gstin_search, the GST
--    portal's Search Taxpayer; einvoice_status, the IRP search).
--
-- RLS open to public (CLAUDE.md). Idempotent: safe to run again.

CREATE TABLE IF NOT EXISTS public.vendor_einvoice_lookups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gstin text NOT NULL CHECK (gstin ~ '^[0-9A-Z]{15}$'),
  looked_up_at timestamptz NOT NULL DEFAULT now(),
  looked_up_by uuid,
  via_client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  run_id uuid REFERENCES public.vendor_lookup_runs(id) ON DELETE SET NULL,
  -- ok = the IRP answered for the GSTIN; not_found = the IRP said no such
  -- GSTIN; error = the check failed (says nothing about the vendor).
  status text NOT NULL CHECK (status IN ('ok', 'not_found', 'error')),
  error text,
  source text NOT NULL DEFAULT 'irp_einvoice_status'
    CHECK (source IN ('irp_einvoice_status', 'manual_upload')),
  extension_version text,
  enabled boolean,            -- the IRP's enablement status; NULL when not shown
  enabled_on date,            -- "enabled from", where shown
  status_text text,           -- the IRP's own words for the status
  legal_name text,
  -- An exempt class the firm records (sheet upload): never guessed by the extension.
  exemption_category text CHECK (exemption_category IS NULL OR exemption_category IN
    ('sez_unit', 'banking', 'gta', 'passenger_transport', 'cinema', 'government', 'other')),
  exemption_note text,
  payload jsonb               -- what was read, as it came
);

CREATE INDEX IF NOT EXISTS vendor_einvoice_lookups_gstin_at_idx
  ON public.vendor_einvoice_lookups (gstin, looked_up_at DESC);

ALTER TABLE public.vendor_einvoice_lookups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendor_einvoice_lookups_all ON public.vendor_einvoice_lookups;
CREATE POLICY vendor_einvoice_lookups_all ON public.vendor_einvoice_lookups
  FOR ALL TO public USING (true) WITH CHECK (true);

CREATE OR REPLACE VIEW public.vendor_einvoice_latest
WITH (security_invoker = true) AS
SELECT DISTINCT ON (gstin) *
  FROM public.vendor_einvoice_lookups
 WHERE status IN ('ok', 'not_found')
 ORDER BY gstin, looked_up_at DESC;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vendor_einvoice_lookups TO anon, authenticated;
GRANT SELECT ON public.vendor_einvoice_latest TO anon, authenticated;

ALTER TABLE public.vendor_lookup_runs ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'gstin_search';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vendor_lookup_runs_kind_check') THEN
    ALTER TABLE public.vendor_lookup_runs ADD CONSTRAINT vendor_lookup_runs_kind_check
      CHECK (kind IN ('gstin_search', 'einvoice_status'));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
