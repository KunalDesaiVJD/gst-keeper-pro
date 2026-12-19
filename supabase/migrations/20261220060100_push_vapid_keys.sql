-- Phone notifications (Web Push), the phone app Phase 6 (19 Dec 2026): this
-- database's own VAPID key pair, so no firm has to set secrets by hand. The
-- Edge Function push-notify uses the secrets PUSH_VAPID_PUBLIC /
-- PUSH_VAPID_PRIVATE / PUSH_VAPID_SUBJECT when they are set; otherwise it makes
-- one P-256 pair on first use and keeps it here (one row). RLS on with no
-- policies and no grants but the service role's, like the other private auth
-- tables: the public key reaches browsers only through push-notify's
-- public_key action. Taking the row away makes every phone subscribe again.
-- Tenant-neutral and idempotent: safe to run twice. docs/LOGIN_SECURITY.md §12.
CREATE TABLE IF NOT EXISTS public.push_vapid_keys (
  singleton   boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  public_key  text NOT NULL,
  private_key text NOT NULL,
  subject     text NOT NULL CHECK (subject ~ '^(mailto:|https://)'),
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.push_vapid_keys IS
  'This database''s Web Push (VAPID) key pair, made by push-notify on first use (20261220060100). Service role only.';
ALTER TABLE public.push_vapid_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.push_vapid_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.push_vapid_keys TO service_role;
