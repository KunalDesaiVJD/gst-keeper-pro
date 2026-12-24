-- GSTR-9C Tables 11 and 16 are filled by the working from Payables (Kunal, 24 Dec 2026).
-- Typing over a filled row (gstr9c.t11Over, gstr9c.t16Over) joins the figures that need the
-- duty Type over source figures, as every other filled GSTR-9C cell
-- (src/lib/gstr9/sourceLock.ts LOCKED_FIELDS). Otherwise the list is as 20261211150000 left it.
-- Changes no stored figure. Safe to run twice.

SET lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.annual_return_locked_fields(p_doc_key text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_doc_key
    WHEN 'portal' THEN ARRAY['manual', 'f']
    WHEN 'gstr9' THEN ARRAY['t6A1', 't6G', 't7.s17_5', 't9Payable', 'r42.final7C', 'r42.final7D']
    WHEN 'annexures' THEN ARRAY['a3ExcessItc']
    WHEN 'gstr9c' THEN ARRAY['t5A', 't5OCg', 't5Q', 't7', 't7F', 't9', 't9Q', 't11Over', 't12A', 't12B', 't12C', 't16Over']
    WHEN 'notice' THEN ARRAY['deemedSupplies', 'unreturnedGoods', 'pendingDemands', 'prevYear8C', 'ineligible4D', 'itcUsed4A5', 'reversed4B2']
    ELSE ARRAY[]::text[]
  END;
$$;

-- Check (read only): SELECT public.annual_return_locked_fields('gstr9c');
