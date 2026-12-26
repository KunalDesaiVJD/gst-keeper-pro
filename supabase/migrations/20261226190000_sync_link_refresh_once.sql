-- GST Keeper: a Notices pull works out a client's linked cases once, and only
-- when something changed (26 Dec 2026, the whole app slow while a pull ran).
--
-- Why. sync_ingest writes every row the portal shows, changed or not, and the
-- row triggers trg_gst_case_folder_items_link / trg_gst_portal_applications_link
-- called notice_case_links_refresh(client) for every order and application
-- written, although the portal had the same paper as before. One refresh reads
-- every paper of the client several times (7.3 s for a 53-paper client on live,
-- under load), so a pull of all clients took the database's whole CPU: every
-- screen waited, calls failed on the 3 s timeout, and the database restarted.
-- Nearly every paper of that pull was unchanged.
--
-- What.
--   The two row triggers become statement triggers: one refresh per client and
--   statement, and only for a paper that is new or whose case, number, section,
--   content or removal changed. What is no paper (a new notice, an AI reading,
--   an edit by staff) is still taken in once per pull and client, by the closing
--   sweep of the notices step (notices_sweep, notices_sweep_linked).
-- The linking itself (which cases are linked, and why) is unchanged.
-- Safe to run twice.

-- Papers of a case folder.
CREATE OR REPLACE FUNCTION public.gst_case_folder_items_link_stmt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR v_c IN SELECT DISTINCT n.client_id FROM link_new n
                WHERE upper(coalesce(n.folder_section, '')) IN ('APLCN', 'ORDRS', 'ORDER', 'ORDERS')
                   OR n.raw_json ->> 'apl' = 'APPEAL' OR n.raw_json ? 'aplnum' OR n.raw_json ? 'orginalOrderNo' LOOP
      PERFORM public.notice_case_links_refresh(v_c);
    END LOOP;
  ELSE
    FOR v_c IN SELECT DISTINCT n.client_id FROM link_new n JOIN link_old o ON o.id = n.id
                WHERE (n.client_id, n.case_id, n.reference_number, n.folder_section, n.deleted_at, n.raw_json)
                      IS DISTINCT FROM (o.client_id, o.case_id, o.reference_number, o.folder_section, o.deleted_at, o.raw_json)
                  AND (upper(coalesce(n.folder_section, '')) IN ('APLCN', 'ORDRS', 'ORDER', 'ORDERS')
                       OR n.raw_json ->> 'apl' = 'APPEAL' OR n.raw_json ? 'aplnum' OR n.raw_json ? 'orginalOrderNo') LOOP
      PERFORM public.notice_case_links_refresh(v_c);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_case_folder_items_link_stmt() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_gst_case_folder_items_link ON public.gst_case_folder_items;
DROP TRIGGER IF EXISTS trg_gst_case_folder_items_link_ins ON public.gst_case_folder_items;
DROP TRIGGER IF EXISTS trg_gst_case_folder_items_link_upd ON public.gst_case_folder_items;
CREATE TRIGGER trg_gst_case_folder_items_link_ins AFTER INSERT ON public.gst_case_folder_items
  REFERENCING NEW TABLE AS link_new FOR EACH STATEMENT EXECUTE FUNCTION public.gst_case_folder_items_link_stmt();
CREATE TRIGGER trg_gst_case_folder_items_link_upd AFTER UPDATE ON public.gst_case_folder_items
  REFERENCING OLD TABLE AS link_old NEW TABLE AS link_new FOR EACH STATEMENT EXECUTE FUNCTION public.gst_case_folder_items_link_stmt();

-- Applications filed on the portal (appeals, waivers, rectifications).
CREATE OR REPLACE FUNCTION public.gst_portal_applications_link_stmt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR v_c IN SELECT DISTINCT n.client_id FROM link_new n LOOP
      PERFORM public.notice_case_links_refresh(v_c);
    END LOOP;
  ELSE
    FOR v_c IN SELECT DISTINCT n.client_id FROM link_new n JOIN link_old o ON o.id = n.id
                WHERE (n.client_id, n.case_type_cd, n.arn, n.form_number, n.status, n.filed_date, n.deleted_at, n.raw_json)
                      IS DISTINCT FROM (o.client_id, o.case_type_cd, o.arn, o.form_number, o.status, o.filed_date, o.deleted_at, o.raw_json) LOOP
      PERFORM public.notice_case_links_refresh(v_c);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_portal_applications_link_stmt() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_gst_portal_applications_link ON public.gst_portal_applications;
DROP TRIGGER IF EXISTS trg_gst_portal_applications_link_ins ON public.gst_portal_applications;
DROP TRIGGER IF EXISTS trg_gst_portal_applications_link_upd ON public.gst_portal_applications;
CREATE TRIGGER trg_gst_portal_applications_link_ins AFTER INSERT ON public.gst_portal_applications
  REFERENCING NEW TABLE AS link_new FOR EACH STATEMENT EXECUTE FUNCTION public.gst_portal_applications_link_stmt();
CREATE TRIGGER trg_gst_portal_applications_link_upd AFTER UPDATE ON public.gst_portal_applications
  REFERENCING OLD TABLE AS link_old NEW TABLE AS link_new FOR EACH STATEMENT EXECUTE FUNCTION public.gst_portal_applications_link_stmt();

-- No longer used by any trigger.
DROP FUNCTION IF EXISTS public.gst_case_folder_items_link();
DROP FUNCTION IF EXISTS public.gst_portal_applications_link();
