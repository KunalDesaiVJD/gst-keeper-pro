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
Test it on this branch's **Vercel preview** instead (0.4.0 accepts it):

- Preview address of this branch (copy it from the Vercel dashboard, or the
  "Visit Preview" link on GitHub if it differs):
  `https://gst-keeper-pro-git-claude-project-thread-3xawnp-kunaldesaivjds-projects.vercel.app`
- This zip accepts every preview address of the project
  (`https://gst-keeper-pro-*-kunaldesaivjds-projects.vercel.app`), so a
  per-deployment link works too.
- **Vercel deployment protection**: a preview may ask you to sign in to Vercel
  first. Sign in with the account that owns the project, then open the link.
- Turn the GST Keeper extension **off** in that Chrome for the test (with the
  extension on, the page uses it, and the sidebar says "Extension connected").
- Another address (a custom domain, a local `npm run dev` other than
  `http://localhost:8080`): put it in
  `%APPDATA%\GST Keeper Helper\allowed-origins.json` as
  `["https://your.address"]` and restart the Helper. `https` only (or
  `http://localhost`); a `*` stands for letters, digits and dashes inside one
  name, never a whole domain.

GST Keeper shows what it found at the bottom of the sidebar, next to Logout:
a green plug "Helper connected (extension 0.21.6 built in)" or "Extension
0.21.6 connected", or an amber plug "No GST Keeper Helper or extension found"
with Install Helper and the extension's install steps. Every "needs the
extension" message now names both.

## Using it

- **Tray menu:** status (extension running, GST Keeper tabs linked), Open GST
  Keeper (in your browser), Open GST portal, Extension (sync status: the
  extension's own popup, with "Run scheduled syncs in this Chrome"), Downloads
  folder, Extensions (Add extension…, each added one), CAPTCHA key, Check for updates, Start when Windows starts, Open
  log folder, Restart the extension, Quit.
- **Portal windows** open from the Helper with a small menu (Back `Alt+←`,
  Forward `Alt+→`, Reload `F5`, zoom, developer tools). With a FastCaptcha key
  saved in GST Keeper, the Helper fills login CAPTCHAs automatically. You can
  still type one there if the API cannot solve it.
- **Downloads** (portal PDFs, Excel files) go to the Windows Downloads folder.
- It **starts with Windows** (in the tray). Turn this off in the tray menu.
- The Helper's data (extension storage, cookies, extra extensions) is in
  `%APPDATA%\GST Keeper Helper`.

## The CAPTCHA filler (your own extension)

The Helper can solve GST portal login CAPTCHAs directly with a FastCaptcha API
key saved in GST Keeper. It sends the image to FastCaptcha, fills the answer,
and lets the existing login flow submit it. A firm that uses another CAPTCHA-filler
Chrome extension adds **that extension** to the Helper (best effort: the
Helper provides the chrome.* features such extensions use: content scripts in
every frame, `storage.sync` (kept on this PC), `runtime.getURL` images,
`_locales` names, `tabs.sendMessage`, `scripting`, an options page and a
toolbar popup; an extension needing more may not work):

1. Tray → **Extensions → Add extension…**. The folder picker opens in Chrome's
   own folder (`%LOCALAPPDATA%\Google\Chrome\User Data`). Go to
   `<profile>\Extensions\<id>` (the profile is `Default` or `Profile 1`…;
   the id is the one chrome://extensions shows with Developer mode on) and
   pick that folder, or the version folder inside it. Any unpacked folder with
   a `manifest.json` works too.
2. The Helper copies it into `%APPDATA%\GST Keeper Helper\extensions\<id>`
   (the newest version, so Chrome can update or remove its own copy freely)
   and starts it at once.
3. Tray → **Extensions → <its name> → Settings** (or **Popup**) opens its own
   page: type its API key there as in Chrome, unless GST Keeper hands it the
   key (below). Its settings stay on this PC across restarts and updates.
4. **Remove…** in the same menu deletes the copy and its settings.

**The CAPTCHA key from GST Keeper** (needs `RUN_THIS_helper_captcha_key.sql`
run once on the database): a person holding *Manage the Helper CAPTCHA key*
(Roles & Responsibilities; the Firm Admin on day one) saves it in GST Keeper →
Settings → **Helper**, with their own password. Each paired Helper reads it at
start, every hour, when it is paired again, and on tray → **Read the CAPTCHA
key from GST Keeper now**; it keeps an encrypted copy (Windows DPAPI) for when
it is offline, and drops it when the PC is no longer paired or the key is
removed. The tray shows the masked key. Select FastCaptcha as the provider to
use the built-in solver. To write a key into another extension the
Helper needs a small adapter for that extension (which setting holds the key);
0.4.0 ships none yet, so until one is added type the key in the extension's
own Settings as in step 3.

## Updates: how they reach every PC

- **Who publishes:** nobody by hand. A merged change to `helper/` or
  `extension/` on main runs the GitHub Action **Helper release**
  (`.github/workflows/helper-release.yml`): it bumps the patch version, builds
  the installer on Windows, runs the end-to-end check, publishes a GitHub
  Release (`GSTKeeperHelper-Setup.exe`, the zip, `latest.yml`) and copies the
  installer, its blockmap and `latest.yml` into the firm's own Supabase Storage
  (public bucket `helper-releases`, `latest.yml` last).
- **Where PCs update from:** the firm's own storage first (office networks
  often drop GitHub with `net::ERR_CONNECTION_RESET`), GitHub second, each tried
  three rounds. A check runs 20 seconds after start and every hour; a failed
  one again after 10 minutes. The update downloads in the background and
  installs when no portal window is open.
- **On screen in GST Keeper:** as soon as a newer Helper is out, a window
  offers **Update now** (Helper 0.4.16 on: it downloads and restarts),
  **Download installer** (from the firm's storage) and the GitHub release page.
  Each PC may skip it twice; after that it cannot be closed until the Helper is
  updated (`src/components/layout/HelperUpdateGate.tsx`).
- The installer link in GST Keeper is the firm's storage
  (`<VITE_SUPABASE_URL>/storage/v1/object/public/helper-releases/GSTKeeperHelper-Setup.exe`);
  `VITE_HELPER_DOWNLOAD_URL` (the GitHub address) is the second route.
- The project's storage upload limit must hold the installer (~125 MB); the
  release raises it to 500 MB through the management API when lower.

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

- **GST Keeper says "GST Keeper Helper or the GST Keeper browser extension is
  needed"** (or the sidebar plug is amber): check the Helper is running (tray),
  allow Chrome's local network access for the site (step 5 above), and reload.
  The tray's log (`main.log`) says "refused a connection from <address>" when
  the page's address is not one it accepts: add it to `allowed-origins.json`.
  Live GST Keeper needs the app change merged first.
- **An added extension does nothing**: tray → Extensions → <its name> →
  Restart it, then open the portal again; `main.log` lists what it could not
  run.
- **The tray says "GST Keeper link: NOT RUNNING"**: another program uses ports
  47815–47819, or a second copy runs. Quit all copies and start it again.
- **Pulls say "not paired"**: sign out of GST Keeper and sign in again; it
  pairs on sign-in.
- **Update not arriving**: tray → Check for updates. A zip copy never updates;
  install with `GSTKeeperHelper-Setup.exe`.
- **GST Keeper offers the installer again**: first check whether the Helper is
  running in the Windows tray. Start the installed Helper from the Start menu;
  the website cannot connect to it while it is closed. Check **Start when
  Windows starts** in the tray menu so it starts automatically next time.
- **Logs**: tray → Open log folder: `%APPDATA%\GST Keeper Helper\logs\main.log`.
- **Start over**: quit the Helper and delete `%APPDATA%\GST Keeper Helper`
  (this forgets the pairing, the extension's settings and extra extensions).
