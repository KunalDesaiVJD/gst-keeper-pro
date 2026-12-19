# GST Keeper Portal Sync extension: feature inventory for the Helper

Written 14 Dec 2026 against extension **0.21.6** (`extension/`) and the office
agent (`agent/`). Purpose: decide, feature by feature, what the Windows Helper
(`helper/`, see `docs/HELPER_INTEGRATION.md`) can do with plain template steps
and what needs a custom Helper action. The extension stays; the Helper is
additive.

**Verdicts used below**

- **Template**: the feature is "log in, go to a page, let the person act" and
  can be written with the step actions alone (`goto`, `fill`, `click`,
  `select`, `wait`, `waitForSelector`, `waitForUser`, `waitForDownload`,
  `screenshot`, `done`).
- **Custom**: the feature reads the portal's JSON APIs inside the signed-in
  session, checks what it read, and writes to GST Keeper (tables, RPCs,
  storage). Steps cannot do that. The custom action it needs is named.
  Where a step template still gives the person a useful *manual* substitute
  (open the page, save the file), that is listed as well; it never feeds
  GST Keeper.

"Unconfirmed live" marks anything taken from the extension's own comments
as unproven, or inferred here and not seen working.

---

## 1. How the extension works (what any port has to reproduce)

| Part | File | What it does |
|---|---|---|
| Job state machine | `content.js` (10.4k lines, isolated world on `*.gst.gov.in`) | Reads the job from `chrome.storage.local`, acts on the current page by `job.step`, saves the next step and navigates. Re-runs from the top on every page load. Does nothing without a job (so ordinary portal browsing is never touched). |
| Page hook | `inject.js` (MAIN world, `document_start`) | Wraps `URL.createObjectURL` to copy any Blob the portal downloads (filed-return PDFs are built in the browser with pdfmake) and posts it to `content.js`; keeps copies of the GSTR-9 pages' own JSON answers in `sessionStorage.__gstkG9`. |
| PDF check | `filedpdf.js` + `vendor/jspdf` | Reads a captured return PDF (inflate + ToUnicode) and checks form, ARN and "not the system generated summary" before it is stored. |
| DB bridge | `db.js` → `background.js` | `GSTKdb.<fn>()` = `chrome.runtime.sendMessage({gstk, fn, args})`; the worker holds the Supabase calls (anon key + `x-gst-device` device key, `x-gst-actor`) and ~70 handlers. |
| Worker | `background.js` (2.8k) | Starts jobs (`start*` handlers open a portal tab with the job), Supabase REST/RPC/storage writes, cross-origin fetches with the portal cookies (`fetchCrossOriginAsBase64`), a `declarativeNetRequest` Referer rewrite for the GSTR-3A summary API, `chrome.downloads` hooks for the GSTR-2B Excel and the GSTR-9 8A ZIP, an offscreen page to read a saved download back, notifications ("type the CAPTCHA"), the 0.20.0 pull queue, watchdog alarms. |
| App bridge | `appbridge.js` (+ `config.js`) on the app's origin | The app page talks to the extension through `window.postMessage` ⇄ `chrome.runtime.sendMessage`; results such as the 2B Excel come back through `chrome.storage.onChanged`. |
| Scheduled runner | `runner.js` | "Run scheduled syncs in this Chrome": claims `portal_jobs`, opens a window, waits for the CAPTCHA extension, uses `alarms`, `idle`, `tabs`, `windows`. |
| Office agent | `agent/` (Node + Playwright) | Copies `extension/` fresh, loads it into its own Chromium, starts jobs through `startAgentJob`, shows the CAPTCHA image on the app's CAPTCHA wall (`#imgCaptcha` screenshot) and types the staff member's answer into `#captcha` in one fill, which the extension takes as "filled" and presses Login. The agent itself does almost nothing on the page: everything is the extension's. |

Every portal job follows the same shape: `step:'login'` →
`handleLogin` (fill, CAPTCHA, identity check) → navigate to the mode's first
page → mode handler (usually `fetch(..., {credentials:'include'})` against a
portal API from a page on that host) → `GSTKdb.*` write → `advance()` (next
period for the same client without logging out, else log out and next
client). A page that bounces to the login or an error page three times ends
that client with a recorded failure (`content.js` ~L400-500).

## 2. Login and CAPTCHA

| Item | Evidence |
|---|---|
| Login URL | `https://services.gst.gov.in/services/login` |
| Fields | `#username` (filled with `clients.gst_user_id`), `#user_pass` (password from `client_portal_secrets` via `getPortalPassword`, device key), `#captcha`, image `#imgCaptcha`, Login = `button.btn-primary` reading "Login" (agent `portal.ts`: "confirmed against the live login page 2026-07-14/15") |
| Logged-in signal | URL leaves `/services/login` and contains `/auth/`, or a Logout link is on the page (`isLoggedIn`, L277). The portal's forced password-change page sits under `/auth/` too and is treated as **not** logged in. |
| Password rules | 8 to 15 characters, else not tried (L1240). A refused password is recorded (`pwRefusalMark`, `loginIssueSet` → `clients.portal_login_issue`) and never offered again in a bulk run. |
| Refusal vs CAPTCHA typo | Read from the portal's message elements (`LOGIN_ERR_SEL`, L118) and classified (`classifyLogin`). |
| Identity check | After login, `confirmSessionIdentity` checks the session's GSTIN is the job's client; another taxpayer's session is logged out (`/services/logout`) and the login redone. |
| Who types the CAPTCHA | A person, in the portal's own `#captcha` box. The extension auto-presses Login only when the box jumps by more than one character in one input event (a scripted fill: the firm's **CAPTCHA-filler extension** in that Chrome for scheduled runs, or the agent relaying the CAPTCHA wall). A person typing one key at a time presses LOGIN themselves. **The extension never reads or solves the image** (positions doc: never build a solver, OCR or solving service). |

**In the Helper:** the login is a template
(`goto` → `waitForSelector #username` → `fill #username` → `fill #user_pass`
→ `waitForUser` until `url_contains:/services/auth/`). The firm's
CAPTCHA-filler extension is **not** present in the Helper's Electron window,
so a person always types the CAPTCHA and presses LOGIN. Consequences:

- Every Helper task is attended. There is no unattended Helper run.
- `url_contains:/services/auth/` is the same signal the extension uses, but
  the forced password-change page also matches it (the extension checks the
  page text as well). Unconfirmed live: such a client's template would carry
  on to its next `goto` and land back on the change page; the person sees it.
- The step template does not tell a refused password from a CAPTCHA typo and
  does not record `portal_login_issue`. A custom `portalLogin` action could
  (port `classifyLogin` / `LOGIN_REFUSALS`) if wanted.
- The identity check is missing from plain steps: the Helper window is a
  fresh session per job (recommended), so another client's session cannot
  be left open in it.

## 3. Feature inventory

Columns: **Mode** (`job.mode` in `content.js`) · what it does · portal pages
and APIs · selectors and specials · where results go in GST Keeper · verdict.

### 3a. Hand-offs to a person (no data saved)

| Mode | What it does | Portal | Selectors / specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `login` | Clients → Credentials "Login": log in and leave the tab to the person. | `/services/login` | As §2. | Nothing (clears login issue on success). | **Template**: `gst-portal-login` |
| `noticeopen` | Notices row's "Portal" icon: log in, open Notices & Orders, tell the person the reference number to search. | `services.gst.gov.in/services/auth/notices` | None beyond login. | Nothing. | **Template**: `notices-page` (the reference number is not shown; could go in a param) |
| `filing` | Filing Status's login icon: log in, pick FY / quarter / month on the dashboard, Search, click the return's **Prepare Online**. Never submits. | `return.gst.gov.in/returns/auth/dashboard` | Dashboard `<select>`s are chosen **by option text** (`selectWhereOption`, sets value + selectedIndex + input/change/blur for AngularJS); `button.srchbtn`; tile buttons found by text inside `div[class*="col-"]` (`findTileButton`). Tab sent to background then focused. | Nothing. | **Template** with the person choosing the period and pressing Prepare Online: `returns-dashboard`. (Steps cannot pick an `<option>` by its text or a button by its text; a `selectByText` / `clickText` step would let a template finish the job.) |

### 3b. Return pulls (read portal JSON, write `gst_filed_returns` and friends)

| Mode | What it does | Portal pages / APIs | Specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `returnpdf` | Filing Status pull: ARN, date and the filed PDF of each return asked for. | `returns/auth/efiledReturns`; `api/formdetails?rtn_prd=&rtn_typ=` | Selects by text (FY, Monthly/Quarterly, quarter, month, return type); `table tbody tr`; row **View** `a.btn-edit` → view page `#statustable` → "DOWNLOAD FILED …"; Blob captured by `inject.js`; PDF checked by `filedpdf.js` before upload. | Storage `return-pdfs`; RPC `filing_record_pull`; `reportFiledPull`; `gst_filed_returns` (GSTR-1A seen). | **Custom**: `portalFetch` + `captureBlob` + `filedPdfCheck` + `ingest(filing_record_pull)`. Manual substitute: `filed-return-pdf` (saves the PDF only; unconfirmed live that `table tbody tr` appears only after Search). |
| `gstr3b_pull` | Filed GSTR-3B figures per month. | `api/formdetails`, `api/gstr3b/summary?rtn_prd=` (from the dashboard host) | Session bounce handling. | `gst_filed_returns` (`full_json`). | **Custom**: `portalFetch` + `ingest(upsertFiledReturn)` |
| `gstr1_pull` | Filed GSTR-1 summary per month. | `api/gstr1/summary`, `api/formdetails` | — | `gst_filed_returns` | **Custom** |
| `gstr1_full_pull` | Every GSTR-1 section document-wise (full-year documents report). | `returns/auth/api/<section>?rtn_prd=` (`g1Base`), `gstr1/summary`, `formdetails` | Per-section paging; reads existing head (`getFiledReturnHead`). | `gst_filed_returns`, `reportFiledPull` | **Custom** |
| `gstr1_json_pull` | The filed GSTR-1 JSON as the portal's offline file. | `api/offline/download/generate?flag=0&rtn_prd=&rtn_typ=GSTR1` → ZIP on `files.gst.gov.in` | Request, wait, poll; ZIP fetched cross-origin by the worker (`fetchCrossOriginAsBase64`). | `gst_filed_returns` via the app | **Custom**: `portalFetch` + `crossOriginFetch` + unzip + `ingest` |
| `gstr1a_pull` | GSTR-1A, every section, every month. | `api/formdetails?rtn_typ=GSTR1A`, `api/gstr1a/summary`, sections | Never writes over a row holding an ARN. | `gst_filed_returns` | **Custom** |
| `gstr2a_pull` | GSTR-2A B2B per supplier. | `api/gstr2a/ctin?rtn_prd=&section_name=`, `api/gstr2a/b2b?rtn_prd=&ctin=` (+ cdnr) | Many requests per month. | `gst_filed_returns` | **Custom** |
| `gstr2b_pull` | GSTR-2B JSON per month. | Dashboard tile → `gstr2b.gst.gov.in/gstr2b/auth/gstr2b/summary`; `gstr2b/auth/api/gstr2b/getdata?rtnprd=` (large 2B read in parts) | Needs the dashboard hop first (`gstr2b_pull_dash`) so the 2B host has a session. | `gst_filed_returns` | **Custom** |
| `gstr2a2b_pull` | 2A vs 2B report's Pull: one login, per month the 2A and/or 2B in `job.want`. | As the two above | — | `gst_filed_returns` | **Custom** |
| `twob` | Import 2B: download the GSTR-2B Excel and hand it to the app's own parser. | Dashboard (select by text, Search, GSTR-2B tile **Download** by text) → `gstr2b.gst.gov.in/gstr2b/auth/gstr2bdwld` → "Generate Excel" (by text) → "click here" | File caught by `chrome.downloads.onCreated` and re-fetched by the worker, or a Blob from `inject.js`; result in `chrome.storage` `gstk_twob_result`, picked up by `appbridge.js`. | App imports into `twob_import_docs` (Import 2B). | **Custom**: `waitForDownload` + `deliverToApp` (upload the file so the app's parser reads it). Manual substitute: `gstr2b-excel` (person drives; file saved, not imported). |
| `twoa` | GSTR-2A Excel, as `twob`. | Dashboard 2A tile → download page; ledger-style `#sumlg_frdt` / `#sumlg_todt`, pagination | The extension says itself the 2A download page is **unverified**. | App import | **Custom**; no template (unconfirmed live). |
| `revrclm_pull` | Credit Reversal and Re-claimed statement. | `returns/auth/internalapi/getRevRclmDetls?fdate=&tdate=` | — | `gst_credit_reversal_reclaim_entries` | **Custom** |
| `rcmliab_pull` | RCM Liability / ITC statement. | `returns/auth/internalapi/getRcmDetls?fdate=&tdate=` | — | `gst_rcm_liability_itc_entries` | **Custom** |

### 3c. Ledgers and payments

| Mode | What it does | Portal pages / APIs | Specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `ledgers` (and no mode: the old full chain) | GST Receivable / Suspended Reco Pull: credit ledger opening + reversal ledger closing for a month. | `returns/auth/ledger/detailedledger`, `…/revreclaimdetledger` | Date pickers `#sumlg_frdt` / `#sumlg_todt` are **readonly**: native value setter, readonly removed, input/change/keyup/blur; GO = `button.btn-primary.mar-0`; waits for "from … To …" text to match; header GSTIN check (`headerShowsOther`). | RPC `reco_record_pull`; `gst_credit_ledger_transactions` | **Custom** (date setting a plain `fill` will probably not do; checked reading). Manual substitute: `ledgers`. |
| `creditledgertxn` | Credit ledger transactions only. | `…/ledger/detailedledger` (same scrape) | As above. | `gst_credit_ledger_transactions` | **Custom**. Manual: `ledgers`. |
| `liabilityledger` | Electronic Liability Register. | `returns/auth/api/retdtl?fdate=MMYYYY&to_dt=&gstin=` from `…/ledger/taxdetailedledger` | — | `gst_liability_ledger_entries` | **Custom**. Manual: `liability-ledger`. |
| `cashledger` | Electronic Cash Ledger. | `payment.gst.gov.in/payment/auth/api/cashdetls?fdate=&tdate=` from `payment/auth/ledger/detailedledger` | Crosses to `payment.gst.gov.in` (shared cookie). | `gst_cash_ledger_entries` | **Custom**. Manual: `cash-ledger`. |
| `challans` | Challan history since 07/2017. | `payment/auth/challan/getlist?fm_dt=&to_dt=&gstin=` from `payment/auth/challanhistory` | 150-day windows (portal refuses 6 months, PMT9071). | `gst_challans` | **Custom**. Manual: `challan-history`. |
| `taxpayerprofile` | Registration details + registration certificate. | POST `services/auth/profile/detail`; `services/auth/api/get/regcert` → `services.gst.gov.in/document/<docid>/<applnId>` | Certificate by API, not by a page button. | `gst_taxpayer_profile`; PDF in storage (`regcert/<client>.pdf`) | **Custom**. Manual: `taxpayer-profile` (no certificate download template: the page's own download control is not in the extension, unconfirmed). |

### 3d. Notices and litigation

| Mode | What it does | Portal pages / APIs | Specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `notices` | Notices & Orders, case folders and their PDFs. | `services/auth/notices`; `services/auth/api/get/notices`; `litserv/auth/api/case/folder`, `…/folder/items`, `…/case/task/get`; `downloadhb/download/new?docId=`; `services.gst.gov.in/document/…`; GSTR-3A `returns/auth/api/gstr3a/summary?defaulter_id=` | GSTR-3A needs a **Referer rewrite** (`declarativeNetRequest`); cross-origin PDFs fetched by the worker; fresh-only (`knownDocs`); run ledger. | RPC `sync_ingest` (`gst_notices`, `gst_case_folder_items`, …), `sync_runs` / `sync_run_items`, storage, `client_sync_log` | **Custom**: `portalFetch` + `crossOriginFetch(referer)` + `uploadFile` + `ingest`. Manual: `notices-page`. |
| `notices_bundle` | Notices "Sync All": notices → refunds → refund documents → applications → DRC-03 → profile → challans for one client. | All of 3d + profile + challans | Long chain in one session. | As each part | **Custom** |
| `refunds` | Refund applications. | `litserv/auth/api/case/search` (caseTypeCd `RFUND`) | — | `sync_ingest` → `gst_refund_applications` | **Custom**. Manual: `case-search`. |
| `refund_docs` | Each refund case folder's documents. | `litserv/auth/api/case/folder(/items)`, `downloadhb/download/new` | Also patches notices needing a PDF / officer. | `gst_case_folder_items`, `patchRefundDocument`, storage | **Custom** |
| `drc03` | DRC-03 filings. | `litserv/auth/api/case/search` (`ADJVP`), `downloadhb` | — | `sync_ingest` → `gst_drc03_filings` | **Custom**. Manual: `case-search`. |
| (`applications`, a step of the bundle) | Other applications (LUT etc.). | case search / folder APIs | — | RPC `sync_ingest_applications` | **Custom** |

### 3e. Annual return

| Mode | What it does | Portal pages / APIs | Specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `gstr9_pull` | GSTR-9 system-computed and filed figures. | `returns2/auth/annualreturn` → `/returns2/auth/gstr9/dashboard`; `returns2/auth/api/gstr9/details/calc`, `…/gstr9/getDetails?sec_name=`, `api/formdetails?rtn_typ=GSTR9` | Answers the GSTR-9 questionnaire and presses NEXT; `inject.js` copies the page's own JSON answers. | `gst_filed_returns` | **Custom** (needs `inject.js` in the page) |
| `gstr9_8a_pull` | GSTR-9 Table 8A document file. | Annual return page, 8A download button | Large 8A prepared in the background: retries each minute up to an hour; the ZIP is caught by `chrome.downloads` and read back through an **offscreen** page. | `gst_filed_returns` (`GSTR9_8A`, `gstk-8a-pull-v1`) | **Custom**: `waitForDownload` + read file + `ingest` |
| `annual_status_pull` | GSTR-9 / 9C filed status per FY. | `returns2/auth/annualreturn`, `api/formdetails` | Read only. | `gst_filed_returns` (`GSTR9_STATUS`, `GSTR9C_STATUS`) | **Custom**. Manual: `annual-return`. |
| `annual_pdf_pull` | The filed GSTR-9 / 9C PDF. | Annual return page → View → "DOWNLOAD FILED GSTR-9 (PDF)" (by text) | Blob capture + PDF check. | Storage + `gst_filed_returns` (`GSTR9_PDF`, `GSTR9C_PDF`) | **Custom**. No download template: the view page's address and button are matched by text only (unconfirmed for steps); the person can use `annual-return`. |

### 3f. E-invoice and vendor lookups

| Mode | What it does | Portal pages / APIs | Specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `einvoice_pull` | The month's e-invoice details for the GSTR-1 page ("keep, don't re-send"). | Dashboard → GSTR-1 → "Download details from e-invoices" (by text) → Excel; `api/offline/download/generate` | Confirm dialog by text; file read in the page. | `einvoice_docs` (worker upsert) | **Custom** |
| `einvoice_year_pull` | A FY's e-invoice details, month by month. | As above per month | Resumes at the month reached after a dropped session. | Reports page imports → `einvoice_docs` | **Custom** |
| `gstin_search` | Vendor GSTIN Risk report: Search Taxpayer for up to 500 GSTINs. | `services/auth/fowelcome` → `services/auth/searchtp` (believed), else public `services/searchtp` (asks a CAPTCHA, typed by a person); `#for_gstin`, `#lotsearch` | Run ledger with heartbeat; CAPTCHA waits 3 min. | `vendor_gstin_lookups`, `vendor_lookup_runs` | **Custom** |
| `einvoice_status` | IRP "e-invoice enabled?" lookups; **no portal login**. | `einvoice1.gst.gov.in/Others/EinvEnabled` (extension says "not confirmed live"; live layout read since 0.19.7) | CAPTCHA on the IRP page filled by a person or the CAPTCHA extension, never solved. | `vendor_einvoice_lookups` | **Custom** |

### 3g. Writes to the portal (push / upload)

| Mode | What it does | Portal pages | Specials | Saves to | Verdict |
|---|---|---|---|---|---|
| `gstr1_upload` | Upload the app's GSTR-1 JSON (or file Nil). | Dashboard → GSTR-1 tile → `returns/auth/gstr1/offlineupload` | `input[type=file]` set from a JSON in the job; waits for processing; reads Upload History `table tr`; once-only guard. | `gstr1_upload_versions`; app page; `mark_filing_pushed` (Nil) | **Custom**: `setFileInput` + result reading + `ingest`. Keep in the extension until the Helper is proven. |
| `gstr1_refresh` | Read the latest GSTR-1 error report. | Same upload page | — | App page | **Custom** |
| `gstr3b_push` | Fill GSTR-3B Tables 3.1 and 4 from the app and SAVE (never file). | Dashboard → GSTR-3B → form | Row-by-row fills, AngularJS digests, popups closed by text; gate `gstr3b_push_gate`; identity check is mandatory. | Push History (`recordGstr3bPush`) | **Custom**. Keep in the extension. |

## 4. Infrastructure features (not modes)

| Feature | Where | Helper equivalent |
|---|---|---|
| App ⇄ extension messaging | `appbridge.js` | The Helper's own `helper-api` + Realtime broadcast (`HELPER_INTEGRATION.md`). |
| Pull queue (one Pull's jobs in a row) | `background.js` `pullQueueNext` | `helper_jobs` queue. |
| Scheduled runs in Chrome | `runner.js` (+ CAPTCHA extension) | None: Helper runs are attended (no CAPTCHA filler). |
| "Type the CAPTCHA" desktop notice | `chrome.notifications` | Electron `Notification` / focus the window. |
| Device pairing and key | `background.js`, `x-gst-device` | Helper device token (`extension_devices.kind = 'helper'`). For custom data actions the database must accept the Helper's device for the same writes (unconfirmed: check `gst_session_user_id()` / device checks accept `kind = 'helper'`). |
| Password refusal memory | `pwRefusal*`, `loginIssueSet` | Only with a custom `portalLogin` action. |

## 5. Templates written (`helper/templates/`)

| File | Kind | keepOpen | Replaces / helps |
|---|---|---|---|
| `gst-portal-login.json` | navigation | yes | `login` |
| `returns-dashboard.json` | navigation | yes | `filing` (person picks the period and presses Prepare Online) |
| `notices-page.json` | navigation | yes | `noticeopen` |
| `ledgers.json` | navigation | yes | manual credit ledger (`ledgers`, `creditledgertxn`) |
| `cash-ledger.json` | navigation | yes | manual `cashledger` |
| `liability-ledger.json` | navigation | yes | manual `liabilityledger` |
| `challan-history.json` | navigation | yes | manual `challans` |
| `taxpayer-profile.json` | navigation | yes | manual `taxpayerprofile` |
| `case-search.json` | navigation | yes | manual `refunds` / `drc03` |
| `annual-return.json` | navigation | yes | manual `annual_status_pull` / `annual_pdf_pull` |
| `filed-return-pdf.json` | download | no | manual `returnpdf` (PDF saved, not checked or recorded) |
| `gstr2b-excel.json` | download | no | manual `twob` (Excel saved, not imported) |

All start with the same login steps. Selectors used are only those the
extension or agent uses: `#username`, `#user_pass`, `#sumlg_frdt`, `select`
(the dashboard / e-Filed Returns / Annual Return pages wait for one),
`table tbody tr` (e-Filed Returns results). The period `<select>`s are left
to the person because the extension picks them by option text, not by a
selector. Unconfirmed live: the cash and liability ledger pages' own fields
(no `waitForSelector` there), `url_contains:gstr2b` for the 2B download
page, and whether Electron's `will-download` catches the e-Filed Returns PDF
(a Blob built in the page) and the 2B Excel (a direct file link) as a
download in every case.

## 6. chrome.* APIs in use, and what Electron offers

Counts are uses in the source.

| API | content.js | background.js | runner.js | appbridge / popup / offscreen | Electron `session.loadExtension` | Native Electron equivalent for a shim |
|---|---|---|---|---|---|---|
| `runtime.sendMessage` / `onMessage` | 6 | yes | — | 14 / 1 | Supported | IPC (`ipcRenderer.invoke`) |
| `runtime.getManifest`, `id`, `lastError`, `getURL` | 3 | yes | — | yes | Supported | Constants |
| `runtime.getContexts` | — | 2 | — | — | Not supported | Not needed |
| `runtime.onStartup` / `onInstalled` | — | — | 2 / 2 | — | Supported | App start |
| `storage.local` | 14 | 65 | 1 | 16 / 3 | Supported (local) | JSON file / memory in main |
| `storage.onChanged` | 13 | — | 1 | 3 / 1 | Supported | Event over IPC |
| `storage.session` | — | — | 4 | — | Unconfirmed | Memory map |
| `tabs.create` / `update` / `get` / `query` / `remove` / `onRemoved` / `onUpdated` | — | 15 / 4 / 2 / – / – / 2 / – | – / 3 / 2 / 2 / 3 / 2 / 5 | popup | Partial: no `create`, no tab strip | The Helper window (`webContents`) |
| `windows.create` / `update` | — | 2 | 1 | popup | **Not supported** | `BrowserWindow` |
| `downloads` (`onCreated`, `onChanged`, `search`) | — | yes | — | offscreen | **Not supported** | `session.on('will-download')`, `DownloadItem` |
| `offscreen.createDocument` | — | 1 | — | — | **Not supported** | Not needed: main reads the saved file from disk |
| `declarativeNetRequest` | — | 2 | — | — | **Not supported** | `session.webRequest.onBeforeSendHeaders` (set Referer) |
| `alarms` | — | yes | yes | — | **Not supported** | `setInterval` in main |
| `notifications` | — | yes | — | — | **Not supported** | `Notification` |
| `idle` | — | — | yes | — | **Not supported** | `powerMonitor.getSystemIdleState` |
| `extension.isAllowedFileSchemeAccess` | — | 2 | — | — | — | Not needed |

The "Electron" column follows Electron's documented list of supported
extension APIs (runtime, storage, tabs in part, scripting in part,
webRequest, i18n, management, extension); recheck it against the pinned
Electron (`helper/package.json`: 45.x) before relying on it, MV3 service
worker backgrounds especially. The practical point: **content.js itself
needs only `runtime.sendMessage`, `runtime.getManifest`, `storage.local` and
`storage.onChanged`**; everything Electron cannot provide lives in
`background.js`, `runner.js` and `offscreen.js`, and each has a native
Electron equivalent in the Helper's main process.

## 7. Recommended path for the data pulls

**(a) Re-implement each pull as custom Helper actions** (`portalFetch`,
`ingest`, `crossOriginFetch`, `uploadFile`, `setFileInput`, …).

- Plus: small, typed, testable actions; no extension code in the Helper.
- Minus: 36 features and ~9,000 lines of hard-won portal behaviour (session
  bounces, identity check, password refusals, the 2B in parts, GSTR-9
  questionnaire, 8A retries, fresh-only notices, PDF checks, run ledgers,
  every "confirmed live" fix in `CHANGELOG.md`) would be rewritten and then
  kept in step twice. Each rewrite is a new chance of saving the wrong
  client's or the wrong month's figures. The tests in `extension/test/`
  would not cover the copy.

**(b) Load the existing `content.js` into the Helper window with a small
shim**, so one code base serves both.

- Helper preload (isolated world) defines `chrome.runtime.sendMessage`,
  `getManifest`, `lastError`, `storage.local.get/set/remove` and
  `storage.onChanged` over IPC; injects `vendor/jspdf`, `db.js`,
  `filedpdf.js`, `content.js` on every `*.gst.gov.in` load (`dom-ready`, as
  `document_idle`), and `inject.js` in the main world at document start
  (`webFrame.executeJavaScript` from the preload).
- Helper main runs the **handler table of `background.js`** (the `gstk` fns
  that write to Supabase) with a small `chrome` stub for what it touches:
  `storage` (file), `tabs` (the Helper window), `downloads` (`will-download`),
  `declarativeNetRequest` (`webRequest` Referer rule), `notifications`,
  `alarms`. `fetchCrossOriginAsBase64` becomes `session.fetch` with the
  window's cookies. `runner.js`, `appbridge.js`, `popup.js` and
  `offscreen.js` are not loaded.
- A template needs one custom step, e.g.
  `{"action":"extensionJob","mode":"gstr3b_pull","periods":["{{month}}/{{year}}"]}`,
  which writes the job (`clients[0]` from the Helper job's client,
  `step:'login'`) into the shim's storage and opens the login page; from
  there `content.js` runs exactly as in Chrome, and the person types the
  CAPTCHA.
- Before this works: the database must accept the Helper's device key for
  the same writes as the extension's (`x-gst-device`, `kind = 'helper'`),
  and `background.js` must be split so its handler table can be `require`d
  without its Chrome-only top level (it registers listeners and DNR rules at
  load). That split is the only change to the extension, and it is
  behaviour-neutral for Chrome.

**Recommendation: (b).** Templates cover the hand-offs (3 features) and the
manual "open the page / save the file" substitutes; the 36 data features run
through one `extensionJob` action on the shared `content.js`. Start with one
read-only pull (`gstr3b_pull` or `cashledger`) to prove the shim, then the
notices chain; leave the two portal writes (`gstr1_upload`, `gstr3b_push`) in
the Chrome extension until the Helper has run the reads for a while.

## 8. Counts

| Verdict | Features |
|---|---|
| Template (steps only) | 3: `login`, `noticeopen`, `filing` |
| Needs custom helper action | 36: `returnpdf`, `twob`, `twoa`, `gstr3b_pull`, `gstr1_pull`, `gstr1_full_pull`, `gstr1_json_pull`, `gstr1a_pull`, `gstr2a_pull`, `gstr2b_pull`, `gstr2a2b_pull`, `revrclm_pull`, `rcmliab_pull`, `ledgers`, `creditledgertxn`, `liabilityledger`, `cashledger`, `challans`, `taxpayerprofile`, `notices`, `notices_bundle`, `refunds`, `refund_docs`, `drc03`, `applications` (bundle step), `gstr9_pull`, `gstr9_8a_pull`, `annual_status_pull`, `annual_pdf_pull`, `einvoice_pull`, `einvoice_year_pull`, `gstin_search`, `einvoice_status`, `gstr1_upload`, `gstr1_refresh`, `gstr3b_push` |
| Of those, with a manual step template substitute | 13: `returnpdf`, `twob`, `ledgers`, `creditledgertxn`, `liabilityledger`, `cashledger`, `challans`, `taxpayerprofile`, `notices`, `refunds`, `drc03`, `annual_status_pull`, `annual_pdf_pull` (see §5; these open the page or save the file and never feed GST Keeper) |
