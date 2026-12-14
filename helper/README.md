# GST Keeper Helper (beta)

A small Windows app: **GST Keeper with the GST Keeper extension built in.**
GST Keeper and the GST portal open inside the Helper, and the extension in
`extension/` runs inside it **unchanged**, so every pull, push, sync, pairing
and scheduled sync works exactly as it does in Chrome. Nothing in the database
or the app changes for it. The Chrome extension keeps working; a PC can use
either.

## Installing (each PC, once)

1. In GST Keeper, click the **monitor-with-arrow icon** next to Logout at the
   bottom of the sidebar ("Install GST Keeper Helper (beta)"), or use the zip
   you were given.
   - **Installer** (`GSTKeeperHelper-Setup.exe`): run it. It installs for the
     signed-in Windows user only, with no administrator rights, and puts a
     shortcut on the desktop and in the Start menu.
   - **Zip** (`GSTKeeperHelper-<version>-win-x64.zip`, for testing): unzip it
     into a folder, for example `Documents\GST Keeper Helper`, and run
     `GST Keeper Helper.exe`. A zip copy does **not** update itself.
2. Windows SmartScreen says "Windows protected your PC", because the Helper is
   not code-signed yet: click **More info**, then **Run anyway**. (A code-signing
   certificate removes this; see "Code signing".)
3. The Helper opens GST Keeper (the address comes from the extension's own
   settings). **Sign in as usual.** On the first sign-in GST Keeper pairs the
   Helper's extension by itself, exactly as it pairs a Chrome; nothing to do.
4. That's it. Use GST Keeper inside the Helper window: every "Pull", "Sync now",
   "Login to portal" and push opens the portal in a Helper window and runs.

## Using it

- **Menus:** *GST Keeper* (home, open GST portal, the extension's own window
  with the sync status and "Run scheduled syncs in this Chrome", Downloads
  folder, quit), *Navigate* (Back `Alt+←`, Forward `Alt+→`, Reload `F5`),
  *View* (zoom, developer tools), *Help* (versions, check for updates, start
  with Windows, log folder, restart the extension).
- **CAPTCHA:** type it on the portal page as in Chrome. The CAPTCHA-filler
  Chrome extension some PCs use is **not** inside the Helper, so CAPTCHAs are
  typed by hand here (scheduled syncs on a PC that relies on the filler should
  stay in that Chrome for now).
- **Closing the window** keeps the Helper in the tray (bottom right, next to the
  clock) so running pulls and scheduled syncs go on. Tray icon → **Quit** stops it.
- **Downloads** (portal PDFs, Excel files) go to the Windows Downloads folder
  without asking.
- It **starts with Windows** (hidden in the tray). Turn this off under
  Help → Start when Windows starts.
- One portal login session is shared by all Helper windows, like one Chrome
  profile. The Helper's data (extension storage, cookies) is in
  `%APPDATA%\GST Keeper Helper`.

## Updates: how they reach every PC

- **Who publishes:** whoever maintains GST Keeper pushes a tag
  `helper-v<version>` (the version in `helper/package.json`, e.g.
  `helper-v0.2.0`). The GitHub Action **Helper release**
  (`.github/workflows/helper-release.yml`) then builds the installer on
  Windows, runs the end-to-end check, and publishes a GitHub Release with
  `GSTKeeperHelper-Setup.exe`, the zip and `latest.yml`.
- **How PCs pick it up:** every installed Helper checks GitHub 20 seconds after
  it starts and then every 4 hours, downloads a newer version in the
  background, and installs it the next time the Helper quits or restarts. When
  one is ready, the tray and Help menu show **Restart to update** and Windows
  shows a notice. Nobody has to visit each PC.
- **A new extension version:** change `extension/` as always, bump
  `helper/package.json`'s version, and push the tag. The Helper carries the
  repository's `extension/` at that tag, so the extension updates with it. The
  app's `MIN_EXTENSION_VERSION` check sees the built-in extension's version,
  just as it does for Chrome.
- The installer download link in GST Keeper is the build setting
  `VITE_HELPER_DOWNLOAD_URL` (Vercel → Settings → Environment Variables), e.g.
  `https://github.com/<owner>/<repo>/releases/latest/download/GSTKeeperHelper-Setup.exe`.
  Unset = no button. ("latest" always points at the newest release, so the
  link never changes.)
- electron-updater reads the repository's **latest** GitHub release, so the
  newest release of this repository must stay a Helper release.

## Code signing

Unsigned builds trigger SmartScreen on first run. To sign, add the repository
secrets `WIN_CSC_LINK` (the .pfx, base64 or URL) and `WIN_CSC_KEY_PASSWORD`;
the workflow signs automatically when they exist. Nothing else changes.

## How it works (for developers)

- `src/main/extHost.ts` runs the extension: its service worker
  (`background.js` + `runner.js`) in a hidden window under the private scheme
  `gstk-ext://`, its content scripts (`inject.js` in the page's own world at
  document start; `db.js`, `filedpdf.js`, `content.js`, `appbridge.js` in an
  isolated world) in every window, and a `chrome.*` stand-in
  (`src/shared/chromeShim.ts`): runtime messaging, storage (a JSON file),
  tabs/windows (Helper windows), alarms, downloads (Downloads folder),
  notifications, idle, the offscreen page, declarativeNetRequest header rules
  (session webRequest) and portal cookies on the background's own fetches.
- `chrome.runtime.id` is the extension's fixed id; the app bridge, sender
  checks (`senderKind`, the offscreen page's own check) and pairing behave as in
  Chrome.
- The extension bundled is `../extension` (or `HELPER_EXTENSION_DIR`, e.g. a
  firm's build from `node scripts/build-extension.mjs`). Its `config.js`
  `APP_ORIGINS` gives the GST Keeper address; more than one address shows a
  "GST Keeper address" choice in the menu.

### Commands

```
npm ci
npm run build        # tsc + icons
npm run dev          # build and run (uses ../extension)
npm run test:e2e     # end-to-end check (xvfb on Linux)
npm run dist:win     # Windows zip  -> release/
npm run dist:win:all # Windows installer + zip (needs Windows or wine for the installer)
npm run release      # publish to GitHub Releases (needs GH_TOKEN)
```

`npm run test:e2e` starts the Helper with the real extension against a local
HTTPS server that stands in for GST Keeper, the GST portal and the database at
their real addresses (Chromium's host-resolver-rules), and checks: the
background starts with no errors; the app bridge reports the extension version
and pairs; a portal login job runs end to end (app → background → database with
`x-gst-device` → portal tab filled with username and password, waiting at the
CAPTCHA); content script ↔ background messages; the Referer rule and portal
cookies on background fetches; storage change events; `inject.js` in the page
world; the scheduled-sync runner; alarms; a download landing and being heard;
the offscreen page reading it back; the popup; notifications and idle.

## Troubleshooting

- **"This page could not be opened"**: no internet, or the address is blocked;
  press Try again.
- **GST Keeper says the extension is not installed**: Help → Restart the
  extension, then reload (F5). The log is under Help → Open log folder
  (`main.log`).
- **Pulls say "not paired"**: sign out of GST Keeper inside the Helper and sign
  in again; it pairs on sign-in.
- **Update not arriving**: Help → Check for updates. A zip copy never updates;
  install with `GSTKeeperHelper-Setup.exe`.
- **Start over**: quit the Helper and delete `%APPDATA%\GST Keeper Helper`
  (this forgets the pairing and the extension's settings).
