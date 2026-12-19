-- GST Keeper Helper updates from the firm's own storage, not only GitHub
-- (19 Dec 2026). Office networks drop the connection to GitHub Releases
-- (net::ERR_CONNECTION_RESET), so installed Helpers could not update.
-- .github/workflows/helper-release.yml now copies each release's
-- GSTKeeperHelper-Setup.exe, its blockmap and latest.yml into this public
-- bucket; Helpers read it first (helper/src/main/main.ts, updateFeeds) and
-- GST Keeper offers its installer on screen (src/lib/helperLatest.ts).
--
-- Public read (the installer is no secret; the address is the public object
-- URL). No storage policy: only the service key (the release workflow) writes.
-- Safe to run twice.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NULL THEN
    RAISE NOTICE 'No storage schema here: helper-releases skipped.';
    RETURN;
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('helper-releases', 'helper-releases', true, 524288000, NULL)
  ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 524288000;
END $$;
