-- GST law library (Notices · Reply Factory → Law library; docs/GST_LAW_LIBRARY.md).
--
-- The AI reply and appeal drafts (notice-ai, notice-appeal-ai) had no legal
-- corpus: their prompts say "never invent a circular", so drafts cited nothing.
-- This table is the corpus: sections, rules, circulars, notifications,
-- instructions and judgments, each with its holding in the firm's words, the
-- operative words quoted only where read from the source, the issue codes
-- (reply_issue_types.code) and sections it answers, the years it governs, and
-- a partner's sign-off. Drafts read it through gst_law_lookup and
-- supabase/functions/_shared/lawLibrary.ts, which also flags any citation in
-- a draft that the library does not hold (the citation gate).
--
-- Safe to run twice: CREATE ... IF NOT EXISTS, CREATE OR REPLACE, and the seed
-- inserts ON CONFLICT (citation) DO NOTHING, so a re-run never overwrites an
-- entry the firm has edited or signed off. Every seeded entry starts
-- verified = false: a partner signs each one off (gst_law_signoff).
-- No firm, address or row id is named (docs/WHITE_LABEL.md).

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gst_law_authorities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('section', 'rule', 'circular', 'notification', 'judgment', 'instruction')),
  citation text NOT NULL,
  title text NOT NULL,
  date date,
  court text,
  bench text,
  holding text NOT NULL,
  paragraph_text text,
  source_url text,
  issue_codes text[] NOT NULL DEFAULT '{}',
  sections text[] NOT NULL DEFAULT '{}',
  fy_from text CHECK (fy_from IS NULL OR fy_from ~ '^[0-9]{4}-[0-9]{2}$'),
  fy_to text CHECK (fy_to IS NULL OR fy_to ~ '^[0-9]{4}-[0-9]{2}$'),
  status text NOT NULL DEFAULT 'in_force' CHECK (status IN ('in_force', 'superseded', 'stayed', 'overruled')),
  verified boolean NOT NULL DEFAULT false,
  verified_by uuid,
  verified_by_name text,
  verified_at timestamptz,
  verify_note text,
  signoff_note text,
  created_by uuid,
  updated_by uuid,
  updated_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gst_law_authorities_citation_key UNIQUE (citation),
  CONSTRAINT gst_law_authorities_citation_filled CHECK (btrim(citation) <> ''),
  CONSTRAINT gst_law_authorities_fy_order CHECK (fy_from IS NULL OR fy_to IS NULL OR fy_from <= fy_to),
  CONSTRAINT gst_law_authorities_verified_stamp CHECK (NOT verified OR (verified_by IS NOT NULL AND verified_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS gst_law_authorities_issue_codes_gin ON public.gst_law_authorities USING gin (issue_codes);
CREATE INDEX IF NOT EXISTS gst_law_authorities_sections_gin ON public.gst_law_authorities USING gin (sections);
CREATE INDEX IF NOT EXISTS gst_law_authorities_text_gin ON public.gst_law_authorities USING gin (
  to_tsvector('english', coalesce(citation, '') || ' ' || coalesce(title, '') || ' ' || coalesce(holding, '')));
CREATE INDEX IF NOT EXISTS gst_law_authorities_kind_idx ON public.gst_law_authorities (kind, status);

-- ---------------------------------------------------------------------------
-- 2. The sign-off is the partner's alone; changed words lose it
-- ---------------------------------------------------------------------------
-- verified / verified_by / verified_at change only through gst_law_signoff
-- (which sets gst.law_signoff for its own statement). Any change to what an
-- entry says (citation, holding, quoted paragraph, years, status ...) takes a
-- standing sign-off off, so a draft never relies on words no partner read.
CREATE OR REPLACE FUNCTION public.gst_law_authorities_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_signoff boolean := COALESCE(current_setting('gst.law_signoff', true), '') = 'on';
BEGIN
  NEW.updated_at := now();
  IF NEW.updated_by IS NULL THEN NEW.updated_by := public.gst_request_actor(); END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_by IS NULL THEN NEW.created_by := NEW.updated_by; END IF;
    IF NOT v_signoff THEN
      NEW.verified := false; NEW.verified_by := NULL; NEW.verified_by_name := NULL; NEW.verified_at := NULL; NEW.signoff_note := NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF NOT v_signoff AND (NEW.verified IS DISTINCT FROM OLD.verified OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
       OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.verified_by_name IS DISTINCT FROM OLD.verified_by_name
       OR NEW.signoff_note IS DISTINCT FROM OLD.signoff_note) THEN
    RAISE EXCEPTION 'A law library entry is signed off only through Sign off (gst_law_signoff).' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.verified AND NOT v_signoff AND (
       NEW.kind, NEW.citation, NEW.title, NEW.date, NEW.court, NEW.bench, NEW.holding, NEW.paragraph_text,
       NEW.source_url, NEW.issue_codes, NEW.sections, NEW.fy_from, NEW.fy_to, NEW.status)
     IS DISTINCT FROM (
       OLD.kind, OLD.citation, OLD.title, OLD.date, OLD.court, OLD.bench, OLD.holding, OLD.paragraph_text,
       OLD.source_url, OLD.issue_codes, OLD.sections, OLD.fy_from, OLD.fy_to, OLD.status) THEN
    NEW.verified := false; NEW.verified_by := NULL; NEW.verified_by_name := NULL; NEW.verified_at := NULL; NEW.signoff_note := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS a_gst_law_authorities_guard ON public.gst_law_authorities;
CREATE TRIGGER a_gst_law_authorities_guard BEFORE INSERT OR UPDATE ON public.gst_law_authorities
  FOR EACH ROW EXECUTE FUNCTION public.gst_law_authorities_guard();

-- ---------------------------------------------------------------------------
-- 3. Access: open to public (the app has no Supabase auth session; CLAUDE.md)
-- ---------------------------------------------------------------------------
ALTER TABLE public.gst_law_authorities ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS gst_law_authorities_all ON public.gst_law_authorities;
CREATE POLICY gst_law_authorities_all ON public.gst_law_authorities FOR ALL TO public USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.gst_law_authorities TO anon, authenticated;
GRANT ALL ON public.gst_law_authorities TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Sign-off (Firm Admin, GST Manager, or an employee holding the duty
--    sign_off_law_library from Roles & Responsibilities)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_law_signer(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.staff_level_of(p_user_id), '') IN ('firm_admin', 'gst_manager')
      OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = p_user_id AND ur.role::text IN ('firm_admin', 'gst_manager'))
      OR EXISTS (SELECT 1 FROM public.user_permissions up WHERE up.user_id = p_user_id AND up.permission_key = 'sign_off_law_library');
$$;
REVOKE ALL ON FUNCTION public.gst_law_signer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_law_signer(uuid) TO anon, authenticated, service_role;

-- Signs an entry off (p_withdraw = false) or takes a sign-off back (true).
-- The person is the one the session token names, never a parameter.
CREATE OR REPLACE FUNCTION public.gst_law_signoff(
  p_token text, p_id uuid, p_note text DEFAULT NULL, p_withdraw boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.auth_session_of(p_token);
  a public.gst_law_authorities;
  v_name text;
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF s.id IS NULL OR s.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.user_kind <> 'staff' OR NOT public.gst_law_signer(s.user_id) THEN
    RAISE EXCEPTION 'Only the Firm Admin, a GST Manager or a person given "Sign off the law library" signs off an authority.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO a FROM public.gst_law_authorities WHERE id = p_id FOR UPDATE;
  IF a.id IS NULL THEN
    RAISE EXCEPTION 'That entry is no longer in the law library.' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT p_withdraw AND (a.source_url IS NULL OR btrim(a.source_url) = '') THEN
    RAISE EXCEPTION 'Add the source (link to the official text) before signing this entry off.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_withdraw AND v_note IS NULL THEN
    RAISE EXCEPTION 'Say why the sign-off is taken back.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(NULLIF(btrim(first_name), ''), split_part(email, '@', 1)) INTO v_name FROM public.profiles WHERE user_id = s.user_id;

  PERFORM set_config('gst.law_signoff', 'on', true);
  UPDATE public.gst_law_authorities
     SET verified = NOT p_withdraw,
         verified_by = CASE WHEN p_withdraw THEN NULL ELSE s.user_id END,
         verified_by_name = CASE WHEN p_withdraw THEN NULL ELSE v_name END,
         verified_at = CASE WHEN p_withdraw THEN NULL ELSE now() END,
         signoff_note = v_note,
         updated_by = s.user_id,
         updated_by_name = v_name
   WHERE id = a.id;
  PERFORM set_config('gst.law_signoff', 'off', true);

  RETURN jsonb_build_object('id', a.id, 'verified', NOT p_withdraw, 'by', v_name);
END;
$$;
REVOKE ALL ON FUNCTION public.gst_law_signoff(text, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_law_signoff(text, uuid, text, boolean) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Retrieval for the drafts: ranked authorities for a notice's issues
-- ---------------------------------------------------------------------------
-- A section matches its own sub-sections both ways ('16' ~ '16(2)(c)').
CREATE OR REPLACE FUNCTION public.gst_law_section_match(p_have text[], p_want text[])
RETURNS int
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT count(DISTINCT w)::int
    FROM unnest(COALESCE(p_want, '{}')) w, unnest(COALESCE(p_have, '{}')) h
   WHERE lower(replace(h, ' ', '')) = lower(replace(w, ' ', ''))
      OR lower(replace(h, ' ', '')) LIKE lower(replace(w, ' ', '')) || '(%'
      OR lower(replace(w, ' ', '')) LIKE lower(replace(h, ' ', '')) || '(%';
$$;

-- p_fy: '2019-20' (or NULL); an entry whose years are given and exclude it is
-- left out. With issue codes or sections, an entry must match one of them and
-- p_text only ranks; with neither, p_text (any of its words) selects. Ranked: issue match, section match, the year inside its window,
-- the Supreme Court then the Gujarat High Court then other courts, in force
-- before superseded / stayed / overruled, signed off first, newest first.
CREATE OR REPLACE FUNCTION public.gst_law_lookup(
  p_issue_codes text[] DEFAULT NULL, p_sections text[] DEFAULT NULL, p_fy text DEFAULT NULL,
  p_limit int DEFAULT 12, p_text text DEFAULT NULL)
RETURNS TABLE (
  id uuid, kind text, citation text, title text, date date, court text, bench text, holding text,
  paragraph_text text, source_url text, issue_codes text[], sections text[], fy_from text, fy_to text,
  status text, verified boolean, verified_by_name text, verified_at timestamptz, score int)
LANGUAGE sql
STABLE
SET search_path = public
SET client_min_messages = warning
AS $$
  WITH q AS (
    SELECT COALESCE(p_issue_codes, '{}') AS ic, COALESCE(p_sections, '{}') AS sc,
           NULLIF(btrim(COALESCE(p_fy, '')), '') AS fy,
           NULLIF(btrim(COALESCE(p_text, '')), '') AS tx
  ), t AS (
    -- The words of p_text, any of them (a draft passes a long summary).
    SELECT q.*, CASE WHEN q.tx IS NULL OR numnode(plainto_tsquery('english', left(q.tx, 4000))) = 0 THEN NULL
                     ELSE replace(plainto_tsquery('english', left(q.tx, 4000))::text, ' & ', ' | ')::tsquery END AS tsq
      FROM q
  ), r AS (
    SELECT a.*,
           (SELECT count(*)::int FROM unnest(a.issue_codes) c WHERE c = ANY (t.ic) AND c <> 'OTHER') AS issue_hits,
           public.gst_law_section_match(a.sections, t.sc) AS section_hits,
           CASE WHEN t.tsq IS NULL THEN 0::real
                ELSE ts_rank(to_tsvector('english', coalesce(a.citation, '') || ' ' || coalesce(a.title, '') || ' ' || coalesce(a.holding, '')), t.tsq) END AS text_rank,
           (t.tx IS NOT NULL AND ((a.citation || ' ' || a.title) ILIKE '%' || left(t.tx, 200) || '%'
              OR (t.tsq IS NOT NULL AND to_tsvector('english', coalesce(a.citation, '') || ' ' || coalesce(a.title, '') || ' ' || coalesce(a.holding, '')) @@ t.tsq))) AS text_hit,
           t.fy, t.ic, t.sc, t.tx
      FROM public.gst_law_authorities a, t
  )
  SELECT r.id, r.kind, r.citation, r.title, r.date, r.court, r.bench, r.holding, r.paragraph_text, r.source_url,
         r.issue_codes, r.sections, r.fy_from, r.fy_to, r.status, r.verified, r.verified_by_name, r.verified_at,
         (r.issue_hits * 40 + least(r.section_hits, 3) * 25 + least(30, round(r.text_rank * 300))::int
          + CASE WHEN r.fy IS NOT NULL AND (r.fy_from IS NOT NULL OR r.fy_to IS NOT NULL) THEN 10 ELSE 0 END
          + CASE WHEN r.court ILIKE '%Supreme Court%' THEN 12 WHEN r.court ILIKE '%Gujarat High Court%' THEN 9
                 WHEN r.court ILIKE '%High Court%' THEN 5 ELSE 0 END
          + CASE r.status WHEN 'in_force' THEN 15 WHEN 'stayed' THEN 3 ELSE 0 END
          + CASE WHEN r.verified THEN 8 ELSE 0 END)::int AS score
    FROM r
   WHERE (CASE WHEN cardinality(r.ic) = 0 AND cardinality(r.sc) = 0
               THEN r.tx IS NULL OR r.text_hit
               ELSE r.issue_hits > 0 OR r.section_hits > 0 END)
     AND (r.fy IS NULL OR ((r.fy_from IS NULL OR r.fy_from <= r.fy) AND (r.fy_to IS NULL OR r.fy_to >= r.fy)))
   ORDER BY score DESC, r.date DESC NULLS LAST, r.citation
   LIMIT greatest(1, least(COALESCE(p_limit, 12), 100));
$$;
GRANT EXECUTE ON FUNCTION public.gst_law_section_match(text[], text[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gst_law_lookup(text[], text[], text, int, text) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. The change log (docs/GST_CHANGE_LOG.md): every edit and sign-off
-- ---------------------------------------------------------------------------
SELECT public.gst_change_log_attach('gst_law_authorities',
  p_client => 'NULL', p_month => 'NULL', p_label => 'r.citation',
  p_skip => '{updated_at,updated_by_name}');

-- ---------------------------------------------------------------------------
-- 7. The seed: researched 13 Dec 2026, every entry unverified until a partner
--    signs it off. verify_note says what was checked and what is in doubt.
--    Holdings are in the firm's words; paragraph_text only where read from the
--    source (short extracts). scripts/verify-law-library.mjs checks this list.
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_law_authorities
  (kind, citation, title, date, court, bench, holding, paragraph_text, source_url, issue_codes, sections,
   fy_from, fy_to, status, verify_note)
SELECT x.kind, x.citation, x.title, x.date, x.court, x.bench, x.holding, x.paragraph_text, x.source_url,
       COALESCE(x.issue_codes, '{}'), COALESCE(x.sections, '{}'), x.fy_from, x.fy_to, COALESCE(x.status, 'in_force'), x.verify_note
  FROM jsonb_to_recordset($seed$
[
 {
  "kind": "section",
  "citation": "Section 16(2)(c), CGST Act 2017",
  "title": "ITC conditional on the supplier actually paying the tax",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Credit is available only if the tax charged on the supply has actually been paid to the Government by the supplier, in cash or through credit. It is the provision the department relies on when a supplier has not filed or paid; courts have upheld it but several require the officer to examine the supplier first and to let a bona fide recipient prove the transaction.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "ITC_NONFILER",
   "ITC_CANCELLED_SUPPLIER",
   "ITC_2A_V_3B"
  ],
  "sections": [
   "16(2)(c)",
   "16(2)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 16(2)(aa), CGST Act 2017",
  "title": "ITC only on invoices furnished by the supplier and communicated to the recipient",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "From 1 January 2022 credit on an invoice or debit note is available only if the supplier has furnished its details in its outward statement and they have been communicated to the recipient (in practice, shown in GSTR-2B). It does not apply to periods before 1 January 2022.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "ITC_2B_V_3B"
  ],
  "sections": [
   "16(2)(aa)",
   "16(2)"
  ],
  "fy_from": "2021-22",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. In force from 1 January 2022 (Notification No. 39/2021-Central Tax); for FY 2021-22 it applies only to January to March 2022."
 },
 {
  "kind": "section",
  "citation": "Section 16(4), CGST Act 2017",
  "title": "Time limit to avail ITC",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Credit on an invoice or debit note cannot be taken after the thirtieth day of November following the end of the financial year to which it relates, or the date of filing the annual return, whichever is earlier (as amended by the Finance Act 2022; earlier the limit ran to the due date of the September return). Credit is taken when the GSTR-3B claiming it is filed.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "ITC_16_4"
  ],
  "sections": [
   "16(4)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. The 30 November limit came with the Finance Act 2022; for earlier years confirm which limit applied (Kerala HC has held the 30 November limit applies from 1 July 2017: not verified here)."
 },
 {
  "kind": "section",
  "citation": "Section 16(5), CGST Act 2017",
  "title": "Relaxed time limit for FY 2017-18 to 2020-21",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Inserted by the Finance (No. 2) Act 2024 with effect from 1 July 2017: credit for financial years 2017-18 to 2020-21 may be taken in any return filed up to 30 November 2021, notwithstanding section 16(4). A demand or order denying such credit on time limit grounds is to be rectified (see Circular No. 237/31/2024-GST).",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "ITC_16_4"
  ],
  "sections": [
   "16(5)",
   "16(4)"
  ],
  "fy_from": "2017-18",
  "fy_to": "2020-21",
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 16(6), CGST Act 2017",
  "title": "ITC after revocation of cancellation of registration",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Inserted by the Finance (No. 2) Act 2024 with effect from 1 July 2017: where a cancelled registration is restored on revocation, credit on invoices of the period between the cancellation (or its effective date) and the revocation may be taken in a return filed up to 30 November following the year, or within 30 days of the revocation order, subject to the conditions the provision sets.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "ITC_16_4",
   "REGISTRATION_QUERY"
  ],
  "sections": [
   "16(6)",
   "16(4)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 17(5)(d), CGST Act 2017",
  "title": "Blocked credit: construction of immovable property on own account",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Credit is blocked on goods or services received for the construction of an immovable property (other than plant or machinery) on the taxpayer's own account, even if used in the course of business. Whether a building is \"plant\" is a question of fact decided by the functionality test laid down by the Supreme Court in Safari Retreats.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "ITC_17_5"
  ],
  "sections": [
   "17(5)(d)",
   "17(5)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 73, CGST Act 2017",
  "title": "Demand in cases not involving fraud or suppression",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Tax short paid or credit wrongly availed for reasons other than fraud, wilful misstatement or suppression is demanded under section 73: the notice must issue at least three months before the time limit for the order, which is three years from the due date of the annual return for the year. Penalty is limited to 10% of the tax or Rs 10,000, whichever is higher, and no penalty applies if tax and interest are paid before the notice or within 30 days of it.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "73",
   "73(10)",
   "73(2)"
  ],
  "fy_from": null,
  "fy_to": "2023-24",
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. Applies to FY 2017-18 to 2023-24; from FY 2024-25 demands are under section 74A."
 },
 {
  "kind": "section",
  "citation": "Section 74, CGST Act 2017",
  "title": "Demand in cases of fraud, wilful misstatement or suppression",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "The extended period (five years from the due date of the annual return) and the higher penalty apply only where the tax was short paid or credit wrongly availed by reason of fraud, wilful misstatement or suppression of facts to evade tax. The notice must state the facts that constitute the fraud or suppression; a bare reference to the section is not enough.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "74",
   "74(10)"
  ],
  "fy_from": null,
  "fy_to": "2023-24",
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. From FY 2024-25 demands are under section 74A. The requirement that the notice give particulars of fraud or suppression is drawn from case law (e.g. Uniworth Textiles under central excise); verify GST decisions before citing."
 },
 {
  "kind": "section",
  "citation": "Section 74A, CGST Act 2017",
  "title": "Single demand provision from FY 2024-25",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Inserted by the Finance (No. 2) Act 2024 for demands relating to FY 2024-25 onwards: one time limit for the notice (42 months from the due date of the annual return) and the order (12 months from the notice, extendable by six months), with the penalty depending on whether fraud or suppression is shown.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "74A"
  ],
  "fy_from": "2024-25",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. Confirm the commencement notification and the exact time limits before relying on them."
 },
 {
  "kind": "section",
  "citation": "Section 75(4), CGST Act 2017",
  "title": "Opportunity of personal hearing",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "An opportunity of hearing must be granted where a request is received in writing from the person chargeable with tax or penalty, or where any adverse decision is contemplated against such person. High Courts have read the second limb as making a hearing mandatory before an adverse order even when none was asked for.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "75(4)",
   "75"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 75(12), CGST Act 2017",
  "title": "Self-assessed tax shown in GSTR-1 but not paid",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Where self-assessed tax or an amount collected as tax remains unpaid, it is recoverable under section 79 without a notice under section 73 or 74. By the Explanation inserted from 1 January 2022, self-assessed tax includes tax on outward supplies shown in GSTR-1 but not included in GSTR-3B.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "LIAB_GSTR1_V_3B"
  ],
  "sections": [
   "75(12)",
   "79"
  ],
  "fy_from": "2021-22",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 50, CGST Act 2017",
  "title": "Interest on delayed payment of tax and on credit wrongly availed",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Interest under section 50(1) is payable on tax paid late; by its proviso it is levied only on the portion paid through the electronic cash ledger where the return is filed late but before proceedings under section 73 or 74 begin. Under section 50(3) interest on credit arises only where it is wrongly availed and utilised. Both amendments operate from 1 July 2017.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "INTEREST_50"
  ],
  "sections": [
   "50",
   "50(1)",
   "50(3)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. Proviso to s.50(1) notified by Notification No. 16/2021-Central Tax; s.50(3) substituted by the Finance Act 2022 (Notification No. 9/2022-Central Tax). Rule 88B gives the computation."
 },
 {
  "kind": "section",
  "citation": "Section 47, CGST Act 2017",
  "title": "Late fee for returns furnished late",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "A late fee is levied for each day of delay in furnishing the returns named in the section, subject to the maximum the section sets; notifications issued under section 128 reduce or waive it for classes of taxpayers, returns and periods.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "LATE_FEE_47"
  ],
  "sections": [
   "47",
   "128"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 107, CGST Act 2017",
  "title": "Appeal to the Appellate Authority",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "An appeal lies within three months of the communication of the order, and the Appellate Authority may admit it within a further one month for sufficient cause, not beyond. The appeal must be accompanied by the admitted amount and a pre-deposit of 10% of the disputed tax (subject to the ceiling in section 107(6)); on that payment recovery of the balance is deemed stayed.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "107",
   "107(1)",
   "107(4)",
   "107(6)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. The ceiling on pre-deposit was reduced by the Finance (No. 2) Act 2024 and a pre-deposit rule for penalty-only orders was added later; confirm the ceiling for the order's date."
 },
 {
  "kind": "section",
  "citation": "Section 112, CGST Act 2017",
  "title": "Appeal to the Appellate Tribunal (GSTAT)",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "An order of the Appellate or Revisional Authority may be appealed to the Tribunal within the time the section allows, with a further pre-deposit on the remaining disputed tax subject to a ceiling. For orders passed before the Tribunal began work, the Government has notified the last date for filing.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "112"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. The filing period was amended by the Finance (No. 2) Act 2024; see the GSTAT dates notifications for backlog appeals."
 },
 {
  "kind": "section",
  "citation": "Section 161, CGST Act 2017",
  "title": "Rectification of errors apparent on the face of the record",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "An authority that passed an order may rectify an error apparent on the face of the record within three months of the order, on its own or when the error is pointed out by the taxpayer or an officer, but not beyond six months from the order (clerical or arithmetical errors excepted). A rectification adverse to the person needs a hearing.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "161"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 129, CGST Act 2017",
  "title": "Detention, seizure and release of goods in transit",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Goods and conveyances moved in contravention of the Act may be detained and released on payment of the penalty the section sets (200% of tax for the owner coming forward, or the alternative for others), after notice and hearing; the order must be passed within the time the section allows. Courts read it with Circular No. 64/38/2018-GST: technical lapses without intent to evade do not justify the penalty.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "OTHER"
  ],
  "sections": [
   "129",
   "130"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. Substituted from 1 January 2022 (Finance Act 2021); for earlier detentions the pre-amendment text applies."
 },
 {
  "kind": "section",
  "citation": "Section 122, CGST Act 2017",
  "title": "Penalty for specified offences",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Lists the offences that attract a penalty of the higher of Rs 10,000 and the tax evaded, credit wrongly availed or amount involved (issuing invoices without supply, taking credit without receipt, and others). The penalty is for the listed contraventions; it cannot be stacked on a section 73 or 74 penalty for the same act.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "122"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 125, CGST Act 2017",
  "title": "General penalty",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "A contravention for which no penalty is separately provided attracts a penalty of up to Rs 25,000. It is the provision CBIC applies to minor e-way bill discrepancies (Circular No. 64/38/2018-GST) and to late GSTR-3B where section 73(11) does not apply (Circular No. 76/50/2018-GST).",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "125"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 83, CGST Act 2017",
  "title": "Provisional attachment to protect revenue",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "During proceedings under the sections it names, the Commissioner may provisionally attach property, including bank accounts, where of the opinion that it is necessary to protect the interest of the revenue; the attachment lapses after one year. The power is drastic and must be exercised on tangible material, as held in Radha Krishan Industries.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "83"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. The list of proceedings that permit attachment was amended by the Finance Act 2021."
 },
 {
  "kind": "section",
  "citation": "Section 54(3), CGST Act 2017",
  "title": "Refund of unutilised input tax credit",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Unutilised credit may be refunded only in two cases: zero-rated supplies made without payment of tax, and where credit accumulates because the tax rate on inputs is higher than on output supplies (inverted duty structure), subject to exclusions notified. Rule 89(5) computes the inverted duty refund on inputs (goods) only, which the Supreme Court upheld in VKC Footsteps.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "REFUND_DEFICIENCY"
  ],
  "sections": [
   "54(3)",
   "54"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 15, CGST Act 2017",
  "title": "Value of taxable supply",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "The value is the transaction value where the parties are unrelated and price is the sole consideration; it includes the items listed in section 15(2). A post-supply discount is excluded under section 15(3)(b) only if agreed before the supply, linked to specific invoices and the recipient reverses the proportionate credit (section 15(3)(b)(ii), see Circular No. 212/6/2024-GST).",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "OTHER"
  ],
  "sections": [
   "15",
   "15(2)",
   "15(3)(b)(ii)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it."
 },
 {
  "kind": "section",
  "citation": "Section 128A, CGST Act 2017",
  "title": "Waiver of interest and penalty for FY 2017-18 to 2019-20",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "For demands under section 73 for FY 2017-18 to 2019-20 (not section 74), interest and penalty are waived if the full tax demanded is paid by the date notified; proceedings then close. It does not cover erroneous refunds, and a pending appeal must be withdrawn.",
  "paragraph_text": null,
  "source_url": "https://www.indiacode.nic.in/indiacode/bitstream/123456789/15689/1/A2017-12.pdf",
  "issue_codes": [
   "INTEREST_50",
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "128A",
   "73"
  ],
  "fy_from": "2017-18",
  "fy_to": "2019-20",
  "status": "in_force",
  "verify_note": "Checked against the CGST Act as published on India Code (consolidated, as on 11 June 2026). Statutory text not quoted: confirm the wording in force for the period before quoting it. Inserted by the Finance (No. 2) Act 2024; payment date set by Notification No. 21/2024-Central Tax (31 March 2025). Rule 164 gives the procedure."
 },
 {
  "kind": "section",
  "citation": "Section 13(8)(b), IGST Act 2017",
  "title": "Place of supply of intermediary services",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "Where the supplier or the recipient is outside India, the place of supply of intermediary services is the location of the supplier, so such a supply from India is not an export. Who is an intermediary is explained in Circular No. 159/15/2021-GST.",
  "paragraph_text": null,
  "source_url": "https://indiacode.nic.in/bitstream/123456789/7773/1/igst-act.pdf",
  "issue_codes": [
   "OTHER",
   "REFUND_DEFICIENCY"
  ],
  "sections": [
   "IGST 13(8)(b)",
   "IGST 2(13)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Checked against the IGST Act as published on India Code. Text not quoted."
 },
 {
  "kind": "rule",
  "citation": "Rule 86A, CGST Rules 2017",
  "title": "Blocking of the electronic credit ledger",
  "date": null,
  "court": null,
  "bench": null,
  "holding": "The Commissioner or an authorised officer may disallow debit of credit in the electronic credit ledger, up to the amount of credit believed fraudulently or ineligibly availed, on reasons to believe recorded in writing for the specified grounds; the block lapses after one year. Courts hold the block cannot exceed the credit in the ledger (no negative blocking) and needs recorded reasons.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/en/CGST-Rules",
  "issue_codes": [
   "ITC_CANCELLED_SUPPLIER",
   "ITC_NONFILER"
  ],
  "sections": [
   "Rule 86A",
   "16(2)(c)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Rule text not quoted: confirm the grounds and conditions in the CGST Rules as in force."
 },
 {
  "kind": "rule",
  "citation": "Rule 88C, CGST Rules 2017",
  "title": "Intimation of GSTR-1 vs GSTR-3B liability difference (DRC-01B)",
  "date": "2022-12-26",
  "court": null,
  "bench": null,
  "holding": "Where tax in GSTR-1 (and IFF) exceeds tax paid in GSTR-3B by more than the notified limit, the taxpayer is told in Part A of DRC-01B and must pay the difference or explain it in Part B within seven days; an unpaid and unexplained difference blocks the next GSTR-1 and can be recovered under section 79.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-05/ct26-2022.pdf",
  "issue_codes": [
   "LIAB_GSTR1_V_3B"
  ],
  "sections": [
   "Rule 88C",
   "75(12)",
   "59"
  ],
  "fy_from": "2022-23",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Inserted by Notification No. 26/2022-Central Tax dated 26 December 2022 (source). Threshold set by the GST Council; confirm the amount in force."
 },
 {
  "kind": "rule",
  "citation": "Rule 88D, CGST Rules 2017",
  "title": "Intimation of GSTR-2B vs GSTR-3B credit difference (DRC-01C)",
  "date": "2023-08-04",
  "court": null,
  "bench": null,
  "holding": "Where credit availed in GSTR-3B exceeds the credit in GSTR-2B by more than the notified limit, the taxpayer is told in Part A of DRC-01C and must reverse the excess or explain it in Part B; an unanswered intimation blocks the next GSTR-1 and the excess may be demanded under section 73 or 74.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-05/gst-ct-38-2023.pdf",
  "issue_codes": [
   "ITC_2B_V_3B"
  ],
  "sections": [
   "Rule 88D",
   "16(2)(aa)"
  ],
  "fy_from": "2023-24",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Inserted by Notification No. 38/2023-Central Tax (source, issued in August 2023); confirm the exact date and the thresholds in force."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 183/15/2022-GST",
  "title": "Difference in ITC between GSTR-3B and GSTR-2A for FY 2017-18 and 2018-19",
  "date": "2022-12-27",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "For FY 2017-18 and 2018-19 the officer must first ask the taxpayer for the invoices behind the difference and check the section 16 conditions; if the supplier did not report the supply, credit is allowed on a certificate from the supplier (difference up to Rs 5 lakh) or from the supplier's CA or CMA with UDIN (above Rs 5 lakh) confirming the supply and the tax paid. It applies to bona fide errors and to pending proceedings, not to closed ones.",
  "paragraph_text": "The proper officer shall first seek the details from the registered person",
  "source_url": "https://cbic-gst.gov.in/pdf/circular-183.pdf",
  "issue_codes": [
   "ITC_2A_V_3B",
   "ITC_NONFILER"
  ],
  "sections": [
   "16(2)(c)",
   "16(2)",
   "73"
  ],
  "fy_from": "2017-18",
  "fy_to": "2018-19",
  "status": "in_force",
  "verify_note": "Read from the CBIC PDF (para 4 to 6). Paragraph quoted is only the opening words of para 4. Para 4.2 carves out FY 2017-18 credit claimed after the September 2018 return where the supplier had not reported by March 2019."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 193/05/2023-GST",
  "title": "Difference in ITC between GSTR-3B and GSTR-2A for 1 April 2019 to 31 December 2021",
  "date": "2023-07-17",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Extends the procedure of Circular No. 183/15/2022-GST to 1 April 2019 to 31 December 2021, in full for 1 April 2019 to 8 October 2019 and, after that, subject to the rule 36(4) limits then in force. Credit taken under rule 36(4)'s provisional margin still needs the supplier to have paid the tax.",
  "paragraph_text": "shall be applicable, in toto, for the period from 01.04.2019 to 08.10.2019",
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-06/circular-cgst-193.pdf",
  "issue_codes": [
   "ITC_2A_V_3B",
   "ITC_NONFILER"
  ],
  "sections": [
   "16(2)(c)",
   "Rule 36(4)"
  ],
  "fy_from": "2019-20",
  "fy_to": "2021-22",
  "status": "in_force",
  "verify_note": "Read from the GST Council copy of the circular (para 3 and 4). For 9 October 2019 onwards read sub-paras (ii) to (iv) for the rule 36(4) percentage of each period before relying on it."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 170/02/2022-GST",
  "title": "Correct reporting of ITC availed, reversed and ineligible in GSTR-3B",
  "date": "2022-07-06",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Taxpayers must report in Table 4 of GSTR-3B the credit availed, the credit reversed (permanently in 4B(1), temporarily in 4B(2)) and ineligible credit, and inter-state supplies to unregistered persons in Table 3.2. It is the basis for showing that a 2B vs 3B difference is a reversal or a reclaim and not excess credit.",
  "paragraph_text": null,
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-06/cir-170-02-2022-cgst.pdf",
  "issue_codes": [
   "ITC_2B_V_3B",
   "ITC_RULE_42_43"
  ],
  "sections": [
   "16",
   "17",
   "Rule 42",
   "Rule 43"
  ],
  "fy_from": "2022-23",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy; table-wise content summarised from memory of the circular, confirm the table numbers before quoting."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 128/47/2019-GST",
  "title": "Document Identification Number (DIN) on CBIC communications",
  "date": "2019-12-23",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Any specified communication of a CBIC officer (search authorisation, summons, arrest memo, inspection notice, letters in enquiry) that does not carry an electronically generated DIN and is not covered by the listed exceptions is invalid and deemed never issued.",
  "paragraph_text": "shall be treated as invalid and shall be deemed to have never been issued.",
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-06/circular-cgst-128.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "169"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the circular (para 5). It binds CBIC (central) officers; whether a State officer's notice must carry a DIN depends on the State's own instructions: check before arguing it. Exceptions are in para 3 of Circular No. 122/41/2019-GST."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 211/5/2024-GST",
  "title": "Time limit under section 16(4) for reverse charge supplies from unregistered persons",
  "date": "2024-06-26",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "For supplies from unregistered persons taxed under reverse charge, the financial year that sets the section 16(4) time limit is the year in which the recipient issues the self invoice under section 31(3)(f), provided the tax is paid; a self invoice issued late still attracts interest and may attract penalty under section 122.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-09/circular-no-211-05-2024.pdf",
  "issue_codes": [
   "ITC_16_4",
   "RCM_LIAB"
  ],
  "sections": [
   "16(4)",
   "31(3)(f)",
   "9(4)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the circular. It covers unregistered suppliers only; it gives no rule for reverse charge supplies from registered suppliers."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 212/6/2024-GST",
  "title": "Evidence that the recipient reversed ITC on post-sale discounts (section 15(3)(b)(ii))",
  "date": "2024-06-26",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Until the portal provides a check, a supplier proves that the recipient reversed the credit on a discount credit note by a certificate from the recipient's CA or CMA with UDIN listing the credit notes, invoices, credit reversed and the GSTR-3B or DRC-03 used; where the tax on such credit notes to a recipient in a year is up to Rs 5 lakh, the recipient's own undertaking or certificate suffices. It applies to past periods too.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-09/circular-no-212-06-2024.pdf",
  "issue_codes": [
   "OTHER",
   "TURNOVER_MISMATCH"
  ],
  "sections": [
   "15(3)(b)(ii)",
   "15",
   "34"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the circular; summarised, not quoted."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 237/31/2024-GST",
  "title": "Implementation of section 16(5) and 16(6)",
  "date": "2024-10-15",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Explains how credit saved by the retrospective section 16(5) and 16(6) is given effect: where an order denying credit only on the section 16(4) time limit is not appealed, it is rectified under section 161 on an application made within the notified time; where an appeal is pending the appellate authority decides it; pending notices are decided in the light of the new provisions.",
  "paragraph_text": null,
  "source_url": "https://cbic-gst.gov.in/pdf/circular-237-31-2024-GST.pdf",
  "issue_codes": [
   "ITC_16_4"
  ],
  "sections": [
   "16(5)",
   "16(6)",
   "161",
   "16(4)"
  ],
  "fy_from": "2017-18",
  "fy_to": "2020-21",
  "status": "in_force",
  "verify_note": "Existence, date and subject confirmed from search results of the CBIC PDF and a corrigendum also exists (cbic-gst.gov.in/pdf/corrigendum-Circular-237-31-2024-GST.pdf). Body not read: confirm the rectification time limit (notified in rule 164 / Notification No. 22/2024-Central Tax) before relying on it."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 159/15/2021-GST",
  "title": "Scope of intermediary services",
  "date": "2021-09-20",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "An intermediary arrangement needs at least three parties and two distinct supplies, the main supply and the arranging or facilitating of it; a person who supplies the main supply on its own account, or a subcontractor of it, is not an intermediary. Section 13(8)(b) of the IGST Act applies only where the supplier or the recipient is outside India.",
  "paragraph_text": "An activity between only two parties can, therefore, NOT be considered as an intermediary service.",
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-06/circular_20no._20159_14_2021_gst.pdf",
  "issue_codes": [
   "OTHER",
   "REFUND_DEFICIENCY"
  ],
  "sections": [
   "IGST 13(8)(b)",
   "IGST 2(13)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the GST Council copy (para 3); the file name says 159/14 but the document is Circular No. 159/15/2021-GST."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 64/38/2018-GST",
  "title": "Minor discrepancies in documents accompanying goods in transit",
  "date": "2018-09-14",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Where goods move with an invoice and e-way bill, proceedings under section 129 are not to be started for minor discrepancies such as a misspelt name with the right GSTIN, a wrong PIN code with the right address, one or two wrong digits of the document or vehicle number, or an HSN error beyond the first two digits with the right rate; a penalty of Rs 500 per consignment under section 125 may be levied instead.",
  "paragraph_text": "proceedings under section 129 of the CGST Act may not be initiated",
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-06/circular_no.64.pdf",
  "issue_codes": [
   "OTHER"
  ],
  "sections": [
   "129",
   "125"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the circular (para 5 and 6). Written for section 129 before its substitution on 1 January 2022: confirm it is still applied to the period."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 76/50/2018-GST",
  "title": "Clarifications on certain issues, including the owner of goods under section 129",
  "date": "2018-12-31",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Among six clarifications: where goods move with an invoice or other specified document, the consignor or the consignee is to be treated as the owner of the goods for section 129, and late filing of GSTR-3B attracts no penalty under section 73(11) though a general penalty under section 125 may apply.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-06/circular-no-76.pdf",
  "issue_codes": [
   "OTHER",
   "LATE_FEE_47"
  ],
  "sections": [
   "129",
   "73(11)",
   "125"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the circular. It says nothing on the amount of detention penalty."
 },
 {
  "kind": "circular",
  "citation": "Circular No. 210/4/2024-GST",
  "title": "Value of import of services from a related person where the recipient gets full ITC",
  "date": "2024-06-26",
  "court": "CBIC (GST Policy Wing)",
  "bench": null,
  "holding": "Where a foreign related person supplies services to an Indian entity that is entitled to full credit, the value declared in the invoice may be taken as the open market value under the second proviso to rule 28(1), and where no invoice is issued the value may be deemed nil; this bears on secondment and cross-charge demands after Northern Operating Systems.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-09/circular-no-210-04-2024.pdf",
  "issue_codes": [
   "RCM_LIAB"
  ],
  "sections": [
   "15",
   "Rule 28",
   "IGST 5(3)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence, date and subject confirmed from search results; body not read. Confirm the nil value proposition and its conditions in the circular before relying on it."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 13/2022-Central Tax",
  "title": "Covid period excluded from limitation (sections 73(10) and 54)",
  "date": "2022-07-05",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Issued under section 168A: the period from 1 March 2020 to 28 February 2022 is excluded in computing the time limit for orders under section 73(10) for recovery of erroneous refunds, and for refund applications under sections 54 and 55; it also extended the section 73(10) time limit for FY 2017-18 to 30 September 2023.",
  "paragraph_text": null,
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-05/13_2022_ct_eng_2.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION",
   "REFUND_DEFICIENCY"
  ],
  "sections": [
   "73(10)",
   "54",
   "168A"
  ],
  "fy_from": "2017-18",
  "fy_to": "2020-21",
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy; clause-wise content summarised, read the notification for its exact clauses. Validity of section 168A extensions is contested in several High Courts."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 9/2023-Central Tax",
  "title": "Extension of section 73(10) time limit for FY 2017-18 to 2019-20",
  "date": "2023-03-31",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Issued under section 168A: extended the time limit to pass orders under section 73(9) to 31 December 2023 for FY 2017-18, 31 March 2024 for FY 2018-19 and 30 June 2024 for FY 2019-20.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-05/09_eng.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "73(10)",
   "168A"
  ],
  "fy_from": "2017-18",
  "fy_to": "2019-20",
  "status": "in_force",
  "verify_note": "Dates as commonly reported; confirm from the notification. Validity under section 168A is challenged: the Supreme Court issued notice in HCC-SEW-MEIL-AAG JV v. Assistant Commissioner of State Tax, SLP (C) No. 4240/2025 (LiveLaw, 25 February 2025), High Courts differ. Treat as contested."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 56/2023-Central Tax",
  "title": "Further extension of section 73(10) time limit for FY 2018-19 and 2019-20",
  "date": "2023-12-28",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Issued under section 168A: extended the time limit to pass orders under section 73(9) to 30 April 2024 for FY 2018-19 and 31 August 2024 for FY 2019-20.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-05/gst-ct-56-2023.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "73(10)",
   "168A"
  ],
  "fy_from": "2018-19",
  "fy_to": "2019-20",
  "status": "in_force",
  "verify_note": "Dates as commonly reported; confirm from the notification. The Gauhati High Court held it ultra vires (Mahabir Tiwari v. Union of India, 2 June 2025); other High Courts upheld these extensions; the question is before the Supreme Court. Treat as contested."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 16/2021-Central Tax",
  "title": "Interest on net cash liability brought into force from 1 July 2017",
  "date": "2021-06-01",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Brought into force section 112 of the Finance Act 2021, which substituted the proviso to section 50(1) with effect from 1 July 2017: interest on tax paid late with a return filed before proceedings start is levied only on the part paid in cash.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-16-central-tax-english-2021.pdf",
  "issue_codes": [
   "INTEREST_50"
  ],
  "sections": [
   "50",
   "50(1)"
  ],
  "fy_from": "2017-18",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy; content summarised."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 9/2022-Central Tax",
  "title": "Section 50(3): interest only on credit wrongly availed and utilised",
  "date": "2022-07-05",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Brought into force the Finance Act 2022 amendment substituting section 50(3) with effect from 1 July 2017: interest at the notified rate (18% under rule 88B) is payable only where input tax credit has been wrongly availed and utilised.",
  "paragraph_text": null,
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-05/09_2022_ct_eng_1.pdf",
  "issue_codes": [
   "INTEREST_50",
   "ITC_2B_V_3B",
   "ITC_2A_V_3B"
  ],
  "sections": [
   "50(3)",
   "Rule 88B"
  ],
  "fy_from": "2017-18",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from search results; confirm which sections of the Finance Act 2022 this notification brings into force."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 39/2021-Central Tax",
  "title": "Section 16(2)(aa) in force from 1 January 2022",
  "date": "2021-12-21",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Appointed 1 January 2022 as the date on which section 16(2)(aa) (and other Finance Act 2021 amendments) came into force; credit for earlier periods is not conditioned on GSTR-2B.",
  "paragraph_text": null,
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-05/notfctn-39-central-tax-english-2021.pdf",
  "issue_codes": [
   "ITC_2B_V_3B",
   "ITC_2A_V_3B"
  ],
  "sections": [
   "16(2)(aa)"
  ],
  "fy_from": "2021-22",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy; content summarised."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 79/2020-Central Tax",
  "title": "Rule 142(1A) pre-show cause consultation (DRC-01A) made discretionary",
  "date": "2020-10-15",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Amended rule 142(1A) so that the proper officer \"may\" (earlier \"shall\") communicate the tax, interest and penalty in Part A of DRC-01A before a notice under section 73 or 74; the pre-notice consultation is therefore not a mandatory step from this amendment, though some High Courts still examine its omission.",
  "paragraph_text": null,
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-05/notfctn-79-central-tax-english-2020.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "Rule 142(1A)",
   "73",
   "74"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy. The \"shall\" to \"may\" substitution is widely reported (and its validity is reported to be before the Delhi High Court); confirm the amended words in the notification before quoting."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 19/2021-Central Tax",
  "title": "Late fee relief for GSTR-3B (amnesty) and reduced late fee",
  "date": "2021-06-01",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Capped the late fee for GSTR-3B of July 2017 to April 2021 (Rs 500 per return, nil where no tax was payable) if the returns were filed within the window the notification set, and reduced the late fee for later periods by turnover slab.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-19-central-tax-english-2021.pdf",
  "issue_codes": [
   "LATE_FEE_47",
   "RETURN_NOT_FILED"
  ],
  "sections": [
   "47",
   "128"
  ],
  "fy_from": "2017-18",
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy; caps and window summarised (the window was later extended to 30 November 2021 by Notification No. 33/2021-Central Tax, not verified here)."
 },
 {
  "kind": "notification",
  "citation": "Notification No. 21/2024-Central Tax",
  "title": "Last date for paying tax to get the section 128A waiver",
  "date": "2024-10-08",
  "court": "Central Government (CBIC)",
  "bench": null,
  "holding": "Notified 31 March 2025 as the date by which tax demanded under section 73 for FY 2017-18 to 2019-20 had to be paid to get interest and penalty waived under section 128A.",
  "paragraph_text": null,
  "source_url": "https://www.gstcouncil.gov.in/sites/default/files/2024-10/ct-21-2024.pdf",
  "issue_codes": [
   "INTEREST_50",
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "128A",
   "73"
  ],
  "fy_from": "2017-18",
  "fy_to": "2019-20",
  "status": "in_force",
  "verify_note": "Existence and date confirmed from search results; read the notification for the later date for orders issued under section 75(2). Clarifications in Circular No. 238/32/2024-GST (not checked here)."
 },
 {
  "kind": "notification",
  "citation": "Notification S.O. 4220(E) (GSTAT appeal dates)",
  "title": "Last date for filing backlog appeals before the GST Appellate Tribunal",
  "date": "2025-09-17",
  "court": "Ministry of Finance (Department of Revenue)",
  "bench": null,
  "holding": "Set 30 June 2026 as the last date for filing appeals to the Tribunal against orders communicated before the Tribunal began work (with staggered dates by order).",
  "paragraph_text": null,
  "source_url": "https://www.ey.com/en_in/technical/alerts-hub/2026/07/govt-notifies-31-july-2026-as-the-date-upto-which-appeal-in-specified-cases",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "112"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "superseded",
  "verify_note": "Number and date as reported by the EY alert of July 2026 (source); the gazette text was not read. Superseded by the notification of 30 June 2026 extending the date to 31 July 2026."
 },
 {
  "kind": "notification",
  "citation": "Notification F. No. A-50/7/2025-GSTAT-DoR (GSTAT appeal dates)",
  "title": "Extension of the GSTAT backlog appeal date to 31 July 2026",
  "date": "2026-06-30",
  "court": "Ministry of Finance (Department of Revenue)",
  "bench": null,
  "holding": "Extended to 31 July 2026 the last date for appeals under section 112(1) against orders communicated before 1 May 2026, and for applications under section 112(3) against orders passed before 1 February 2026.",
  "paragraph_text": null,
  "source_url": "https://www.ey.com/en_in/technical/alerts-hub/2026/07/govt-notifies-31-july-2026-as-the-date-upto-which-appeal-in-specified-cases",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "112",
   "112(3)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "As reported by the EY alert (source) and press reports of 30 June 2026; the gazette copy (egazette.gov.in) was not read. The date has passed: check whether a later extension exists before advising."
 },
 {
  "kind": "instruction",
  "citation": "Instruction No. 01/2022-23 (GST-Investigation)",
  "title": "No recovery of tax during search, inspection or investigation by coercion",
  "date": "2022-05-25",
  "court": "CBIC (GST Investigation Wing)",
  "bench": null,
  "holding": "Officers must not use force or threats to make a taxpayer pay during a search, inspection or investigation; payment in DRC-03 at that stage must be voluntary, and a taxpayer who says it was not is entitled to have it treated as such.",
  "paragraph_text": null,
  "source_url": "https://gstcouncil.gov.in/sites/default/files/2024-06/instructuon-no-01-2022-23-inv.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "67",
   "74(5)",
   "73(5)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Existence and date confirmed from the GST Council copy; content summarised from reports, read the instruction before quoting."
 },
 {
  "kind": "judgment",
  "citation": "Arise India Ltd. v. Commissioner of Trade & Taxes, Delhi, W.P.(C) 2106 of 2015",
  "title": "Bona fide purchaser not to suffer for the selling dealer's default (DVAT)",
  "date": "2017-10-26",
  "court": "Delhi High Court",
  "bench": "S. Muralidhar and Chander Shekhar, JJ.",
  "holding": "Section 9(2)(g) of the Delhi VAT Act, which denied credit to a purchaser if the seller did not deposit the tax, was read down so as not to apply to a purchasing dealer who acted bona fide and bought from a registered dealer on proper tax invoices; otherwise it would offend Article 14. The Revenue's special leave petition was dismissed by the Supreme Court in January 2018.",
  "paragraph_text": "should be interpreted as not including a purchasing dealer who",
  "source_url": "https://delhihighcourt.nic.in/app/case_number_pdf/2017:DHC:6333-DB/SMD26102017CW21062015.pdf",
  "issue_codes": [
   "ITC_NONFILER",
   "ITC_CANCELLED_SUPPLIER"
  ],
  "sections": [
   "16(2)(c)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the Delhi HC PDF: the lead case is On Quest Merchandising India Pvt. Ltd. v. GNCTD (W.P.(C) 6093/2017), decided with Arise India; para 53 is the operative paragraph (quoted only in part). Pre-GST (DVAT). The Supreme Court dismissal of the SLP is reported (taxguru, 10 January 2018) but the order was not read."
 },
 {
  "kind": "judgment",
  "citation": "Suncraft Energy Pvt. Ltd. v. Assistant Commissioner, State Tax, MAT 1218 of 2023",
  "title": "No denial of ITC for non-reflection in GSTR-2A without action against the supplier",
  "date": "2023-08-02",
  "court": "Calcutta High Court",
  "bench": null,
  "holding": "A demand reversing the recipient's credit because the supplier's invoices did not appear in GSTR-2A was set aside: the officer had not first proceeded against the supplier, the recipient had produced invoices and proof of payment, and the CBIC press release of 4 May 2018 says there is no automatic reversal of credit for the seller's non-payment.",
  "paragraph_text": null,
  "source_url": "https://www.rsm.global/india/insights/tax-insights/newsflash-calcutta-high-court-denial-itc-non-reflection-invoices-gstr-2a-without-investigating-supplier-unsustainable-and-not-justified",
  "issue_codes": [
   "ITC_NONFILER",
   "ITC_2A_V_3B",
   "ITC_CANCELLED_SUPPLIER"
  ],
  "sections": [
   "16(2)(c)",
   "16(2)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Case number and date from the RSM newsflash; bench and whether the 2 August 2023 judgment is the writ court or the appeal court were not confirmed. Read the judgment before citing paragraphs."
 },
 {
  "kind": "judgment",
  "citation": "Assistant Commissioner of State Tax v. Suncraft Energy Pvt. Ltd., SLP (C) Nos. 27827-27828 of 2023",
  "title": "Supreme Court declines to interfere with Suncraft Energy",
  "date": "2023-12-14",
  "court": "Supreme Court of India",
  "bench": "B.V. Nagarathna and Ujjal Bhuyan, JJ.",
  "holding": "The Revenue's special leave petitions against the Calcutta High Court's Suncraft Energy decision were dismissed, the Court noting the facts and the low amount of the demand. The dismissal does not lay down law but leaves the High Court's ruling standing.",
  "paragraph_text": "Having regard to the facts and circumstances of this case(s) and the extent of demand being on the lower side,",
  "source_url": "https://taxguru.in/wp-content/uploads/2023/12/Assistant-Commissioner-Of-State-Tax-Vs-Suncraft-Energy-Private-Limited-Ors.-Supreme-Court-of-India.pdf",
  "issue_codes": [
   "ITC_NONFILER",
   "ITC_2A_V_3B"
  ],
  "sections": [
   "16(2)(c)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Order read (copy hosted on taxguru). A dismissal in limine: cite as leaving the High Court view undisturbed, not as a Supreme Court ruling on section 16(2)(c)."
 },
 {
  "kind": "judgment",
  "citation": "D.Y. Beathel Enterprises v. State Tax Officer (Data Cell), W.P.(MD) No. 2127 of 2021 and connected",
  "title": "Department to proceed against the seller before the buyer",
  "date": "2021-02-24",
  "court": "Madras High Court (Madurai Bench)",
  "bench": null,
  "holding": "Orders reversing the buyer's credit for the seller's failure to pay were quashed and remitted because the authority had not examined the sellers or started recovery against them; the buyer may be proceeded against only after the seller is examined.",
  "paragraph_text": "Therefore, the impugned orders are quashed and the matters are remitted back to the file of the respondent.",
  "source_url": "https://busy.in/caselaw/d-y-beathel-enterprises-vs-the-state-tax-officer-data-cell-madras-high-court",
  "issue_codes": [
   "ITC_NONFILER",
   "ITC_CANCELLED_SUPPLIER"
  ],
  "sections": [
   "16(2)(c)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Petition numbers, date and remand read from a case summary site (busy.in); the judge was not named there. Read the judgment on the Madras HC site before citing."
 },
 {
  "kind": "judgment",
  "citation": "State of Karnataka v. Ecom Gill Coffee Trading Pvt. Ltd. (Supreme Court, 2023)",
  "title": "Burden on the dealer claiming credit to prove the purchase is genuine (KVAT)",
  "date": "2023-03-13",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "Under section 70 of the Karnataka VAT Act the burden of proving the credit claim lies on the purchasing dealer; producing invoices and proof of payment through banks is not enough without proof of the physical movement of goods, the seller's identity and the genuineness of the transaction. Revenue cites it against the bona fide purchaser line of cases.",
  "paragraph_text": null,
  "source_url": "https://api.sci.gov.in/supremecourt/2022/515/515_2022_4_1506_42571_Judgement_13-Mar-2023.pdf",
  "issue_codes": [
   "ITC_NONFILER",
   "ITC_CANCELLED_SUPPLIER"
  ],
  "sections": [
   "16(2)(c)",
   "155"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date and court from the Supreme Court PDF link; civil appeal number not confirmed (diary 515 of 2022 in the file name). Pre-GST; section 155 CGST is the GST counterpart of the burden. Adverse authority: distinguish on facts (documents of movement held) before replying."
 },
 {
  "kind": "judgment",
  "citation": "Diya Agencies v. State Tax Officer, WP(C) No. 29769 of 2023",
  "title": "GSTR-2A gap alone not enough to deny credit; recipient to be heard on genuineness",
  "date": "2023-09-12",
  "court": "Kerala High Court",
  "bench": "Dinesh Kumar Singh, J.",
  "holding": "Denial of credit only because the tax was not reflected in GSTR-2A was not sustained; the matter was remitted so the recipient could prove the genuine transaction and payment of tax to the supplier, the burden remaining on the recipient as held in Ecom Gill.",
  "paragraph_text": "Merely on the ground that in Form GSTR-2A the said tax is not reflected should not be a sufficient ground",
  "source_url": "https://www.livelaw.in/pdf_upload/16-2c-jt-ker-hc-493321.pdf",
  "issue_codes": [
   "ITC_2A_V_3B",
   "ITC_NONFILER"
  ],
  "sections": [
   "16(2)(c)",
   "16(2)"
  ],
  "fy_from": null,
  "fy_to": "2021-22",
  "status": "in_force",
  "verify_note": "Read from the judgment PDF (LiveLaw copy). Single Judge; a Kerala HC Division Bench (Muhammed Abdul Saini, reported 2025) upheld the validity of section 16(2)(c): not verified in detail."
 },
 {
  "kind": "judgment",
  "citation": "Gobinda Construction v. Union of India, CWJC No. 9108 of 2021",
  "title": "Section 16(4) is constitutionally valid",
  "date": "2023-09-08",
  "court": "Patna High Court",
  "bench": "Chakradhari Sharan Singh and Madhuresh Prasad, JJ.",
  "holding": "The time limit in section 16(4) is a condition for taking credit that the legislature may impose; credit is a concession, and the time limit violates neither Article 19(1)(g) nor Article 300A.",
  "paragraph_text": null,
  "source_url": "https://www.livelaw.in/amp/high-court/patna-high-court/patna-high-court-constitutional-validity-section-164-cgst-act-2017-237919",
  "issue_codes": [
   "ITC_16_4"
  ],
  "sections": [
   "16(4)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Case number, bench and date as listed by LiveLaw; judgment not read. Adverse on validity: replies should rely on section 16(5) / 16(6) and Circular No. 237/31/2024-GST rather than on invalidity."
 },
 {
  "kind": "judgment",
  "citation": "Chief Commissioner of CGST v. Safari Retreats Pvt. Ltd.",
  "title": "Functionality test: a building may be \"plant\" for section 17(5)(d)",
  "date": "2024-10-03",
  "court": "Supreme Court of India",
  "bench": "Abhay S. Oka and Sanjay Karol, JJ.",
  "holding": "The validity of section 17(5)(c) and (d) was upheld, but \"plant or machinery\" in clause (c) and \"plant\" in clause (d) are different; whether a building such as a mall built for letting is a plant is a question of fact decided by its function in the business, so credit may be available if the building is essential to the taxable supply.",
  "paragraph_text": null,
  "source_url": "https://www.taxscan.in/breaking-gst-itc-available-on-building-construction-if-necessary-for-renting-out-supreme-court-in-safari-retreats-case/442503",
  "issue_codes": [
   "ITC_17_5"
  ],
  "sections": [
   "17(5)(d)",
   "17(5)(c)",
   "17(5)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date and bench from Taxscan; the upholding of validity and the \"plant\" distinction from secondary summaries. The judgment is reported at 2024 INSC 756; read the Supreme Court copy before quoting. A review petition by the department was dismissed (reported). Note the Finance Act 2025 amendment to section 17(5)(d) substituting \"plant or machinery\" retrospectively (not verified here)."
 },
 {
  "kind": "judgment",
  "citation": "Radha Krishan Industries v. State of Himachal Pradesh, Civil Appeal No. 1155 of 2021",
  "title": "Provisional attachment is drastic and needs tangible material",
  "date": "2021-04-20",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "The power under section 83 is draconian and must be exercised strictly: the Commissioner must form his own opinion on tangible material that attachment is necessary to protect revenue, may attach only during the proceedings the section names, and must consider the taxpayer's objections under rule 159(5) with a hearing.",
  "paragraph_text": null,
  "source_url": "https://api.sci.gov.in/supremecourt/2021/1775/1775_2021_36_1502_27668_Judgement_20-Apr-2021.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "83",
   "Rule 159"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date and court from the Supreme Court PDF link; the civil appeal number is as commonly cited (diary 1775 of 2021 in the file name). Bench not confirmed here."
 },
 {
  "kind": "judgment",
  "citation": "Union of India v. Mohit Minerals Pvt. Ltd., Civil Appeal No. 1390 of 2022",
  "title": "No separate IGST on ocean freight in CIF imports",
  "date": "2022-05-19",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "IGST on ocean freight paid by the foreign seller in a CIF import, levied on the Indian importer under reverse charge, is not sustainable: the freight is part of the composite supply of goods on which IGST is already paid at import. The Court also held that GST Council recommendations are persuasive, not binding.",
  "paragraph_text": null,
  "source_url": "https://webapi.sci.gov.in/supremecourt/2020/23083/23083_2020_4_1501_35969_Judgement_19-May-2022.pdf",
  "issue_codes": [
   "RCM_LIAB"
  ],
  "sections": [
   "IGST 5(3)",
   "9(3)",
   "8"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date from the Supreme Court PDF link; civil appeal number as commonly cited (diary 23083 of 2020 in the file name). Bench not confirmed here."
 },
 {
  "kind": "judgment",
  "citation": "Commissioner of Central Excise v. Northern Operating Systems Pvt. Ltd.",
  "title": "Secondment of employees by an overseas group company is a supply of manpower",
  "date": "2022-05-19",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "Where an overseas group company seconds employees to the Indian entity, which controls their work while the overseas company remains their legal employer and is reimbursed the salary, the overseas company supplies manpower to the Indian entity and service tax is payable under reverse charge; the Court however found no suppression and set aside the extended period demand.",
  "paragraph_text": null,
  "source_url": "https://api.sci.gov.in/supremecourt/2021/14156/14156_2021_2_1501_36077_Judgement_19-May-2022.pdf",
  "issue_codes": [
   "RCM_LIAB"
  ],
  "sections": [
   "IGST 5(3)",
   "15",
   "74"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date from the Supreme Court PDF link; civil appeal numbers not confirmed. Service tax decision: under GST read with Circular No. 210/4/2024-GST on valuation where full credit is available. The finding against the extended period is from memory of the judgment: confirm before citing."
 },
 {
  "kind": "judgment",
  "citation": "Union of India v. VKC Footsteps India Pvt. Ltd.",
  "title": "Inverted duty refund limited to credit on inputs (goods)",
  "date": "2021-09-13",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "Section 54(3)(ii) and rule 89(5) validly confine the inverted duty refund to credit on inputs, excluding input services; the Court declined to read down the provision but suggested that the GST Council reconsider the formula.",
  "paragraph_text": null,
  "source_url": "https://api.sci.gov.in/supremecourt/2020/24110/24110_2020_33_1502_29954_Judgement_13-Sep-2021.pdf",
  "issue_codes": [
   "REFUND_DEFICIENCY"
  ],
  "sections": [
   "54(3)",
   "Rule 89(5)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date from the Supreme Court PDF link; civil appeal number not confirmed (diary 24110 of 2020 in the file name). Rule 89(5) was later amended (2022) on the formula: check the version for the period."
 },
 {
  "kind": "judgment",
  "citation": "Union of India v. Bharti Airtel Ltd.",
  "title": "GSTR-3B cannot be rectified retrospectively outside the statutory scheme",
  "date": "2021-10-28",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "Returns are self-assessed on the taxpayer's own records, and errors may be corrected only in the manner and period the Act provides (section 39(9) and the returns of later periods); a taxpayer cannot rectify GSTR-3B of past periods to obtain a refund of cash paid. The CBIC circular restricting rectification was upheld.",
  "paragraph_text": null,
  "source_url": "https://api.sci.gov.in/supremecourt/2020/13465/13465_2020_3_1502_30887_Judgement_28-Oct-2021.pdf",
  "issue_codes": [
   "LIAB_GSTR1_V_3B",
   "ITC_2B_V_3B",
   "OTHER"
  ],
  "sections": [
   "39(9)",
   "37(3)",
   "59"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Date from the Supreme Court PDF link; summary from case reports. Read before citing paragraphs."
 },
 {
  "kind": "judgment",
  "citation": "Assistant Commissioner (ST) v. Satyam Shivam Papers Pvt. Ltd., SLP (C) No. 21132 of 2021",
  "title": "No penalty for e-way bill expiry without intent to evade tax",
  "date": "2022-01-12",
  "court": "Supreme Court of India",
  "bench": "Dinesh Maheshwari and Hrishikesh Roy, JJ.",
  "holding": "Upheld the Telangana High Court (W.P. No. 9688 of 2020, 2 June 2021): goods delivered after the e-way bill expired because of a traffic block were wrongly detained and penalised, as no intent to evade tax could be inferred; the Court raised the costs imposed on the State.",
  "paragraph_text": "there was no intent on the part of the writ petitioner to evade tax",
  "source_url": "https://www.supremecourtcases.com/assistant-commissioner-st-and-others-v-satyam-shivam-papers-pvt-limited-and-another/",
  "issue_codes": [
   "OTHER"
  ],
  "sections": [
   "129",
   "130"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from a law report site carrying the order. The quoted words are from para 8 of the order as reproduced there."
 },
 {
  "kind": "judgment",
  "citation": "Samay Alloys India Pvt. Ltd. v. State of Gujarat, Special Civil Application No. 18059 of 2021",
  "title": "No negative blocking of the credit ledger under rule 86A",
  "date": "2022-02-03",
  "court": "Gujarat High Court",
  "bench": "J.B. Pardiwala and Nisha M. Thakore, JJ.",
  "holding": "Rule 86A allows the officer to disallow debit of credit that is available in the electronic credit ledger; it presupposes such credit, so blocking a ledger with nil balance, or credit to be availed in future, is without jurisdiction.",
  "paragraph_text": "However, there is no power of negative block for credit to be availed in future.",
  "source_url": "https://taxguru.in/wp-content/uploads/2022/02/Samay-Alloys-India-Pvt.-Ltd.-Vs-State-of-Gujarat-Gujarat-High-Court.pdf",
  "issue_codes": [
   "ITC_CANCELLED_SUPPLIER",
   "ITC_NONFILER"
  ],
  "sections": [
   "Rule 86A"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the judgment PDF (copy hosted on taxguru)."
 },
 {
  "kind": "judgment",
  "citation": "Aggarwal Dyeing and Printing Works v. State of Gujarat, Special Civil Application No. 18860 of 2021",
  "title": "Show cause notice without reasons violates natural justice",
  "date": "2022-02-24",
  "court": "Gujarat High Court",
  "bench": "J.B. Pardiwala and Nisha M. Thakore, JJ.",
  "holding": "Show cause notices proposing cancellation of registration that only reproduced the rule, and the orders on them, were quashed for want of reasons and material particulars; the Court directed that notices and orders carry full details and that evidence relied on be disclosed.",
  "paragraph_text": "We quash and set aside the respective show cause notices of all the writ applications, seeking cancellation of registration",
  "source_url": "https://taxguru.in/wp-content/uploads/2022/04/Aggarwal-Dyeing-and-Printing-Works-Vs-State-of-Gujarat-Gujarat-High-Court.pdf",
  "issue_codes": [
   "REGISTRATION_QUERY",
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "29",
   "75(4)",
   "Rule 22"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the judgment PDF (copy hosted on taxguru), para 19. Registration case; use by analogy for vague demand notices."
 },
 {
  "kind": "judgment",
  "citation": "Bharat Mint & Allied Chemicals v. Commissioner Commercial Tax, Writ Tax No. 1029 of 2021",
  "title": "Hearing under section 75(4) needed even if not asked for",
  "date": "2022-02-04",
  "court": "Allahabad High Court",
  "bench": "Surya Prakash Kesarwani and Jayant Banerji, JJ.",
  "holding": "Section 75(4) requires an opportunity of hearing where an adverse decision is contemplated, whether or not the taxpayer asked for one; a notice that fixes no date, time or venue for a hearing falls short.",
  "paragraph_text": "such a person even need not to request for opportunity of hearing",
  "source_url": "https://www.livelaw.in/pdf_upload/bharat-mint-and-allied-chemicals-v-commissioner-commercial-tax-and-2-others-allahabad-high-court-411339.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "75(4)"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the order PDF (LiveLaw copy): this order of 4 February 2022 is an interim, prima facie view; the final judgment (reported March 2022) was not read. Cite the final judgment once checked."
 },
 {
  "kind": "judgment",
  "citation": "Uniworth Textiles Ltd. v. Commissioner of Central Excise, Raipur, Civil Appeal No. 6060 of 2003",
  "title": "Extended period needs a deliberate intent to evade",
  "date": "2013-01-22",
  "court": "Supreme Court of India",
  "bench": "D.K. Jain and Madan B. Lokur, JJ.",
  "holding": "Mere non-payment of duty is not collusion, wilful misstatement or suppression of facts; the extended period requires a conscious and deliberate intent to evade, and the burden of showing it is on the Revenue. Relied on in GST replies to resist section 74 where the notice shows no such intent.",
  "paragraph_text": "mere non-payment of duties is equivalent to collusion or willful misstatement or suppression of facts",
  "source_url": "https://hcraj.nic.in/sci/2003/3-6060-2003_2013-01-22_H.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "74",
   "73"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Read from the judgment PDF (para 12). The quoted clause is the view the Court called untenable, so quote it with that framing. Central excise decision applied by analogy."
 },
 {
  "kind": "judgment",
  "citation": "Armour Security (India) Ltd. v. Commissioner, CGST, Delhi East, SLP (C) No. 6092 of 2025",
  "title": "Section 6(2)(b): when central and state proceedings are barred",
  "date": "2025-08-14",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "Proceedings for section 6(2)(b) begin only with a show cause notice; summons, search and seizure are not proceedings. The bar applies where both authorities pursue the same liability on the same facts and seek the same demand; distinct contraventions may be pursued by each.",
  "paragraph_text": null,
  "source_url": "https://taxguru.in/goods-and-service-tax/armour-security-case-supreme-court-clarifies-section-6-2-b-gst-investigation-guidelines.html",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "6(2)(b)",
   "70"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Number, date and paras (96(vi), (vii), (ix), (x)) from the taxguru summary; bench not stated there. Read the judgment before quoting."
 },
 {
  "kind": "judgment",
  "citation": "Radhika Agarwal v. Union of India, W.P. (Crl.) No. 336 of 2018",
  "title": "Arrest under GST: safeguards of the criminal procedure code apply",
  "date": "2025-02-27",
  "court": "Supreme Court of India",
  "bench": null,
  "holding": "Upheld the power to arrest under the GST and Customs Acts, but held that the safeguards of the Code of Criminal Procedure (now the BNSS) on rights of arrested persons apply, that the officer must record reasons to believe based on material, and that coerced payment of tax during search is not permitted; a taxpayer may seek a refund of tax paid under coercion.",
  "paragraph_text": null,
  "source_url": "https://api.sci.gov.in/supremecourt/2018/46616/46616_2018_1_1501_59928_Judgement_27-Feb-2025.pdf",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "69",
   "132",
   "67"
  ],
  "fy_from": null,
  "fy_to": null,
  "status": "in_force",
  "verify_note": "Number and date from the Supreme Court PDF link and Mondaq; holdings from case summaries (the observation on coerced payments and refunds especially should be checked in the judgment)."
 },
 {
  "kind": "judgment",
  "citation": "Mahabir Tiwari v. Union of India, WP(C) No. 567 of 2024",
  "title": "Notification No. 56/2023-Central Tax ultra vires",
  "date": "2025-06-02",
  "court": "Gauhati High Court",
  "bench": null,
  "holding": "The extension of the section 73(10) time limit for FY 2018-19 and 2019-20 by Notification No. 56/2023-Central Tax was held ultra vires section 168A, the Government not having shown a force majeure event and the GST Council's prior recommendation being required; the notice and order issued under the extended time were quashed.",
  "paragraph_text": null,
  "source_url": "https://taxguru.in/goods-and-service-tax/guwahati-hc-quashes-gst-notification-56-2023-extensions-held-ultra-vires.html",
  "issue_codes": [
   "PROCEDURE_OBJECTION"
  ],
  "sections": [
   "73(10)",
   "168A"
  ],
  "fy_from": "2018-19",
  "fy_to": "2019-20",
  "status": "in_force",
  "verify_note": "From the taxguru summary (date from its link); bench not stated. Other High Courts (e.g. Telangana) upheld these notifications and the Supreme Court has the question pending (HCC-SEW-MEIL-AAG JV, SLP (C) No. 4240/2025): cite as one view only, and check for a Supreme Court decision first."
 }
]$seed$::jsonb) AS x(kind text, citation text, title text, date date, court text, bench text, holding text,
                    paragraph_text text, source_url text, issue_codes text[], sections text[],
                    fy_from text, fy_to text, status text, verify_note text)
ON CONFLICT (citation) DO NOTHING;
