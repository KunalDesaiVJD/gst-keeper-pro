-- Annual Return: the table the GST Assistant prepared for a difference (30 Dec 2026, Kunal).
--
-- The ITC table of a working is drawn for the client's own facts, with the logic and law of each row and a verdict on
-- each remark. The amounts are never here: the app adds them from the workings. The answer is kept under a fingerprint
-- of the figures, evidence and remarks it was prepared from, so the app shows it only while they are the same.
-- docs/GSTR9_9C_WORKINGS.md §51, src/lib/gstr9/itcCase.ts, Edge Function gst-assistant (mode itc_case).
--
-- Kept outside annual_return_docs: it is advice on the working, not a figure of the return, so a verified or locked
-- working can still be read. Staff read it; only the Edge Function (service role) writes it.
--
-- Safe to run twice. Names no address, firm or row id.

BEGIN;

CREATE TABLE IF NOT EXISTS public.annual_return_ai_tables (
  client_id        uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  financial_year   text NOT NULL CHECK (financial_year ~ '^\d{4}-\d{2}$'),
  table_key        text NOT NULL DEFAULT 'itc',
  digest           text NOT NULL,
  answer           jsonb NOT NULL,
  model            text,
  prepared_by      uuid,
  prepared_by_name text,
  prepared_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, financial_year, table_key)
);
COMMENT ON TABLE public.annual_return_ai_tables IS
  'GSTR-9 / 9C: layout, logic and remark verdicts the GST Assistant prepared for a difference table, by fingerprint; no amounts. Written only by the Edge Function gst-assistant.';

ALTER TABLE public.annual_return_ai_tables ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.annual_return_ai_tables FROM anon, authenticated;
GRANT SELECT ON public.annual_return_ai_tables TO anon, authenticated;
GRANT ALL ON public.annual_return_ai_tables TO service_role;
DROP POLICY IF EXISTS gst_session_staff_read ON public.annual_return_ai_tables;
CREATE POLICY gst_session_staff_read ON public.annual_return_ai_tables FOR SELECT TO anon, authenticated
  USING ((SELECT public.gst_is_staff()));
DROP POLICY IF EXISTS staff_client_scope_guard ON public.annual_return_ai_tables;
CREATE POLICY staff_client_scope_guard ON public.annual_return_ai_tables AS RESTRICTIVE FOR ALL TO public
  USING ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))))
  WITH CHECK ((client_id IS NULL) OR ((((SELECT public.gst_actor_client_scope()) IS NULL) OR (client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[])))
         AND (NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[])))));

SELECT public.live_attach('annual_return_ai_tables', 'annual');

COMMIT;
NOTIFY pgrst, 'reload schema';
