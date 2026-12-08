-- GSTR-9 Table 12 is typed (7 Dec 2026, docs/GSTR9_9C_WORKINGS.md §6 position 9): it is the ITC of
-- the FY reversed in the next FY's GSTR-3B Table 4B, read from those returns, so staff type it like
-- Table 13 and it is no longer a source figure only the Firm Admin may change
-- (src/lib/gstr9/sourceLock.ts). The live list of 20261123150000 less 't12'. Idempotent.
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
