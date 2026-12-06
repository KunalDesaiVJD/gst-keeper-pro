-- Login password hashes (20261206140000). Run by run.sh.
\set ON_ERROR_STOP 1
DO $$
DECLARE
  u uuid := gen_random_uuid(); c uuid; ok boolean; h text;
BEGIN
  -- Applied over plain text: hashed in place, same password still matches.
  ASSERT (SELECT client_password FROM public.clients WHERE name = 'Plain') ~ '^\$2', 'plain client hashed';
  ASSERT (SELECT client_password = extensions.crypt('plain-pass', client_password) FROM public.clients WHERE name = 'Plain'), 'same password works';

  -- The public key: no hash column, every other column.
  ASSERT NOT has_column_privilege('anon', 'public.clients', 'client_password', 'SELECT'), 'clients hash hidden';
  ASSERT NOT has_column_privilege('anon', 'public.profiles', 'password', 'SELECT'), 'profiles hash hidden';
  ASSERT has_column_privilege('anon', 'public.clients', 'name', 'SELECT') AND has_column_privilege('anon', 'public.profiles', 'first_name', 'SELECT'), 'others readable';

  -- A new row's plain text is hashed.
  INSERT INTO public.clients (name, client_password) VALUES ('Added', '27ABCDE1234F1Z5') RETURNING id INTO c;
  ASSERT (SELECT client_password = extensions.crypt('27ABCDE1234F1Z5', client_password) FROM public.clients WHERE id = c), 'insert hashed';
  INSERT INTO public.profiles (user_id, first_name, password) VALUES (u, 'Hashy', '2026');
  ASSERT (SELECT password = extensions.crypt('2026', password) FROM public.profiles WHERE user_id = u), 'profile insert hashed';

  -- The password functions (owner) still change it.
  PERFORM public.complete_first_login(u, '2026', 'NewPass#1');
  ASSERT (SELECT password = extensions.crypt('NewPass#1', password) FROM public.profiles WHERE user_id = u), 'function changes it';
  h := (SELECT password FROM public.profiles WHERE user_id = u);
  RAISE NOTICE 'password hashes: owner checks passed';
END $$;

-- As the public key.
SET ROLE anon;
DO $$
DECLARE ok boolean; n int;
BEGIN
  SELECT count(*) INTO n FROM public.clients WHERE name IS NOT NULL;
  ASSERT n >= 2, 'anon reads named columns';
  BEGIN PERFORM client_password FROM public.clients LIMIT 1; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot read client_password';
  BEGIN PERFORM * FROM public.profiles LIMIT 1; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon select * on profiles refused';
  BEGIN UPDATE public.clients SET client_password = '$2a$10$abcdefghijklmnopqrstuuWzW5dVQ1gTQ8o9hPq9hK4bQ5Tkq6u' WHERE name = 'Added'; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot set a hash';
  -- (the stub's profiles UPDATE policy matches no row for anon; the guard is tested as owner below)
  UPDATE public.clients SET name = 'Added2' WHERE name = 'Added';
  ASSERT EXISTS (SELECT 1 FROM public.clients WHERE name = 'Added2'), 'anon still updates other columns';
  RAISE NOTICE 'password hashes: anon checks passed';
END $$;
RESET ROLE;
-- The guard itself, as the public key would meet it with an open UPDATE policy.
CREATE POLICY t_open_update ON public.profiles FOR UPDATE TO public USING (true);
SET ROLE anon;
DO $$ DECLARE ok boolean; BEGIN
  BEGIN UPDATE public.profiles SET password = 'x' WHERE first_name = 'Hashy'; ok := false;
  EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  ASSERT ok, 'anon cannot set a staff password';
END $$;
RESET ROLE;
DROP POLICY t_open_update ON public.profiles;
-- A column added later (regrant, by the event trigger or by hand) is readable.
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS later_col text;
SELECT public.login_hash_columns_regrant();
DO $$ BEGIN ASSERT has_column_privilege('anon', 'public.clients', 'later_col', 'SELECT'), 'new column readable'; END $$;
