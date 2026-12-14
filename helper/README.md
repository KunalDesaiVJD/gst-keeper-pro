# GST Keeper Helper (beta)

A small Windows **tray app that runs the GST Keeper extension** for GST Keeper
open in your own browser. You keep using GST Keeper on the web in Chrome, as
today, with no extension installed in that Chrome. When GST Keeper asks for the
extension (Login to portal, Pull, Sync now, push), it reaches the Helper on the
same PC, and the Helper opens the GST portal in its own window and does the job.

The extension in `extension/` runs inside the Helper **unchanged**: pairing,
portal passwords, pulls, pushes and scheduled syncs work exactly as in Chrome,
on the same tables. Nothing in the database changes. The Chrome extension keeps
working too: a browser that has the extension uses it, and never the Helper.

## Installing (each PC, once)

1. Get the Helper:
   - **Installer** (`GSTKeeperHelper-Setup.exe`, once released): from GST
     Keeper, the monitor-with-arrow icon next to Logout ("Install GST Keeper
     Helper (beta)"). It installs for the signed-in Windows user only, with no
     administrator rights.
   - **Zip** (`GSTKeeperHelper-<version>-win-x64.zip`, for testing): unzip it
     into a folder, for example `Documents\GST Keeper Helper`, and run
     `GST Keeper Helper.exe`. A zip copy does **not** update itself.
2. Windows SmartScreen says "Windows protected your PC", because the Helper is
   not code-signed: click **More info**, then **Run anyway**.
3. The Helper shows a notice and sits in the **tray** (bottom right, next to the
   clock; it may be under the ^ arrow). There is no GST Keeper window in it.
4. Open GST Keeper **in Chrome** as usual and sign in. The page finds the Helper
   by itself (about 2 seconds after a page asks for the extension) and pairs it
   on sign-in, exactly as it pairs a Chrome extension.
5. **Chrome may ask once**: "gst... wants to access other apps and services on
   this device" (Chrome's local network access). Click **Allow**. If it was
   blocked: click the icon left of the address → **Site settings** → **Local
   network access** → **Allow**, then reload the page. GST Keeper shows "GST
   Keeper Helper is not reachable on this PC" with these steps when it can't
   reach a Helper it used before.

**Until the app change is merged**, live GST Keeper doesn't know the Helper.
To test now, run GST Keeper from this branch on the same PC: `npm ci` and
`npm run dev` in the repository root, then open `http://localhost:8080` in
Chrome (the Helper accepts that address too). Chrome must have the GST Keeper
extension **disabled** for the test (with the extension on, the page uses it).

## Using it

- **Tray menu:** status (extension running, GST Keeper tabs linked), Open GST
  Keeper (in your browser), Open GST portal, Extension (sync status: the
  extension's own popup, with "Run scheduled syncs in this Chrome"), Downloads
  folder, Other extensions, Check for updates, Start when Windows starts, Open
  log folder, Restart the extension, Quit.
- **Portal windows** open from the Helper with a small menu (Back `Alt+←`,
  Forward `Alt+→`, Reload `F5`, zoom, developer tools). Type the CAPTCHA there.
- **Downloads** (portal PDFs, Excel files) go to the Windows Downloads folder.
- It **starts with Windows** (in the tray). Turn this off in the tray menu.
- The Helper's data (extension storage, cookies, extra extensions) is in
  `%APPDATA%\GST Keeper Helper`.

## The CAPTCHA filler (your own extension)

GST Keeper never solves CAPTCHAs itself. A firm that uses a CAPTCHA-filler
Chrome extension can load **that extension** in the Helper (best effort: the
Helper provides the common chrome.* features; an extension needing more may not
work):

1. Get the extension as an unpacked folder (the folder that holds its
   `manifest.json`; from a `.crx`/`.zip`, unzip it).
2. Tray → **Other extensions → Open the extensions folder…** (it is
   `%APPDATA%\GST Keeper Helper\extensions`) and copy the folder in, e.g.
   `extensions\captcha-filler\manifest.json`.
3. Tray → **Other extensions → Restart the Helper to load them**.
4. Tray → **Other extensions → <its name> → Settings** opens its options page:
   type its API key there, as you did in Chrome. Its scripts then run on the
   portal pages the Helper opens.

## Updates: how they reach every PC

- **Who publishes:** whoever maintains GST Keeper pushes a tag
  `helper-v<version>` (the version in `helper/package.json`, e.g.
  `helper-v0.3.0`). The GitHub Action **Helper release**
  (`.github/workflows/helper-release.yml`) builds the installer on Windows,
  runs the end-to-end check, and publishes a GitHub Release with
  `GSTKeeperHelper-Setup.exe`, the zip and `latest.yml`.
- **How PCs pick it up:** every installed Helper checks GitHub 20 seconds after
  it starts and then every 4 hours, downloads a newer version in the
  background, and installs it the next time the Helper quits or restarts. When
  one is ready the tray shows **Restart to update** and Windows shows a notice.
  GST Keeper pages reconnect by themselves after the restart.
- **A new extension version:** change `extension/` as always, bump
  `helper/package.json`'s version, and push the tag. The Helper carries the
  repository's `extension/` at that tag. The app's `MIN_EXTENSION_VERSION`
  check sees the built-in extension's version, as it does for Chrome.
- The install link in GST Keeper is the build setting `VITE_HELPER_DOWNLOAD_URL`
  (Vercel → Settings → Environment Variables), e.g.
  `https://github.com/<owner>/<repo>/releases/latest/download/GSTKeeperHelper-Setup.exe`.
  Unset = no button.
- electron-updater reads the repository's **latest** GitHub release, so the
  newest release of this repository must stay a Helper release.

## How it works (for developers)

- `src/main/extHost.ts` runs the extension: its service worker
  (`background.js` + `runner.js`) in a hidden window under the private scheme
  `gstk-ext://`, its content scripts in every portal window (`inject.js` in the
  page's world at document start, the others in an isolated world), and a
  `chrome.*` stand-in (`src/shared/chromeShim.ts`): messaging, storage (a JSON
  file), tabs/windows, alarms, downloads, notifications, idle, the offscreen
  page, declarativeNetRequest header rules and portal cookies.
- `src/main/bridge.ts` is the **local bridge**: a WebSocket server on
  `127.0.0.1:47815` (47816–47819 if busy), never on the network, that accepts
  only the GST Keeper addresses in the extension's `config.js` `APP_ORIGINS`
  (plus `http://localhost:8080` for development). Each GST Keeper tab that
  connects gets a hidden **relay window** at GST Keeper's own address (served by
  the Helper, never fetched), where the extension's real `appbridge.js` runs:
  the page's window messages are re-posted there, and appbridge's answers go
  back. To the extension that window is the GST Keeper tab; to the app the
  Helper is the extension.
- `src/lib/helperBridge.ts` (the app) is the page's end: started in
  `src/main.tsx`, it connects only when a page asks for the extension
  (`__gstkAppReady`) and no extension answers within 1.5 s; it forwards the
  app's `__gstk…` requests and re-posts the answers. `vercel.json` allows
  `ws://127.0.0.1:*` in `connect-src`.
- Extra extensions (`%APPDATA%\GST Keeper Helper\extensions\<name>`) each get
  their own host (own id, storage file and IPC prefix), share the portal
  windows, and run their content scripts with their own `chrome`.

### Commands

```
npm ci
npm run build        # tsc + icons
npm run dev          # build and run (uses ../extension)
npm run test:e2e     # end-to-end check (xvfb on Linux)
npm run dist:win     # Windows zip  -> release/
npm run dist:win:all # Windows installer + zip
npm run release      # publish to GitHub Releases (needs GH_TOKEN)
```

`npm run test:e2e` starts the Helper with the real extension against a local
HTTPS server standing in for GST Keeper, the GST portal and the database at
their real addresses. Besides the extension checks (background, messaging,
storage, alarms, downloads, offscreen, popup, seven pull modes, two windows,
closing mid-job, the scheduled runner), it opens GST Keeper in a **separate
Chromium with no extension** (Playwright, `scripts/extless-browser.cjs`, running
the app's own `helperBridge.ts`) and checks: the page sees the extension's
version through the Helper and pairs; a portal login from that page opens and
fills the portal in the Helper; every pull runs from that page through the
bridge; a page from another address is refused; and an extra extension (a fake
fixture in `test/fixtures/fakecaptcha`, never a solver) loads with its
background, options page and content script. Without Playwright or the app's
`node_modules`, the extension-less browser checks are skipped and say so.

## Troubleshooting

- **GST Keeper still says "Install/enable the GST Keeper browser extension"**:
  check the Helper is running (tray), allow Chrome's local network access for
  the site (step 5 above), and reload. Live GST Keeper needs the app change
  merged first (see "Until the app change is merged").
- **The tray says "GST Keeper link: NOT RUNNING"**: another program uses ports
  47815–47819, or a second copy runs. Quit all copies and start it again.
- **Pulls say "not paired"**: sign out of GST Keeper and sign in again; it
  pairs on sign-in.
- **Update not arriving**: tray → Check for updates. A zip copy never updates;
  install with `GSTKeeperHelper-Setup.exe`.
- **Logs**: tray → Open log folder (`main.log`).
- **Start over**: quit the Helper and delete `%APPDATA%\GST Keeper Helper`
  (this forgets the pairing, the extension's settings and extra extensions).
