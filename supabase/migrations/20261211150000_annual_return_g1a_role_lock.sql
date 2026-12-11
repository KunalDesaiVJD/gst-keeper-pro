-- GSTR-9: the GSTR-1A effect (gstr9.g1a) may be saved by the Firm Admin or a GST Manager
-- (Kunal, 11 Dec 2026), not the Firm Admin alone as 20261210120000 made it. It leaves the
-- Firm-Admin-only list and gets its own check (src/lib/gstr9/sourceLock.ts ROLE_LOCKED_FIELDS).
-- Like the source lock, it reads the role the app declares on save (annual_return.role); a save
-- that declares none is not checked. Idempotent.

BEGIN;

-- 1. The Firm-Admin-only list without 'g1a' (as 20261207140000).
CREATE OR REPLACE FUNCTION public.annual_return_locked_fields(p_doc_key text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_doc_key
    WHEN 'portal' THEN ARRAY['manual', 'f']
    WHEN 'gstr9' THEN ARRAY['t6A1', 't6G', 't7.s17_5', 't9Payable', 'r42.final7C', 'r42.final7D']
    WHEN 'annexures' THEN ARRAY['a3ExcessItc']
    WHEN 'gstr9c' THEN ARRAY['t5A', 't5OCg', 't5Q', 't7', 't7F', 't9', 't9Q', 't12A', 't12B', 't12C']
    WHEN 'notice' THEN ARRAY['deemedSupplies', 'unreturnedGoods', 'pendingDemands', 'prevYear8C', 'ineligible4D', 'itcUsed4A5', 'reversed4B2']
    ELSE ARRAY[]::text[]
  END;
$$;

-- 2. Fields a named set of roles may change.
CREATE OR REPLACE FUNCTION public.annual_return_docs_role_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text := NULLIF(current_setting('annual_return.role', true), '');
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN OLD.data END;
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN NEW.data END;
  v_key text := CASE WHEN TG_OP = 'DELETE' THEN OLD.doc_key ELSE NEW.doc_key END;
BEGIN
  IF v_role IS NOT NULL AND v_key = 'gstr9'
     AND v_role NOT IN ('firm_admin', 'gst_manager')
     AND public.annual_return_strip(v_old -> 'g1a') IS DISTINCT FROM public.annual_return_strip(v_new -> 'g1a') THEN
    RAISE EXCEPTION 'ANNUAL_RETURN_SOURCE_LOCKED: gstr9 (g1a) can be changed only by a Firm Admin or a GST Manager.'
      USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS annual_return_docs_role_lock ON public.annual_return_docs;
CREATE TRIGGER annual_return_docs_role_lock
  BEFORE INSERT OR UPDATE OR DELETE ON public.annual_return_docs
  FOR EACH ROW EXECUTE FUNCTION public.annual_return_docs_role_lock();

COMMIT;
