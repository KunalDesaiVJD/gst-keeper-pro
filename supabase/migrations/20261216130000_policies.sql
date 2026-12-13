-- Policies: the strict / needs-approval / liberal switchboard (roles, duties,
-- approvals and policies, Phase 3; docs/ROLES_DUTIES_CONTRACT.md).
--
-- One place, Settings -> Controls (/controls), holds the rules the firm may
-- loosen or tighten: a firm default, a client group's value, a client's own.
-- gst_policy(key, client) answers client, then group, then firm, then the
-- product default; every default is today's behaviour exactly. A change needs
-- the duty manage_policies and a reason, and is logged (gst_policy_log).
-- Product-locked rules are shown with their risk and are never changed.
--
-- Section 6 wires each policy into the rule that holds it, where that is a
-- clean read point, by rewriting the LIVE definition of the function (as the
-- trusted identity migration does), never by pasting an old copy over later
-- rewrites. A policy whose wiring is not made is recorded enforced = false and
-- shown on the page as "not yet enforced": the switch is kept, it changes
-- nothing yet. "Section 9" of the contract doc lists them.
--
-- Runs after 20261216110000_duties.sql (gst_can / gst_require) and
-- 20261216120000_approvals.sql; when those are not applied, section 0 makes
-- minimal stand-ins (the Firm Admin holds every duty) that the real ones
-- replace. Idempotent: safe to run twice. No UUID literal, no address, no
-- firm name.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Stand-ins for Phase 1 when it is not applied yet
-- ---------------------------------------------------------------------------
DO $stub$
BEGIN
  IF to_regprocedure('public.gst_can(text,uuid)') IS NULL THEN
    EXECUTE $f$
      CREATE FUNCTION public.gst_can(p_duty text, p_client uuid DEFAULT NULL)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $b$
        SELECT public.gst_internal_call()
            OR (COALESCE(public.gst_session_staff_level(), '') = 'firm_admin'
                AND (p_client IS NULL OR public.gst_client_in_scope(p_client)));
      $b$;
    $f$;
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.gst_can(text, uuid) TO anon, authenticated, service_role';
  END IF;
  IF to_regprocedure('public.gst_require(text,uuid)') IS NULL THEN
    EXECUTE $f$
      CREATE FUNCTION public.gst_require(p_duty text, p_client uuid DEFAULT NULL)
      RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $b$
      BEGIN
        IF NOT public.gst_can(p_duty, p_client) THEN
          RAISE EXCEPTION 'You do not have the duty: %', p_duty USING ERRCODE = '42501';
        END IF;
      END;
      $b$;
    $f$;
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.gst_require(text, uuid) TO anon, authenticated, service_role';
  END IF;
END $stub$;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gst_policy_defs (
  key            text PRIMARY KEY,
  module         text NOT NULL,
  label          text NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('mode', 'number', 'choice')),
  allowed        jsonb NOT NULL,
  default_value  jsonb NOT NULL,
  per_client     boolean NOT NULL DEFAULT false,
  locked         boolean NOT NULL DEFAULT false,
  risk           text NOT NULL,
  help           text,
  sort           int NOT NULL DEFAULT 0,
  -- Whether a rule in the database or the app reads this policy now. Set by
  -- section 6 when the wiring is in place; false = shown as not yet enforced.
  enforced       boolean NOT NULL DEFAULT false,
  enforced_where text
);
ALTER TABLE public.gst_policy_defs ADD COLUMN IF NOT EXISTS enforced boolean NOT NULL DEFAULT false;
ALTER TABLE public.gst_policy_defs ADD COLUMN IF NOT EXISTS enforced_where text;

CREATE TABLE IF NOT EXISTS public.gst_client_groups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(btrim(name)) >= 2),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gst_client_groups_name_uq ON public.gst_client_groups (lower(btrim(name)));

-- A client sits in one group at most (so "the group's value" is one value).
CREATE TABLE IF NOT EXISTS public.gst_client_group_members (
  group_id  uuid NOT NULL REFERENCES public.gst_client_groups(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS gst_client_group_members_one_group ON public.gst_client_group_members (client_id);

CREATE TABLE IF NOT EXISTS public.gst_policy_values (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy    text NOT NULL REFERENCES public.gst_policy_defs(key) ON DELETE CASCADE,
  scope     text NOT NULL CHECK (scope IN ('firm', 'group', 'client')),
  scope_id  uuid,
  value     jsonb NOT NULL,
  reason    text NOT NULL,
  set_by    uuid,
  set_by_name text,
  set_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'firm') = (scope_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS gst_policy_values_firm_uq ON public.gst_policy_values (policy) WHERE scope = 'firm';
CREATE UNIQUE INDEX IF NOT EXISTS gst_policy_values_scoped_uq ON public.gst_policy_values (policy, scope, scope_id) WHERE scope <> 'firm';
CREATE INDEX IF NOT EXISTS gst_policy_values_scope_idx ON public.gst_policy_values (scope, scope_id);

-- Every change, append-only. policy is NULL for a client group's own changes.
CREATE TABLE IF NOT EXISTS public.gst_policy_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  policy     text,
  scope      text NOT NULL,
  scope_id   uuid,
  scope_name text,
  old_value  jsonb,
  new_value  jsonb,
  reason     text NOT NULL,
  -- 'controls' (Settings -> Controls), 'screen' (an older screen that writes
  -- the same switch: Edit Client, Sign-in security, Reply Factory -> AI),
  -- 'migration' (carried over when this file was applied).
  source     text NOT NULL DEFAULT 'controls',
  set_by     uuid,
  set_by_name text
);
CREATE INDEX IF NOT EXISTS gst_policy_log_policy_idx ON public.gst_policy_log (policy, at DESC);
CREATE INDEX IF NOT EXISTS gst_policy_log_scope_idx ON public.gst_policy_log (scope, scope_id, at DESC);

-- RLS: staff read; every write goes through the SECURITY DEFINER functions
-- below. A client's own rows only for staff who may reach that client.
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gst_policy_defs', 'gst_client_groups', 'gst_client_group_members', 'gst_policy_values', 'gst_policy_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS gst_staff_read ON public.%I', t);
  END LOOP;
END $rls$;
CREATE POLICY gst_staff_read ON public.gst_policy_defs FOR SELECT TO anon, authenticated
  USING ((select public.gst_is_staff()));
CREATE POLICY gst_staff_read ON public.gst_client_groups FOR SELECT TO anon, authenticated
  USING ((select public.gst_is_staff()));
CREATE POLICY gst_staff_read ON public.gst_client_group_members FOR SELECT TO anon, authenticated
  USING ((select public.gst_is_staff()));
CREATE POLICY gst_staff_read ON public.gst_policy_values FOR SELECT TO anon, authenticated
  USING ((select public.gst_is_staff()) AND (scope <> 'client' OR public.gst_client_in_scope(scope_id)));
CREATE POLICY gst_staff_read ON public.gst_policy_log FOR SELECT TO anon, authenticated
  USING ((select public.gst_is_staff()) AND (scope <> 'client' OR public.gst_client_in_scope(scope_id)));
GRANT USAGE, SELECT ON SEQUENCE public.gst_policy_log_id_seq TO service_role;

-- The allotment and approval guard (section 5 of 20261211100000) on the one
-- new table with client_id.
DO $guard$
DECLARE
  v_pred text := '(client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))'
                 ' AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))';
BEGIN
  IF to_regprocedure('public.gst_actor_hidden_clients()') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS staff_client_scope_guard ON public.gst_client_group_members';
    EXECUTE format('CREATE POLICY staff_client_scope_guard ON public.gst_client_group_members AS RESTRICTIVE FOR ALL TO public USING %s WITH CHECK %s',
                   v_pred, v_pred);
  END IF;
END $guard$;

-- ---------------------------------------------------------------------------
-- 2. The catalogue: 20 policies of the plan (policy 4 is two rows: the
--    tolerance and the untied push) and the product-locked rules
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_policy_defs (key, module, label, kind, allowed, default_value, per_client, locked, risk, help, sort) VALUES
  ('twob_reco_editing', '2B Reconciliation', '2B Reconciliation editing', 'mode',
   '["strict","liberal"]', '"strict"', true, false,
   'Liberal lets a person type ITC straight onto the ledger, past the Import 2B rules that tie each claim to a 2B document.',
   'Strict: the 2B Reconciliation page is read-only and every entry comes from Import 2B. Liberal: the page is editable for that client. The same switch as Edit Client''s Liberal / Strict.', 10),
  ('filing_pull_only', 'Filing Status', 'Filing status from the portal pull only', 'choice',
   '{"values":["strict","approval"],"per":"return_type","items":["GSTR-1","GSTR-3B","GSTR-1 (IFF)","GSTR-3B (Q)","GSTR-6","GSTR-7","CMP-08","ITC-04"]}',
   '{"GSTR-1":"strict","GSTR-3B":"strict","GSTR-1 (IFF)":"approval","GSTR-3B (Q)":"approval","GSTR-6":"approval","GSTR-7":"approval","CMP-08":"approval","ITC-04":"approval"}',
   true, false,
   'A return marked Filed by hand may not be filed at all: the ARN, date and PDF are no longer checked against the portal.',
   'Per return type. Strict: Filed, ARN, date and PDF come only from the extension''s checked pull (a one-off manual upload needs an allowance). Approval: a manual upload is accepted.', 20),
  ('reco_openings_pull_only', 'Reconciliation', 'Suspended / GST Receivable reco openings from the pull only', 'mode',
   '["strict","approval"]', '"approval"', true, false,
   'A typed opening can carry a wrong balance into every later month''s reconciliation and the GSTR-3B push gate.',
   'Strict: openings come only from the extension''s pull; no manual allowance can be given. Approval: as today, a one-off manual entry is accepted once the allowance is given.', 30),
  ('gstr3b_push_tolerance', 'GSTR-3B', 'GSTR-3B push gate tolerance (Rs)', 'number',
   '{"min":0,"max":100,"step":1,"unit":"Rs"}', '10', false, false,
   'A larger tolerance lets a GSTR-3B be pushed while the reconciliation is off by that much on each head.',
   'A difference on a head up to this amount counts as tallied (the Suspended and GST Receivable recos and the push gate).', 40),
  ('gstr3b_push_untied', 'GSTR-3B', 'Pushing a GSTR-3B that does not tally', 'mode',
   '["strict","approval"]', '"strict"', true, false,
   'An untied push files ITC or liability the reconciliation does not support.',
   'Strict: the push gate refuses it. Approval: the push waits for an approver.', 45),
  ('prior_month_books', '2B Reconciliation', 'Changing a filed month''s books', 'mode',
   '["approval","liberal"]', '"approval"', true, false,
   'A filed month changed directly can move ITC already claimed without a second person seeing it.',
   'Approval: as today, a GST Manager changes a filed month''s books through the previewed apply. Liberal: the change applies without a second look.', 50),
  ('reopen_filed_return', 'Filing Status', 'Reopening a filed return', 'mode',
   '["approval"]', '"approval"', false, false,
   'Reopening a filed return lets its working change after the return went to the portal.',
   'A return Filed by mistake is reopened with a reason. Approval: a second person approves the reopening.', 60),
  ('annual_signoff_people', 'Annual Return', 'GSTR-9 / 9C sign-off people', 'choice',
   '{"values":["three","two","one_with_reason"]}', '"three"', true, false,
   'Fewer people signing means a working can be prepared and locked without an independent review.',
   'Three: prepared, verified and reviewed & locked by three different people. Two: the reviewer may also verify. One with a reason: one person may do all three, giving a reason.', 70),
  ('gstr9_portal_override', 'Annual Return', 'Typing over portal figures in GSTR-9', 'mode',
   '["strict","approval"]', '"approval"', true, false,
   'A typed-over portal figure no longer matches what the portal holds; the return can disagree with GSTR-1 / 3B.',
   'Strict: never typed over. Approval: as today, typed over only by the holder of the override right.', 80),
  ('gstr9_hsn_required', 'Annual Return', 'GSTR-9 Table 17 (HSN) compulsory', 'choice',
   '{"values":["always","above","off"],"threshold":"turnover"}', '{"choice":"always"}', true, false,
   'A GSTR-9 without Table 17, or with a Table 17 that does not tie, may be rejected or draw a notice.',
   'Always: Table 17 is filled and ties before Mark prepared, Verify and Lock. Above turnover: only when the year''s aggregate turnover is above the amount (unknown turnover counts as above). Off: not checked.', 90),
  ('gstr9_books_portal_gate', 'Annual Return', 'Books vs portal must tie (GSTR-9)', 'mode',
   '["strict","approval"]', '"strict"', true, false,
   'A GSTR-9 locked with an untied books-vs-portal line can under-report tax or ITC.',
   'Strict: a GSTR-9-only client cannot be verified or locked until every line ties. Approval: an approver may let it through.', 100),
  ('builder_bu_confirmation', 'Builder', 'BU agreement value confirmation before posting', 'mode',
   '["strict","approval"]', '"strict"', true, false,
   'Posting a BU differential on an unconfirmed agreement value can tax the wrong amount.',
   'Strict: as today, the client confirms each unit, or a person with the override right accepts it with a reason. Approval: an approver clears the unit.', 110),
  ('client_approval', 'Clients', 'New client approval', 'choice',
   '{"values":["on","off","off_for_managers"]}', '"on"', false, false,
   'Without approval anyone can add a client the firm has not taken on, and it is worked on at once.',
   'On: a client added by anyone but the approver waits for approval. Off: every new client is approved as it is added. Off for managers: approved at once when the person adding it holds the duty to approve anything.', 120),
  ('notice_link_confidence', 'Notices', 'Notice auto-link confidence (%)', 'number',
   '{"min":80,"max":100,"step":1,"unit":"%"}', '90', false, false,
   'A lower bar links more notices into one case by itself; a wrong link merges two proceedings.',
   'The system links two cases by itself only when at least this sure; weaker links wait in Cases -> Links to check.', 130),
  ('notice_auto_close', 'Notices', 'Notice auto-close rules', 'choice',
   '{"values":["on","off"],"per":"form"}', '{}', true, false,
   'A form switched off stays open until a person closes it; one switched on closes without a person reading it.',
   'Per form (notice_form_rules with a closing reason). A form not listed is On.', 140),
  ('ai_reading_scope', 'Notices', 'AI reading of client documents', 'choice',
   '{"values":["consented","all"]}', '"consented"', false, false,
   'Reading every client sends documents of clients who have not signed the engagement letter to the AI.',
   'Consented only: clients with a consent date. All: every client except those who opted out. The same switch as Reply Factory -> AI -> Clients.', 150),
  ('version_restore', '2B Reconciliation', 'Version restore', 'choice',
   '{"values":["firm_admin","approver","approval"]}', '"firm_admin"', true, false,
   'A restore puts back older figures over the current working.',
   'Who restores a saved version: the Firm Admin, any approver, or anyone with an approval.', 160),
  ('idle_lock_minutes', 'Sign-in', 'Idle lock (minutes)', 'number',
   '{"min":5,"max":60,"step":1,"unit":"minutes"}', '15', false, false,
   'A longer idle lock leaves an unattended screen open to anyone passing.',
   'After this many minutes with no key or click, the screen asks the password again. The same setting as Sign-in security.', 170),
  ('trusted_device_days', 'Sign-in', 'Trusted device (days)', 'number',
   '{"min":0,"max":30,"step":1,"unit":"days"}', '30', false, false,
   'A trusted device skips the authenticator code; a stolen laptop signs in with the password alone.',
   'How long a device that passed the authenticator code may skip it. 0: never trusted.', 180),
  ('client_authenticator', 'Sign-in', 'Authenticator for client logins', 'choice',
   '{"values":["off","on"]}', '"off"', false, false,
   'Off: a client login is protected by its password alone.',
   'On: clients enter an authenticator code at sign-in. The same switch as Sign-in security.', 190),
  ('all_client_exports', 'Reports', 'Exports of all-client reports', 'choice',
   '{"values":["duty","approval"]}', '"duty"', false, false,
   'An all-client export carries every client''s figures out of the app in one file.',
   'Duty: anyone holding the export duty downloads it. Approval: each all-client export waits for an approver.', 200),
  -- Product-locked: shown, never switchable.
  ('locked_one_reclaim', 'Product rules', 'One reclaim per 2B document, and the reclaim evidence guard', 'mode',
   '["strict"]', '"strict"', false, true,
   'Two reclaims on one document claim the same ITC twice.',
   'twob__reclaim_via_check and twob__reclaim_evidence_guard (2B Reconciliation flow, section 15).', 900),
  ('locked_fsi_no_4a3', 'Product rules', 'FSI reverse charge is never 4A(3) ITC', 'mode',
   '["strict"]', '"strict"', false, true,
   'Claiming FSI reverse charge as ITC overstates credit on a blocked supply.',
   'rcmItcBlocked and builderFsiCredit.ts (Builder positions, section 12).', 910),
  ('locked_password_hashes', 'Product rules', 'Password hashes hidden from the app', 'mode',
   '["strict"]', '"strict"', false, true,
   'A readable hash can be cracked offline.',
   'Column grants and a_login_password_guard (Login security, section 9).', 920),
  ('locked_change_log', 'Product rules', 'Change log of every GST working table', 'mode',
   '["strict"]', '"strict"', false, true,
   'Without the log no one can tell who changed a figure.',
   'gst_change_log (append-only; a save whose log fails is not saved).', 930),
  ('locked_sonnet_only', 'Product rules', 'Every AI call is Claude Sonnet at medium effort', 'mode',
   '["strict"]', '"strict"', false, true,
   'Another model or effort changes cost and the quality of every reading and draft.',
   'aiModel.ts, the ai_settings constraint and verify-ai-model.mjs.', 940),
  ('locked_staff_authenticator', 'Product rules', 'Authenticator code for staff', 'mode',
   '["strict"]', '"strict"', false, true,
   'A staff login with a password alone opens every client''s data.',
   'auth-session: every staff sign-in asks the code (a trusted device aside).', 950)
ON CONFLICT (key) DO UPDATE SET
  module = excluded.module, label = excluded.label, kind = excluded.kind, allowed = excluded.allowed,
  default_value = excluded.default_value, per_client = excluded.per_client, locked = excluded.locked,
  risk = excluded.risk, help = excluded.help, sort = excluded.sort;

-- Locked rules are held by the product itself.
UPDATE public.gst_policy_defs SET enforced = true, enforced_where = help WHERE locked;

-- ---------------------------------------------------------------------------
-- 3. Reading a policy
-- ---------------------------------------------------------------------------
-- client, then the client's group, then firm, then the default.
CREATE OR REPLACE FUNCTION public.gst_policy(p_key text, p_client uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT v.value FROM public.gst_policy_values v
      WHERE p_client IS NOT NULL AND v.policy = p_key AND v.scope = 'client' AND v.scope_id = p_client
        AND EXISTS (SELECT 1 FROM public.gst_policy_defs d WHERE d.key = p_key AND d.per_client AND NOT d.locked)),
    (SELECT v.value FROM public.gst_policy_values v
       JOIN public.gst_client_group_members m ON m.group_id = v.scope_id
      WHERE p_client IS NOT NULL AND v.policy = p_key AND v.scope = 'group' AND m.client_id = p_client
        AND EXISTS (SELECT 1 FROM public.gst_policy_defs d WHERE d.key = p_key AND d.per_client AND NOT d.locked)
      LIMIT 1),
    (SELECT v.value FROM public.gst_policy_values v
      WHERE v.policy = p_key AND v.scope = 'firm'
        AND EXISTS (SELECT 1 FROM public.gst_policy_defs d WHERE d.key = p_key AND NOT d.locked)),
    (SELECT d.default_value FROM public.gst_policy_defs d WHERE d.key = p_key));
$$;

-- 'strict' | 'approval' | 'liberal' (or a choice's value) for a scalar policy;
-- for an object value, its "choice" or "mode" member.
CREATE OR REPLACE FUNCTION public.gst_policy_mode(p_key text, p_client uuid DEFAULT NULL)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE jsonb_typeof(v)
           WHEN 'string' THEN v #>> '{}'
           WHEN 'object' THEN COALESCE(v ->> 'choice', v ->> 'mode')
           ELSE v #>> '{}'
         END
    FROM (SELECT public.gst_policy(p_key, p_client) AS v) x;
$$;

-- A number policy, with the caller's fallback when unset or not a number.
CREATE OR REPLACE FUNCTION public.gst_policy_number(p_key text, p_client uuid, p_fallback numeric)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'number' THEN (v #>> '{}')::numeric ELSE p_fallback END
    FROM (SELECT public.gst_policy(p_key, p_client) AS v) x;
$$;

-- One item of a per-item map ("per": form / return type): its value, else the
-- caller's fallback.
CREATE OR REPLACE FUNCTION public.gst_policy_item(p_key text, p_item text, p_client uuid, p_fallback text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(CASE WHEN jsonb_typeof(v) = 'object' THEN v ->> p_item END, p_fallback)
    FROM (SELECT public.gst_policy(p_key, p_client) AS v) x;
$$;

CREATE OR REPLACE FUNCTION public.gst_policy_can_manage()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT COALESCE(public.gst_can('manage_policies'), false); $$;

REVOKE ALL ON FUNCTION public.gst_policy(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gst_policy_mode(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gst_policy_number(text, uuid, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gst_policy_item(text, text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gst_policy_can_manage() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_policy(text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gst_policy_mode(text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gst_policy_number(text, uuid, numeric) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gst_policy_item(text, text, uuid, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gst_policy_can_manage() TO anon, authenticated, service_role;

-- Is a value one the policy allows? NULL = yes, else why not.
CREATE OR REPLACE FUNCTION public.gst_policy_value_problem(p_def public.gst_policy_defs, p_value jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  a jsonb := p_def.allowed;
  vals jsonb;
  k text;
  x jsonb;
  n numeric;
BEGIN
  IF p_value IS NULL THEN
    RETURN 'No value given.';
  END IF;
  IF p_def.kind = 'mode' THEN
    IF jsonb_typeof(p_value) <> 'string' OR NOT (a ? (p_value #>> '{}')) THEN
      RETURN 'Choose one of ' || a::text || '.';
    END IF;
    RETURN NULL;
  END IF;
  IF p_def.kind = 'number' THEN
    IF jsonb_typeof(p_value) <> 'number' THEN
      RETURN 'Give a number.';
    END IF;
    n := (p_value #>> '{}')::numeric;
    IF n < (a ->> 'min')::numeric OR n > (a ->> 'max')::numeric THEN
      RETURN format('Give a number from %s to %s.', a ->> 'min', a ->> 'max');
    END IF;
    IF n <> trunc(n) THEN
      RETURN 'Give a whole number.';
    END IF;
    RETURN NULL;
  END IF;
  -- choice
  vals := COALESCE(a -> 'values', '[]'::jsonb);
  IF a ? 'per' THEN
    IF jsonb_typeof(p_value) <> 'object' THEN
      RETURN 'Give a value per item.';
    END IF;
    FOR k, x IN SELECT * FROM jsonb_each(p_value) LOOP
      IF jsonb_typeof(x) <> 'string' OR NOT (vals ? (x #>> '{}')) THEN
        RETURN format('%s: choose one of %s.', k, vals::text);
      END IF;
      IF a ? 'items' AND NOT ((a -> 'items') ? k) THEN
        RETURN format('%s is not one of %s.', k, (a -> 'items')::text);
      END IF;
    END LOOP;
    RETURN NULL;
  END IF;
  IF a ? 'threshold' THEN
    IF jsonb_typeof(p_value) <> 'object' OR NOT (vals ? COALESCE(p_value ->> 'choice', '')) THEN
      RETURN 'Choose one of ' || vals::text || '.';
    END IF;
    IF p_value ->> 'choice' = 'above'
       AND (jsonb_typeof(p_value -> (a ->> 'threshold')) <> 'number' OR (p_value ->> (a ->> 'threshold'))::numeric <= 0) THEN
      RETURN 'Give the ' || (a ->> 'threshold') || ' above which it applies.';
    END IF;
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_value) <> 'string' OR NOT (vals ? (p_value #>> '{}')) THEN
    RETURN 'Choose one of ' || vals::text || '.';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_value_problem(public.gst_policy_defs, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.gst_policy_actor_name(p_user uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NULLIF(btrim(COALESCE(p.first_name, '')), '')
    FROM public.profiles p WHERE p.user_id = p_user LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_actor_name(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Mirrors: older switches that hold the same rule. A policy change writes
--    them (gst_policy_apply); a change on the older screen writes the policy
--    (the triggers of section 6). gst.policy_sync stops the round trip; it is a
--    setting only database code can make (no API call sets it).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_policy_apply(p_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor uuid := public.gst_session_user_id();
  v_name  text := public.gst_policy_actor_name(public.gst_session_user_id());
  v_prev  text := current_setting('gst.policy_sync', true);
BEGIN
  PERFORM set_config('gst.policy_sync', 'on', true);
  IF p_key = 'twob_reco_editing' THEN
    UPDATE public.clients c
       SET liberal_2b_reconciliation = x.lib,
           liberal_changed_at = clock_timestamp(),
           liberal_changed_by = v_actor,
           liberal_changed_by_name = COALESCE(v_name, 'Controls')
      FROM (SELECT c2.id, public.gst_policy_mode('twob_reco_editing', c2.id) = 'liberal' AS lib
              FROM public.clients c2) x
     WHERE x.id = c.id AND c.liberal_2b_reconciliation IS DISTINCT FROM x.lib;
  ELSIF p_key = 'idle_lock_minutes' AND to_regclass('public.auth_security_settings') IS NOT NULL THEN
    UPDATE public.auth_security_settings
       SET idle_lock_minutes = public.gst_policy_number('idle_lock_minutes', NULL, 15)::int,
           updated_at = now(), updated_by = v_actor
     WHERE id = 1 AND idle_lock_minutes IS DISTINCT FROM public.gst_policy_number('idle_lock_minutes', NULL, 15)::int;
  ELSIF p_key = 'client_authenticator' AND to_regclass('public.auth_security_settings') IS NOT NULL THEN
    UPDATE public.auth_security_settings
       SET client_totp_required = (public.gst_policy_mode('client_authenticator', NULL) = 'on'),
           updated_at = now(), updated_by = v_actor
     WHERE id = 1 AND client_totp_required IS DISTINCT FROM (public.gst_policy_mode('client_authenticator', NULL) = 'on');
  ELSIF p_key = 'ai_reading_scope' AND to_regclass('public.ai_settings') IS NOT NULL THEN
    UPDATE public.ai_settings
       SET consent_scope = CASE WHEN public.gst_policy_mode('ai_reading_scope', NULL) = 'all' THEN 'all_clients' ELSE 'consented' END,
           updated_by_name = COALESCE(v_name, 'Controls')
     WHERE consent_scope IS DISTINCT FROM
           CASE WHEN public.gst_policy_mode('ai_reading_scope', NULL) = 'all' THEN 'all_clients' ELSE 'consented' END;
  END IF;
  PERFORM set_config('gst.policy_sync', COALESCE(v_prev, ''), true);
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_apply(text) FROM PUBLIC, anon, authenticated;

-- Writes one value and its log row (no duty check: callers check).
CREATE OR REPLACE FUNCTION public.gst_policy_write(
  p_key text, p_scope text, p_scope_id uuid, p_value jsonb, p_reason text, p_source text, p_actor uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old  public.gst_policy_values;
  v_name text := public.gst_policy_actor_name(p_actor);
  v_scope_name text;
BEGIN
  IF p_scope = 'firm' THEN
    SELECT * INTO v_old FROM public.gst_policy_values WHERE policy = p_key AND scope = 'firm' FOR UPDATE;
  ELSE
    SELECT * INTO v_old FROM public.gst_policy_values WHERE policy = p_key AND scope = p_scope AND scope_id = p_scope_id FOR UPDATE;
  END IF;
  IF p_value IS NULL THEN
    IF v_old.id IS NULL THEN
      RETURN;
    END IF;
    DELETE FROM public.gst_policy_values WHERE id = v_old.id;
  ELSIF v_old.id IS NOT NULL THEN
    IF v_old.value = p_value THEN
      RETURN;
    END IF;
    UPDATE public.gst_policy_values
       SET value = p_value, reason = p_reason, set_by = p_actor, set_by_name = v_name, set_at = now()
     WHERE id = v_old.id;
  ELSE
    INSERT INTO public.gst_policy_values (policy, scope, scope_id, value, reason, set_by, set_by_name)
    VALUES (p_key, p_scope, CASE WHEN p_scope = 'firm' THEN NULL ELSE p_scope_id END, p_value, p_reason, p_actor, v_name);
  END IF;
  v_scope_name := CASE p_scope
    WHEN 'client' THEN (SELECT c.name FROM public.clients c WHERE c.id = p_scope_id)
    WHEN 'group'  THEN (SELECT g.name FROM public.gst_client_groups g WHERE g.id = p_scope_id)
    ELSE 'Firm default' END;
  INSERT INTO public.gst_policy_log (policy, scope, scope_id, scope_name, old_value, new_value, reason, source, set_by, set_by_name)
  VALUES (p_key, p_scope, CASE WHEN p_scope = 'firm' THEN NULL ELSE p_scope_id END, v_scope_name,
          v_old.value, p_value, p_reason, p_source, p_actor, v_name);
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_write(text, text, uuid, jsonb, text, text, uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Changing a policy or a client group (the duty manage_policies, a reason)
-- ---------------------------------------------------------------------------
-- p_value NULL on a group or client takes its own value off (it follows the
-- group / firm again). The firm default cannot be cleared, only changed.
CREATE OR REPLACE FUNCTION public.gst_policy_set(
  p_key text, p_scope text, p_scope_id uuid, p_value jsonb, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  d public.gst_policy_defs;
  v_problem text;
  v_actor uuid := public.gst_session_user_id();
BEGIN
  PERFORM public.gst_require('manage_policies');
  SELECT * INTO d FROM public.gst_policy_defs WHERE key = p_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown control: %', p_key USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF d.locked THEN
    RAISE EXCEPTION '"%" is a product rule and cannot be changed.', d.label USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_scope NOT IN ('firm', 'group', 'client') THEN
    RAISE EXCEPTION 'Scope must be firm, group or client.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_scope <> 'firm' AND NOT d.per_client THEN
    RAISE EXCEPTION '"%" is set for the whole firm only.', d.label USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_scope = 'firm' AND p_value IS NULL THEN
    RAISE EXCEPTION 'The firm default cannot be cleared; choose a value.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_scope = 'client' THEN
    IF p_scope_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients WHERE id = p_scope_id) THEN
      RAISE EXCEPTION 'Client not found.' USING ERRCODE = 'no_data_found';
    END IF;
    IF NOT public.gst_client_in_scope(p_scope_id) THEN
      RAISE EXCEPTION 'You cannot reach this client.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF p_scope = 'group' THEN
    IF p_scope_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.gst_client_groups WHERE id = p_scope_id) THEN
      RAISE EXCEPTION 'Client group not found.' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason of at least 5 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_value IS NOT NULL THEN
    v_problem := public.gst_policy_value_problem(d, p_value);
    IF v_problem IS NOT NULL THEN
      RAISE EXCEPTION '%: %', d.label, v_problem USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  PERFORM public.gst_policy_write(p_key, p_scope, CASE WHEN p_scope = 'firm' THEN NULL ELSE p_scope_id END,
                                  p_value, btrim(p_reason), 'controls', v_actor);
  PERFORM public.gst_policy_apply(p_key);
  RETURN public.gst_policy(p_key, CASE WHEN p_scope = 'client' THEN p_scope_id END);
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_set(text, text, uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_policy_set(text, text, uuid, jsonb, text) TO anon, authenticated;

-- Create (p_id NULL) or change a client group: its name and members. A client
-- moved here leaves its earlier group. Returns the group's id.
CREATE OR REPLACE FUNCTION public.gst_client_group_save(p_id uuid, p_name text, p_client_ids uuid[], p_reason text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := p_id;
  v_actor uuid := public.gst_session_user_id();
  v_before uuid[];
  v_key text;
BEGIN
  PERFORM public.gst_require('manage_policies');
  IF length(btrim(COALESCE(p_name, ''))) < 2 THEN
    RAISE EXCEPTION 'Give the group a name.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason of at least 5 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(COALESCE(p_client_ids, '{}'::uuid[])) c(id)
              WHERE NOT public.gst_client_in_scope(c.id)) THEN
    RAISE EXCEPTION 'A client in the list is not one you can reach.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.gst_client_groups (name, created_by) VALUES (btrim(p_name), v_actor) RETURNING id INTO v_id;
  ELSE
    UPDATE public.gst_client_groups SET name = btrim(p_name) WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Client group not found.' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  SELECT COALESCE(array_agg(client_id ORDER BY client_id), '{}') INTO v_before
    FROM public.gst_client_group_members WHERE group_id = v_id;
  DELETE FROM public.gst_client_group_members
   WHERE group_id = v_id AND NOT (client_id = ANY (COALESCE(p_client_ids, '{}'::uuid[])));
  DELETE FROM public.gst_client_group_members
   WHERE client_id = ANY (COALESCE(p_client_ids, '{}'::uuid[])) AND group_id <> v_id;
  INSERT INTO public.gst_client_group_members (group_id, client_id)
  SELECT v_id, c.id FROM public.clients c WHERE c.id = ANY (COALESCE(p_client_ids, '{}'::uuid[]))
  ON CONFLICT DO NOTHING;
  INSERT INTO public.gst_policy_log (policy, scope, scope_id, scope_name, old_value, new_value, reason, source, set_by, set_by_name)
  VALUES (NULL, 'group', v_id, btrim(p_name), to_jsonb(v_before),
          to_jsonb(ARRAY(SELECT client_id FROM public.gst_client_group_members WHERE group_id = v_id ORDER BY client_id)),
          btrim(p_reason), 'controls', v_actor, public.gst_policy_actor_name(v_actor));
  -- Mirrors follow the new membership.
  FOR v_key IN SELECT DISTINCT policy FROM public.gst_policy_values WHERE scope = 'group' LOOP
    PERFORM public.gst_policy_apply(v_key);
  END LOOP;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_client_group_save(uuid, text, uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_client_group_save(uuid, text, uuid[], text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.gst_client_group_delete(p_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  g public.gst_client_groups;
  v_actor uuid := public.gst_session_user_id();
  v_keys text[];
  v_key text;
BEGIN
  PERFORM public.gst_require('manage_policies');
  IF length(btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Give a reason of at least 5 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO g FROM public.gst_client_groups WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client group not found.' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT array_agg(DISTINCT policy) INTO v_keys FROM public.gst_policy_values WHERE scope = 'group' AND scope_id = p_id;
  DELETE FROM public.gst_policy_values WHERE scope = 'group' AND scope_id = p_id;
  DELETE FROM public.gst_client_groups WHERE id = p_id;
  INSERT INTO public.gst_policy_log (policy, scope, scope_id, scope_name, old_value, new_value, reason, source, set_by, set_by_name)
  VALUES (NULL, 'group', p_id, g.name, to_jsonb(g.name), NULL, btrim(p_reason), 'controls', v_actor, public.gst_policy_actor_name(v_actor));
  FOREACH v_key IN ARRAY COALESCE(v_keys, '{}'::text[]) LOOP
    PERFORM public.gst_policy_apply(v_key);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_client_group_delete(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_client_group_delete(uuid, text) TO anon, authenticated;

-- A deleted client's own values go with it.
CREATE OR REPLACE FUNCTION public.gst_policy_client_gone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.gst_policy_values WHERE scope = 'client' AND scope_id = OLD.id;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_client_gone() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS gst_policy_client_gone ON public.clients;
CREATE TRIGGER gst_policy_client_gone AFTER DELETE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.gst_policy_client_gone();

-- ---------------------------------------------------------------------------
-- 6. Wiring: each policy into the rule that holds it. Every block marks its
--    policy enforced only when its wiring is in place.
-- ---------------------------------------------------------------------------

-- 6.1 2B Reconciliation editing <-> clients.liberal_2b_reconciliation.
--     The column stays (every page and function reads it); the policy is the
--     source, and a switch made on Edit Client / the Clients page becomes the
--     client's own value.
CREATE OR REPLACE FUNCTION public.gst_policy_from_liberal_column()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('gst.policy_sync', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- A new client follows the firm default unless it was added as Liberal
    -- while the firm is Strict (then that is its own value).
    IF NEW.liberal_2b_reconciliation AND public.gst_policy_mode('twob_reco_editing', NULL) <> 'liberal' THEN
      PERFORM public.gst_policy_write('twob_reco_editing', 'client', NEW.id, '"liberal"'::jsonb,
                                      'Added as Liberal', 'screen', public.gst_verified_actor());
    END IF;
    RETURN NULL;
  END IF;
  IF NEW.liberal_2b_reconciliation IS DISTINCT FROM OLD.liberal_2b_reconciliation THEN
    PERFORM public.gst_policy_write('twob_reco_editing', 'client', NEW.id,
                                    to_jsonb(CASE WHEN NEW.liberal_2b_reconciliation THEN 'liberal' ELSE 'strict' END),
                                    'Switched on Edit Client / the Clients page', 'screen', public.gst_verified_actor());
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_from_liberal_column() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS z_gst_policy_from_liberal ON public.clients;
CREATE TRIGGER z_gst_policy_from_liberal AFTER INSERT OR UPDATE OF liberal_2b_reconciliation ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.gst_policy_from_liberal_column();

-- A new client takes the firm default (Strict unless the firm chose Liberal).
CREATE OR REPLACE FUNCTION public.gst_policy_liberal_on_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.gst_policy_mode('twob_reco_editing', NULL) = 'liberal' THEN
    NEW.liberal_2b_reconciliation := true;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_liberal_on_insert() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS a_gst_policy_liberal_on_insert ON public.clients;
CREATE TRIGGER a_gst_policy_liberal_on_insert BEFORE INSERT ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.gst_policy_liberal_on_insert();

-- The Strict / Liberal guard (trusted identity 5e) lets the policy's own sync
-- through: whoever holds manage_policies changes it on Controls.
DO $w$
DECLARE
  r record;
  v_def text;
  v_new text;
BEGIN
  FOR r IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname = 'clients_liberal_switch_guard' AND p.prosrc NOT LIKE '%gst.policy_sync%' LOOP
    v_def := pg_get_functiondef(r.oid);
    v_new := regexp_replace(v_def, 'IF\s+NEW\.liberal_2b_reconciliation\s+IS\s+DISTINCT\s+FROM\s+OLD\.liberal_2b_reconciliation',
                            'IF NEW.liberal_2b_reconciliation IS DISTINCT FROM OLD.liberal_2b_reconciliation AND COALESCE(current_setting(''gst.policy_sync'', true), '''') <> ''on''', 'i');
    IF v_new <> v_def THEN
      EXECUTE v_new;
    ELSE
      RAISE NOTICE 'policies: clients_liberal_switch_guard has another shape; Controls changes of 2B editing need a Firm Admin or GST Manager level';
    END IF;
  END LOOP;
END $w$;

-- Carried over: each client already Liberal keeps it as its own value.
INSERT INTO public.gst_policy_values (policy, scope, scope_id, value, reason, set_by, set_by_name)
SELECT 'twob_reco_editing', 'client', c.id, '"liberal"'::jsonb, 'Liberal before Controls existed', c.liberal_changed_by, c.liberal_changed_by_name
  FROM public.clients c
 WHERE c.liberal_2b_reconciliation
   AND NOT EXISTS (SELECT 1 FROM public.gst_policy_values v
                    WHERE v.policy = 'twob_reco_editing' AND v.scope = 'client' AND v.scope_id = c.id);
UPDATE public.gst_policy_defs SET enforced = true,
  enforced_where = 'clients.liberal_2b_reconciliation, kept in step both ways (gst_policy_apply, trigger z_gst_policy_from_liberal); read by TwoBReconciliationPage and the 2B functions as before'
 WHERE key = 'twob_reco_editing';

-- 6.2 Reco openings: Strict refuses a manual allowance for a reco opening.
CREATE OR REPLACE FUNCTION public.gst_policy_manual_source_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.scope LIKE 'reco:%' AND public.gst_policy_mode('reco_openings_pull_only', NEW.client_id) = 'strict' THEN
    RAISE EXCEPTION 'This client''s reco openings come from the portal pull only (Settings -> Controls); a manual entry cannot be allowed.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_manual_source_check() FROM PUBLIC, anon, authenticated;
DO $w$
BEGIN
  IF to_regclass('public.manual_source_allowances') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS trg_manual_source_policy ON public.manual_source_allowances';
    EXECUTE 'CREATE TRIGGER trg_manual_source_policy BEFORE INSERT ON public.manual_source_allowances
               FOR EACH ROW EXECUTE FUNCTION public.gst_policy_manual_source_check()';
    UPDATE public.gst_policy_defs SET enforced = true,
      enforced_where = 'Strict: trigger trg_manual_source_policy refuses a reco: allowance (manual_source_allow). Approval keeps today''s one-off allowance; it is not yet routed through approval_request'
     WHERE key = 'reco_openings_pull_only';
  END IF;
END $w$;

-- 6.3 GSTR-3B push gate tolerance: reco_tol (the database's copy of the
--     recos' Rs 10) reads the policy; the app's push check reads it too
--     (src/lib/policies.ts, pushTolerance()). Only 20261021120000 defines it.
CREATE OR REPLACE FUNCTION public.reco_tol(x numeric)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = public
AS $$ SELECT CASE WHEN abs(x) <= public.gst_policy_number('gstr3b_push_tolerance', NULL, 10) THEN 0 ELSE x END $$;
UPDATE public.gst_policy_defs SET enforced = true,
  enforced_where = 'reco_tol() in gstr3b_push_gate and the reco functions; suspendedRecoCalc.ts / gstReceivableRecoCalc.ts (the push check) through pushTolerance()'
 WHERE key = 'gstr3b_push_tolerance';

-- 6.4 GSTR-9 Table 17 (HSN): one function says whether it is required; the
--     check itself (annual_return_hsn_problem, read by Mark prepared, Verify
--     and Lock) answers nothing when it is not. The live check is kept as
--     annual_return_hsn_problem_core and wrapped.
CREATE OR REPLACE FUNCTION public.gst_hsn_required(p_client_id uuid, p_financial_year text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v jsonb := public.gst_policy('gstr9_hsn_required', p_client_id);
  v_choice text := CASE WHEN jsonb_typeof(v) = 'object' THEN v ->> 'choice' ELSE v #>> '{}' END;
  v_limit numeric;
  v_turnover numeric;
BEGIN
  IF v_choice = 'off' THEN
    RETURN false;
  END IF;
  IF v_choice = 'above' THEN
    v_limit := CASE WHEN jsonb_typeof(v -> 'turnover') = 'number' THEN (v ->> 'turnover')::numeric END;
    IF v_limit IS NULL THEN
      RETURN true;
    END IF;
    IF to_regclass('public.client_annual_turnover') IS NOT NULL THEN
      SELECT t.aggregate_turnover INTO v_turnover FROM public.client_annual_turnover t
       WHERE t.client_id = p_client_id AND t.financial_year = p_financial_year;
    END IF;
    -- Unknown turnover counts as above: the check is asked rather than skipped.
    RETURN v_turnover IS NULL OR v_turnover > v_limit;
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_hsn_required(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.gst_hsn_required(uuid, text) TO anon, authenticated, service_role;

DO $w$
DECLARE
  v_src text;
BEGIN
  IF to_regprocedure('public.annual_return_hsn_problem(uuid,text)') IS NULL THEN
    RAISE NOTICE 'policies: annual_return_hsn_problem is missing; Table 17 policy not wired';
    RETURN;
  END IF;
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = to_regprocedure('public.annual_return_hsn_problem(uuid,text)');
  IF v_src NOT LIKE '%annual_return_hsn_problem_core%' THEN
    -- The live check (whatever migration last wrote it) becomes the core.
    IF to_regprocedure('public.annual_return_hsn_problem_core(uuid,text)') IS NOT NULL THEN
      EXECUTE 'DROP FUNCTION public.annual_return_hsn_problem_core(uuid, text)';
    END IF;
    EXECUTE 'ALTER FUNCTION public.annual_return_hsn_problem(uuid, text) RENAME TO annual_return_hsn_problem_core';
  END IF;
  EXECUTE $f$
    CREATE OR REPLACE FUNCTION public.annual_return_hsn_problem(p_client_id uuid, p_financial_year text)
    RETURNS text
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = public
    AS $b$
    BEGIN
      -- Table 17 compulsory or not: Settings -> Controls (gstr9_hsn_required).
      IF NOT public.gst_hsn_required(p_client_id, p_financial_year) THEN
        RETURN NULL;
      END IF;
      RETURN public.annual_return_hsn_problem_core(p_client_id, p_financial_year);
    END;
    $b$;
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.annual_return_hsn_problem(uuid, text) FROM PUBLIC';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.annual_return_hsn_problem(uuid, text) TO anon, authenticated';
  EXECUTE 'REVOKE ALL ON FUNCTION public.annual_return_hsn_problem_core(uuid, text) FROM PUBLIC, anon, authenticated';
  UPDATE public.gst_policy_defs SET enforced = true,
    enforced_where = 'annual_return_hsn_problem (Mark prepared, Verify, Lock) through gst_hsn_required(); the app''s self-check and stampHsn through useHsnRequired()'
   WHERE key = 'gstr9_hsn_required';
END $w$;

-- 6.5 New client approval: the insert trigger's last word. Rewritten on the
--     live definition (Phase 1 may have changed who approves), before its
--     final RETURN NEW.
DO $w$
DECLARE
  r record;
  v_def text;
  v_new text;
  v_block text := $blk$
  -- New client approval (Settings -> Controls, client_approval): Off approves
  -- every new client as it is added; Off for managers, when the person adding
  -- it holds the duty to approve anything.
  IF NEW.approval_status = 'pending'
     AND (public.gst_policy_mode('client_approval', NULL) = 'off'
          OR (public.gst_policy_mode('client_approval', NULL) = 'off_for_managers' AND public.gst_can('approve_any'))) THEN
    NEW.approval_status := 'approved';
    NEW.approval_decided_by := NEW.approval_requested_by;
    NEW.approval_decided_by_name := NEW.approval_requested_by_name;
    NEW.approval_decided_at := now();
  END IF;
  $blk$;
BEGIN
  SELECT p.oid INTO r FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'clients_approval_on_insert';
  IF r.oid IS NULL THEN
    RAISE NOTICE 'policies: clients_approval_on_insert is missing; client approval policy not wired';
    RETURN;
  END IF;
  v_def := pg_get_functiondef(r.oid);
  IF v_def LIKE '%client_approval''%' AND v_def LIKE '%gst_policy_mode%' THEN
    v_new := v_def;  -- already wired
  ELSE
    v_new := regexp_replace(v_def, '(RETURN\s+NEW;\s*END;?\s*\$function\$\s*)$', v_block || E'\n  \\1', 'i');
    IF v_new <> v_def THEN
      EXECUTE v_new;
    END IF;
  END IF;
  IF v_new <> v_def OR v_def LIKE '%gst_policy_mode%' THEN
    UPDATE public.gst_policy_defs SET enforced = true,
      enforced_where = 'clients_approval_on_insert (BEFORE INSERT on clients) reads it after deciding pending'
     WHERE key = 'client_approval';
  ELSE
    RAISE NOTICE 'policies: clients_approval_on_insert has another shape; client approval policy not wired';
  END IF;
END $w$;

-- 6.6 Notice auto-link confidence: the gate's bar (only 20261025100000
--     defines notice_case_link_min_confidence; the gate reads it).
CREATE OR REPLACE FUNCTION public.notice_case_link_min_confidence()
RETURNS int
LANGUAGE sql
STABLE
SET search_path = public
AS $$ SELECT COALESCE(public.gst_policy_number('notice_link_confidence', NULL, 90), 90)::int $$;
GRANT EXECUTE ON FUNCTION public.notice_case_link_min_confidence() TO anon, authenticated, service_role;
UPDATE public.gst_policy_defs SET enforced = true,
  enforced_where = 'notice_case_link_min_confidence(), read by the gate trigger notice_case_links_gate'
 WHERE key = 'notice_link_confidence';

-- 6.7 Notice auto-close per form: the closing sweep's part 3 (by form rule).
DO $w$
DECLARE
  r record;
  v_def text;
  v_new text;
  v_done int := 0;
BEGIN
  FOR r IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'notices_sweep' LOOP
    v_def := pg_get_functiondef(r.oid);
    IF v_def LIKE '%''notice_auto_close''%' THEN
      v_done := v_done + 1;
      CONTINUE;
    END IF;
    v_new := replace(v_def, 'fr.auto_close_reason IS NOT NULL',
                     'fr.auto_close_reason IS NOT NULL AND public.gst_policy_item(''notice_auto_close'', fr.form_code, n.client_id, ''on'') = ''on''');
    IF v_new <> v_def THEN
      EXECUTE v_new;
      v_done := v_done + 1;
    END IF;
  END LOOP;
  IF v_done > 0 THEN
    UPDATE public.gst_policy_defs SET enforced = true,
      enforced_where = 'notices_sweep part 3 (closing by form rule)'
     WHERE key = 'notice_auto_close';
  ELSE
    RAISE NOTICE 'policies: notices_sweep has another shape; auto-close policy not wired';
  END IF;
END $w$;

-- 6.8 AI reading scope <-> ai_settings.consent_scope (read by the AI queue).
CREATE OR REPLACE FUNCTION public.gst_policy_from_ai_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('gst.policy_sync', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  IF NEW.consent_scope IS DISTINCT FROM OLD.consent_scope THEN
    PERFORM public.gst_policy_write('ai_reading_scope', 'firm', NULL,
                                    to_jsonb(CASE WHEN NEW.consent_scope = 'all_clients' THEN 'all' ELSE 'consented' END),
                                    'Changed on Reply Factory -> AI', 'screen', public.gst_verified_actor());
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_from_ai_settings() FROM PUBLIC, anon, authenticated;
DO $w$
DECLARE v_scope text;
BEGIN
  IF to_regclass('public.ai_settings') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE 'DROP TRIGGER IF EXISTS z_gst_policy_from_ai_settings ON public.ai_settings';
  EXECUTE 'CREATE TRIGGER z_gst_policy_from_ai_settings AFTER UPDATE OF consent_scope ON public.ai_settings
             FOR EACH ROW EXECUTE FUNCTION public.gst_policy_from_ai_settings()';
  SELECT consent_scope INTO v_scope FROM public.ai_settings LIMIT 1;
  IF v_scope = 'all_clients' AND NOT EXISTS (SELECT 1 FROM public.gst_policy_values WHERE policy = 'ai_reading_scope' AND scope = 'firm') THEN
    PERFORM public.gst_policy_write('ai_reading_scope', 'firm', NULL, '"all"'::jsonb,
                                    'Carried over from Reply Factory -> AI', 'migration', NULL);
  END IF;
  UPDATE public.gst_policy_defs SET enforced = true,
    enforced_where = 'ai_settings.consent_scope, kept in step both ways; read by the AI reading queue'
   WHERE key = 'ai_reading_scope';
END $w$;

-- 6.9 Idle lock minutes and client authenticator <-> auth_security_settings
--     (read by IdleLock / idleLockMinutes() and the Edge Function auth-session).
CREATE OR REPLACE FUNCTION public.gst_policy_from_auth_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('gst.policy_sync', true), '') = 'on' THEN
    RETURN NULL;
  END IF;
  IF NEW.idle_lock_minutes IS DISTINCT FROM OLD.idle_lock_minutes AND NEW.idle_lock_minutes BETWEEN 5 AND 60 THEN
    PERFORM public.gst_policy_write('idle_lock_minutes', 'firm', NULL, to_jsonb(NEW.idle_lock_minutes),
                                    'Changed on Sign-in security', 'screen', COALESCE(NEW.updated_by, public.gst_verified_actor()));
  END IF;
  IF NEW.client_totp_required IS DISTINCT FROM OLD.client_totp_required THEN
    PERFORM public.gst_policy_write('client_authenticator', 'firm', NULL,
                                    to_jsonb(CASE WHEN NEW.client_totp_required THEN 'on' ELSE 'off' END),
                                    'Changed on Sign-in security', 'screen', COALESCE(NEW.updated_by, public.gst_verified_actor()));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.gst_policy_from_auth_settings() FROM PUBLIC, anon, authenticated;
DO $w$
DECLARE s record;
BEGIN
  IF to_regclass('public.auth_security_settings') IS NULL THEN
    RETURN;
  END IF;
  EXECUTE 'DROP TRIGGER IF EXISTS z_gst_policy_from_auth_settings ON public.auth_security_settings';
  EXECUTE 'CREATE TRIGGER z_gst_policy_from_auth_settings AFTER UPDATE ON public.auth_security_settings
             FOR EACH ROW EXECUTE FUNCTION public.gst_policy_from_auth_settings()';
  SELECT * INTO s FROM public.auth_security_settings WHERE id = 1;
  IF s.idle_lock_minutes IS NOT NULL AND s.idle_lock_minutes <> 15 AND s.idle_lock_minutes BETWEEN 5 AND 60
     AND NOT EXISTS (SELECT 1 FROM public.gst_policy_values WHERE policy = 'idle_lock_minutes' AND scope = 'firm') THEN
    PERFORM public.gst_policy_write('idle_lock_minutes', 'firm', NULL, to_jsonb(s.idle_lock_minutes),
                                    'Carried over from Sign-in security', 'migration', NULL);
  END IF;
  IF s.client_totp_required AND NOT EXISTS (SELECT 1 FROM public.gst_policy_values WHERE policy = 'client_authenticator' AND scope = 'firm') THEN
    PERFORM public.gst_policy_write('client_authenticator', 'firm', NULL, '"on"'::jsonb,
                                    'Carried over from Sign-in security', 'migration', NULL);
  END IF;
  UPDATE public.gst_policy_defs SET enforced = true,
    enforced_where = 'auth_security_settings.idle_lock_minutes, kept in step both ways; read by IdleLock (idleLockMinutes())'
   WHERE key = 'idle_lock_minutes';
  UPDATE public.gst_policy_defs SET enforced = true,
    enforced_where = 'auth_security_settings.client_totp_required, kept in step both ways; read by the Edge Function auth-session'
   WHERE key = 'client_authenticator';
END $w$;

-- 6.10 Trusted device days: auth_trusted_device_add (only 20261206130000
--      defines it) gives the policy's days; 0 trusts no device.
DO $w$
DECLARE
  r record;
  v_def text;
  v_new text;
BEGIN
  SELECT p.oid INTO r FROM pg_proc p WHERE p.oid = to_regprocedure('public.auth_trusted_device_add(text,uuid,text,text,text,text)');
  IF r.oid IS NULL THEN
    RAISE NOTICE 'policies: auth_trusted_device_add is missing; trusted device days not wired';
    RETURN;
  END IF;
  v_def := pg_get_functiondef(r.oid);
  IF v_def LIKE '%trusted_device_days%' THEN
    v_new := v_def;
  ELSE
    v_new := replace(v_def, 'now() + interval ''30 days''',
                     'now() + make_interval(days => public.gst_policy_number(''trusted_device_days'', NULL, 30)::int)');
    v_new := regexp_replace(v_new, 'IF\s+p_device_hash\s+IS\s+NULL\s+OR',
                            'IF public.gst_policy_number(''trusted_device_days'', NULL, 30) <= 0 OR p_device_hash IS NULL OR', 'i');
    IF v_new LIKE '%make_interval(days => public.gst_policy_number%' AND v_new LIKE '%<= 0 OR p_device_hash%' THEN
      EXECUTE v_new;
    ELSE
      v_new := v_def;
    END IF;
  END IF;
  IF v_new LIKE '%trusted_device_days%' THEN
    UPDATE public.gst_policy_defs SET enforced = true,
      enforced_where = 'auth_trusted_device_add (called by the Edge Function auth-session); a trust given before keeps its date'
     WHERE key = 'trusted_device_days';
  ELSE
    RAISE NOTICE 'policies: auth_trusted_device_add has another shape; trusted device days not wired';
  END IF;
END $w$;

-- 6.11 Not yet enforced (shown on Controls with the reason; the switch is
--      kept and changes nothing until its wiring is built).
UPDATE public.gst_policy_defs d SET enforced = false, enforced_where = x.why
  FROM (VALUES
    ('filing_pull_only', 'filing_pull_only(return type) takes no client and the app mirrors it in PULL_ONLY_RETURN_TYPES; per-client wiring would split the two. Today: GSTR-1 / 3B pulled only, the rest manual'),
    ('gstr3b_push_untied', 'Approval needs the push registered as an approval action (Phase 2); today the gate refuses an untied push (Strict)'),
    ('prior_month_books', 'twob_prior_books_apply is applied directly by a GST Manager today; an approval route is not built'),
    ('reopen_filed_return', 'twob_reopen_filed is done directly by a GST Manager with a reason today; routing it through approval_request would change today''s behaviour and needs a registered action'),
    ('annual_signoff_people', 'annual_return_signoff and signoffFlow.ts hold three different people in several places; not rewired yet'),
    ('gstr9_portal_override', 'The source lock (sourceLock.ts and its DB check) is not rewired yet; today only the override right types over'),
    ('gstr9_books_portal_gate', 'Approval needs an approval action for Verify / Lock; today the gate holds (Strict)'),
    ('builder_bu_confirmation', 'Approval needs an approval action for the BU override; today Strict with the override right'),
    ('version_restore', 'The restore functions check the restorer themselves; not rewired yet (today: Firm Admin)'),
    ('all_client_exports', 'Exports are made in the browser; an approval before download is not built (today: the export duty)')
  ) AS x(key, why)
 WHERE d.key = x.key;

COMMIT;

-- ---------------------------------------------------------------------------
-- Checks (each should return the value in its comment)
-- ---------------------------------------------------------------------------
-- 27 rows (21 switchable, 6 locked):
--   SELECT count(*), count(*) FILTER (WHERE locked) FROM public.gst_policy_defs;
-- defaults are today's rules (90, 10, 30, 'strict', true):
--   SELECT public.notice_case_link_min_confidence(), public.reco_tol(10), public.reco_tol(11),
--          public.gst_policy_number('trusted_device_days', NULL, -1), public.gst_policy_mode('twob_reco_editing', NULL),
--          public.gst_hsn_required(NULL, '2025-26');
-- every Liberal client has its value (0):
--   SELECT count(*) FROM public.clients c WHERE c.liberal_2b_reconciliation
--      AND public.gst_policy_mode('twob_reco_editing', c.id) <> 'liberal';
-- what is wired:
--   SELECT key, enforced, enforced_where FROM public.gst_policy_defs ORDER BY sort;
