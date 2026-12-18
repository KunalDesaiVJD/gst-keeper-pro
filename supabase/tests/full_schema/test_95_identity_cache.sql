-- Identity cache (20261219150000): who is calling is remembered for one
-- statement and one set of headers only. Another header in the same statement
-- is another person; a session ended is gone from the next statement on.
BEGIN;
SET LOCAL ROLE anon;

-- One statement, three callers in turn: each answer follows the headers.
DO $$
BEGIN
  PERFORM t.req(t.as_session('emp'));
  PERFORM t.eq(public.gst_session_user_id(), t.id('emp'), 'emp in the statement');
  PERFORM t.eq(public.gst_session_staff_level(), 'employee', 'emp level');
  PERFORM t.ok(public.gst_is_staff(), 'emp is staff');
  PERFORM t.req(t.as_session('fa'));
  PERFORM t.eq(public.gst_session_user_id(), t.id('fa'), 'then fa in the same statement');
  PERFORM t.eq(public.gst_session_staff_level(), 'firm_admin', 'fa level, not the cached employee');
  PERFORM t.ok(public.gst_actor_client_scope() IS NULL, 'fa reaches every client');
  PERFORM t.req('{}'::jsonb);
  PERFORM t.ok(public.gst_session_user_id() IS NULL, 'no header, no session');
  PERFORM t.ok(NOT public.gst_is_staff(), 'no header, not staff');
  PERFORM t.ok(public.gst_session_staff_level() IS NULL, 'no header, no level');
END $$;

-- A session ended is not remembered into the next statement.
SELECT t.req(t.as_session('emp'));
SELECT t.ok(public.gst_is_staff(), 'emp signed in');
RESET ROLE;
UPDATE public.auth_sessions SET ended_at = now() WHERE user_id = t.id('emp') AND user_kind = 'staff';
SET LOCAL ROLE anon;
SELECT t.ok(public.gst_session_user_id() IS NULL, 'ended session gone in the next statement');
SELECT t.ok(NOT public.gst_is_staff(), 'ended session not staff');
SELECT t.eq(t.n('SELECT id FROM public.clients'), 0::bigint, 'ended session reads no clients');
ROLLBACK;
