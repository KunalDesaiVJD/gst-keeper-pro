-- GSTR-9: the GSTR-1A effect on Tables 4 and 5 (gstr9.g1a, 10 Dec 2026; §6 position 48 of
-- docs/GSTR9_9C_WORKINGS.md) changes the portal's system-computed figures, so like them it is the
-- Firm Admin's alone (src/lib/gstr9/sourceLock.ts). The live list of 20261207140000 plus 'g1a'.
-- Idempotent.
CREATE OR REPLACE FUNCTION public.annual_return_locked_fields(p_doc_key text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_doc_key
    WHEN 'portal' THEN ARRAY['manual', 'f']
    WHEN 'gstr9' THEN ARRAY['t6A1', 't6G', 't7.s17_5', 't9Payable', 'r42.final7C', 'r42.final7D', 'g1a']
    WHEN 'annexures' THEN ARRAY['a3ExcessItc']
    WHEN 'gstr9c' THEN ARRAY['t5A', 't5OCg', 't5Q', 't7', 't7F', 't9', 't9Q', 't12A', 't12B', 't12C']
    WHEN 'notice' THEN ARRAY['deemedSupplies', 'unreturnedGoods', 'pendingDemands', 'prevYear8C', 'ineligible4D', 'itcUsed4A5', 'reversed4B2']
    ELSE ARRAY[]::text[]
  END;
$$;
