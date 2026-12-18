# Extension auto-update from a shared folder (0.21.7, 14 Dec 2026)

Every office Chrome loads the extension **unpacked from one shared folder**. One
host PC keeps that folder equal to `main` on GitHub; each Chrome notices a new
version there and reloads itself. Nobody unzips anything again.

```
GitHub main ──(every 10 min, host PC task)──▶ C:\GSTKeeperExtension  (shared read-only)
                                                   │
                          office PC: Z:\extension ◀┘  Chrome reloads itself within ~10 min
```

## What the extension does (`extension/selfupdate.js`)

- Only for an unpacked install (`management.getSelf().installType === 'development'`).
- Every 5 minutes reads its own `manifest.json` from disk. When the version
  differs from the one running, and the same version is seen on two checks in a
  row, it calls `chrome.runtime.reload()`, which loads the new files.
- Never while a portal job runs (`gstk_active_job`); a job left behind holds an
  update 4 hours at most.
- An unreadable or half-written manifest is skipped.
- After the reload a Chrome notification says "updated to vX; reload open GST
  Keeper and portal tabs" (a tab opened before the reload still holds the old
  content script).
- The popup says when it last looked and whether a version is waiting.
- **Pairing survives.** The device key (`gstk_device_key`) is in
  `chrome.storage.local`, which belongs to the extension id. The manifest's
  `key` fixes the id (`fokoijkmehkincnihahoafjaebjmjmnd`) whatever folder or
  drive letter it is loaded from, so a reload, a new version or a moved folder
  keeps it. Only *Remove* in chrome://extensions loses it.

Nothing is downloaded by the extension itself: only the host PC's task changes
the files. So a version that is not raised in `manifest.json` is never loaded.

## Host PC (once)

1. Install Git for Windows (https://git-scm.com).
2. Download `tools/extension-share/setup-host.cmd` and run it as administrator.
   It clones only `extension/` and `tools/extension-share/` of
   `https://github.com/KunalDesaiVJD/gst-keeper-pro` (public, no login) into
   `C:\GSTKeeperExtension`, shares it as `\\<HOST>\GSTKeeperExtension` with
   **Everyone: Read**, and schedules `update-extension.cmd` every 10 minutes as
   SYSTEM (runs with nobody signed in). Each run is a line in
   `C:\GSTKeeperExtension\update.log`.
3. Keep the host PC on during office hours.

Only the host's task writes the folder. **Never give an office PC write access
to the share**: whoever can write there puts code into every office Chrome,
which holds GST portal sessions and the device keys.

## Each office PC (once)

1. File Explorer → This PC → Map network drive → `Z:` →
   `\\<HOST>\GSTKeeperExtension`, tick **Reconnect at sign-in**.
2. Chrome → `chrome://extensions` → **Remove** the old GST Keeper Portal Sync
   (two copies would both run jobs).
3. Developer mode on → **Load unpacked** → `Z:\extension` (the folder holding
   `manifest.json`, not `Z:\`).
4. Open GST Keeper, Ctrl+Shift+R, sign in: this pairs the Chrome again (once,
   because the id is new). The popup should show v0.21.7 and "Updates itself".

A mapped drive letter is the tested form; Chrome may also load from a UNC path
(`\\HOST\GSTKeeperExtension\extension`), but use the same form on every PC.
If the drive is not reconnected when Chrome starts, chrome://extensions shows an
error on the card: open `Z:` in Explorer, then press the card's Reload.

## Releasing a version

Change `extension/`, raise `manifest.json` `version`, add the CHANGELOG entry,
merge to main. Every Chrome runs it within about 10 to 25 minutes. When a
release needs the database changed too (as 0.21.6 did), merge the extension
first, wait 30 minutes (each popup shows the version), then run the SQL.
