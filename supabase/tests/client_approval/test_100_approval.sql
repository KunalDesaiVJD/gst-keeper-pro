-- Run as the public key would, with the app's x-gst-actor header.
CREATE OR REPLACE FUNCTION pg_temp.as_actor(p uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.headers', CASE WHEN p IS NULL THEN '{}' ELSE json_build_object('x-gst-actor', p)::text END, false);
$$;
CREATE OR REPLACE FUNCTION pg_temp.ok(c boolean, msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF c IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', msg; END IF; END $$;

-- An employee adds a client: pending, theirs to see, nobody else's.
SELECT pg_temp.as_actor('00000000-0000-0000-0000-0000000000e1');
SET ROLE anon;
INSERT INTO public.clients (id, name, gstin) VALUES ('00000000-0000-0000-0000-00000000c002', 'New Co', '24BBBBB0000B1Z5');
INSERT INTO public.filing_status (client_id, note) VALUES ('00000000-0000-0000-0000-00000000c002', 'set up');
SELECT pg_temp.ok((SELECT approval_status FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c002') = 'pending', 'employee add is pending');
SELECT pg_temp.ok((SELECT approval_requested_by_name FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c002') = 'Emp One', 'adder named');
SELECT pg_temp.ok((SELECT count(*) FROM public.clients) = 2, 'adder sees both');
-- The adder cannot approve it by writing the column.
DO $$ BEGIN
  UPDATE public.clients SET approval_status = 'approved' WHERE id = '00000000-0000-0000-0000-00000000c002';
  RAISE EXCEPTION 'FAILED: direct approve allowed';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
-- Ordinary edits still work.
UPDATE public.clients SET name = 'New Co Pvt' WHERE id = '00000000-0000-0000-0000-00000000c002';

-- A GST Manager does not see it, nor its rows, and cannot write them.
SELECT pg_temp.as_actor('00000000-0000-0000-0000-0000000000e2');
SELECT pg_temp.ok((SELECT count(*) FROM public.clients) = 1, 'manager sees only approved');
SELECT pg_temp.ok((SELECT count(*) FROM public.filing_status) = 0, 'manager sees no pending rows');
DO $$ BEGIN
  INSERT INTO public.filing_status (client_id, note) VALUES ('00000000-0000-0000-0000-00000000c002', 'x');
  RAISE EXCEPTION 'FAILED: manager wrote a pending client row';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
-- A manager adding a client still works while another is pending.
INSERT INTO public.clients (id, name, gstin) VALUES ('00000000-0000-0000-0000-00000000c003', 'Mgr Co', '24CCCCC0000C1Z5');
SELECT pg_temp.ok((SELECT approval_status FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c003') = 'pending', 'manager add is pending');
-- Nor can the manager decide.
DO $$ BEGIN
  PERFORM public.client_approval_decide('tok-e2', '00000000-0000-0000-0000-00000000c002', 'approved', NULL);
  RAISE EXCEPTION 'FAILED: manager approved';
EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;

-- No user named (a scheduled sync): pending clients hidden.
SELECT pg_temp.as_actor(NULL);
SELECT pg_temp.ok((SELECT count(*) FROM public.clients) = 1, 'no actor sees only approved');

-- The Firm Admin sees everything and is alerted.
SELECT pg_temp.as_actor('00000000-0000-0000-0000-0000000000a1');
SELECT pg_temp.ok((SELECT count(*) FROM public.clients) = 3, 'admin sees all');
RESET ROLE;
SELECT pg_temp.ok((SELECT count(*) FROM public.admin_alerts WHERE kind = 'new_client' AND title LIKE 'New client waiting%') = 2, 'two approval alerts');
SELECT pg_temp.ok((SELECT count(*) FROM public.client_approval_log WHERE decision = 'requested') = 2, 'requests logged');
SET ROLE anon;
-- Reject needs a reason.
DO $$ BEGIN
  PERFORM public.client_approval_decide('tok-admin', '00000000-0000-0000-0000-00000000c003', 'rejected', ' ');
  RAISE EXCEPTION 'FAILED: reject without reason';
EXCEPTION WHEN check_violation THEN NULL; END $$;
SELECT public.client_approval_decide('tok-admin', '00000000-0000-0000-0000-00000000c003', 'rejected', 'Duplicate of Old Co');
SELECT public.client_approval_decide('tok-admin', '00000000-0000-0000-0000-00000000c002', 'approved', NULL);
-- The Firm Admin's own add is approved at once.
INSERT INTO public.clients (id, name, gstin) VALUES ('00000000-0000-0000-0000-00000000c004', 'Admin Co', '24DDDDD0000D1Z5');
SELECT pg_temp.ok((SELECT approval_status FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c004') = 'approved', 'admin add approved');

-- After approval the manager sees it; the rejected one stays hidden, also from its adder? No: its adder sees it, marked.
SELECT pg_temp.as_actor('00000000-0000-0000-0000-0000000000e1');
SELECT pg_temp.ok((SELECT count(*) FROM public.clients) = 3, 'employee sees approved ones, not the manager''s rejected');
SELECT pg_temp.ok((SELECT count(*) FROM public.filing_status) = 1, 'approved rows visible');
SELECT pg_temp.as_actor('00000000-0000-0000-0000-0000000000e2');
SELECT pg_temp.ok((SELECT approval_status FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c003') = 'rejected', 'adder sees own rejected');
SELECT pg_temp.ok((SELECT approval_note FROM public.clients WHERE id = '00000000-0000-0000-0000-00000000c003') = 'Duplicate of Old Co', 'reason shown');
RESET ROLE;
SELECT pg_temp.ok((SELECT count(*) FROM public.client_approval_log WHERE decision IN ('approved', 'rejected')) = 2, 'decisions logged');
SELECT pg_temp.ok((SELECT count(*) FROM public.admin_alerts WHERE client_id = '00000000-0000-0000-0000-00000000c002' AND acknowledged_at IS NULL) = 0, 'alert cleared on decision');

-- A new staff user is an alert.
SELECT pg_temp.as_actor('00000000-0000-0000-0000-0000000000e2');
SET ROLE anon;
INSERT INTO public.profiles (user_id, first_name, email) VALUES ('00000000-0000-0000-0000-0000000000e3', 'Newbie', 'newbie@staff.local');
RESET ROLE;
SELECT pg_temp.ok((SELECT count(*) FROM public.admin_alerts WHERE kind = 'new_user' AND detail LIKE '%added by Emp Two') = 1, 'new user alert');
