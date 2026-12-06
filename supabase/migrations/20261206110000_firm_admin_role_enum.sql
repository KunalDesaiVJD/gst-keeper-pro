-- Step 1 of 2: the Firm Admin level (Kunal, 6 Dec 2026).
-- Run this on its own first: a new enum value cannot be used in the same
-- transaction that adds it, and 20261206110100 uses it.
--
-- 'superadmin' stays as the seller's login (subscriptions and firm admins
-- only, no operational rights); 'firm_admin' takes every operational right
-- the superadmin held until now.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'firm_admin' BEFORE 'gst_manager';
