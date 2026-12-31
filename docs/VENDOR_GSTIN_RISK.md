# Vendor GSTIN Risk Report

Reports Hub → GSTR-2A/2B Reports → **Vendor GSTIN Risk Report** (`vendor-gstin-risk`,
one client, the FY of the month picked, `periodScope: 'fy'`). One row per supplier
GSTIN with **one conclusion**, the ITC in question, what was found, what to do and what the
checks settled, then the evidence columns (29 in all); the work lists grouped by question;
the invoices to open; how each vendor was checked. The positions in §4 are **the firm's
elected positions, set by engineering judgement, not confirmed in a firm sign-off**; change
them in `src/lib/vendorRisk/rules.ts` and here together.

**Rebuilt on 29 Dec 2026: investigate first, ask last.** The firm found the report "asking
humans to verify so many unnecessary things without investigation". Read on the firm's own
59 clients for FY 2025-26 (6,259 vendor rows), the bands of before (Critical / High / Medium
/ Low / No Data) flagged 2,843 vendors and left 1,164 "No Data"; the causes were a missing
IRN taken as a fault whatever its size, the first two months of every quarterly filer read
as not filed (598 vendors), no use of the months after March, and missing data shown as a
risk. The rules below replace them.

## 1. Code

| Part | File |
| --- | --- |
| GSTIN structure and check character (pure) | `src/lib/vendorRisk/gstin.ts` |
| The five conclusions, the seven checks, the findings (check, label, provision), thresholds, limitations (pure data) | `src/lib/vendorRisk/rules.ts` |
| Engine (pure: plain data in, rows and summary out) | `src/lib/vendorRisk/engine.ts` |
| E-invoice eligibility and ITC risk (pure: threshold eras, exempt classes, per-vendor judgement) | `src/lib/vendorRisk/einvoice.ts` (§7) |
| Reads, the vendor master upload and the vendor lookup sheet upload | `src/lib/vendorRisk/load.ts` |
| ReportTable for the Big4 Excel / PDF | `src/utils/vendorRiskReports.ts` |
| Preview (tabs: Act now, Your decision, Pull needed, Vendors, summary, the rest) | `src/components/reports/views/VendorRiskView.tsx` (`viewKind: 'vendor-risk'`) |
| Phone: the two work lists as cards under the report's figures (no Pull) | `src/components/reports/VendorRiskPhoneList.tsx`, shown by `ReportsPhone` |
| Pull (the FY's missing 2A / 2B, then Search Taxpayer; the run ledger) | `src/lib/vendorRisk/gstinSearchPull.ts` (below) |
| Checks | `node scripts/verify-vendor-risk.mjs` |

## 2. Sources

Every finding names its source and date (the Source column of the work lists), and the
Data Source column lists every source the row read.

- **Vendor universe.** Each `ctin` of the FY's portal GSTR-2A / 2B (April to March,
  `gst_filed_returns`, read by `src/lib/itcReco/sources.ts`), `twob_import_docs`,
  `books_register`, the open items of `bills_not_in_2b` / `bills_not_in_books` and the
  uploaded vendor master (`vendor_master_entries`). The client's own GSTIN is left out.
  A vendor only in the master is a row with "No purchases seen in FY".
- **Months held in part (26 Dec 2026).** A large 2B saved as its summary only counts as
  not pulled, with the reason; a 2A that missed suppliers is named incomplete; both are
  asked again by the next Pull. 2B ITC and prior purchases count an amended document by
  its change only (`Statement.offsets`), and a credit note as minus.
- **Names.** Vendor master, else the books (most frequent), else the 2B / 2A trade name.
- **Portal lookups.** `vendor_gstin_latest` (one row per GSTIN), from the extension's
  Pull or from an uploaded vendor lookup sheet (§6). When the view is not there
  (migration not applied) or a GSTIN has no row, the registration fields read
  "Not retrieved — <reason>" (§6: never a blank cell); the row is Pull needed only where
  the ITC is worth it and GSTR-2A does not settle it (§4).
- **Filing.** The lookup's filing table; else 2A / 2B (`cfs`, `cfs3b`, `supfildt`) and
  the GSTR-2A vs 2B reconciliation reasons (`NOT_FILED_BY_SUPPLIER`, filed after the
  cut-off, `VALUE_DIFFERENCE`), run per FY month with `reconcile2A2B` where both are pulled.
- **2B matching.** The ledgers as open at the year end (`openAtYearEnd`), read on to today's
  month: an entry reclaimed or booked since is settled, and the month is named. `nearDocs`,
  the 2A / 2B of February and March before the FY and April to June after it, are evidence of
  late reporting and later filing, never purchases of the year; 2B's
  `itcavl = N` and Rule 37A reversal entries.
- **E-invoice.** The lookup's turnover slab and e-invoice flag; the IRP e-invoice status
  check or the firm's own record per GSTIN (`vendor_einvoice_latest`, `einvLookups`; failed
  checks `einvErrors`; runs `einvRuns`, kind `einvoice_status`); the client's own purchases
  from the vendor (taxable value in 2A / 2B, this FY and, where read, `priorPurchases`);
  IRNs on the vendor's 2A / 2B / Import 2B documents. Thresholds by date: `EINVOICE_ERAS`
  (`src/lib/vendorRisk/einvoice.ts`, §7).
- **Vendor master upload.** `.xlsx` / `.xls` / `.csv`; the header row (any of the first
  25 rows of a sheet) needs a GSTIN column and a name column, a code column is optional;
  repeated GSTINs kept once; it replaces the client's earlier upload (new rows written
  first, then the earlier ones removed).

## 3. The GSTIN itself (`gstin.ts`)

The GSTN mod-36 check character (the same algorithm as `src/lib/gstr1/validate.ts` and
`notice-ai/gstin.ts`), the state code (01–38, 97, 99), the PAN and its holder status
(4th character), the 13th character (registration number under the PAN). Kinds by
shape: normal (14th `Z`); TDS deductor (TAN-shaped, 14th `D`) and UIN / NRTP (the GSTR-1
offline tool's formats); **TCS (14th `C`) and OIDAR (`99…OS…`) are heuristics**, said as
"appears to be". Composition, casual, SEZ or ISD cannot be told from the shape. Several
GSTINs under one PAN are noted as "Multiple registrations" (never a risk by itself).

## 4. Positions (elected)

**The five conclusions** (`Conclusion`; a vendor takes the highest of its findings, else Cleared):

| Conclusion | Meaning |
| --- | --- |
| Act now | The evidence held shows ITC at risk; the step and the amount are named |
| Your decision | The app checked what it holds; one question is left that only a person can answer |
| Pull needed | Data the app can fetch is missing: never a question, never a risk of the vendor |
| Monitor | Known and small, or no longer open to action; totalled, no work asked |
| Cleared | Every check passed, and the row says on what evidence |

**The seven checks** (`CHECKS`) run on every vendor; each leaves its words in "How each was
checked", passed or not. **Thresholds** (`rules.ts`): a person is asked from ₹25,000 of ITC
(`MATERIAL_TAX`); from ₹1,000 (`MATERIAL_FLOOR`) where the answer is already in hand or a loss
is proven, or for bills not reported that are 10% of the vendor's ITC in the books
(`MATERIAL_SHARE`); a lookup goes stale after 90 days only while the year is open.

1. **GSTIN and name.** An invalid GSTIN is matched to the right one by the same bill (number
   and tax) or by a character or two, and named. A name that differs is no question when a
   booked bill stands under that GSTIN in 2A / 2B, or when ours is its initials.
2. **Registration, by invoice date.** Only documents dated on or after the cancellation or
   suspension count, net of their credit notes; a vendor cancelled after its last invoice is
   Cleared. A past-dated cancellation alone does not defeat ITC, unpaid tax does
   (s.16(2)(c)); a suspended person may not issue a tax invoice (rule 21A(3)). With no lookup,
   GSTR-2A's own `dtcancel` is used, and a 2A pulled after the year with no such date settles
   the point below ₹25,000 (the portal printed one for each of the 44 cancelled suppliers
   checked): a pointer, so above that a lookup is still pulled.
   Every cancelled or suspended vendor, Cleared ones too, is listed on **Cancelled and
   suspended** (tab, phone, Excel, PDF; 31 Dec 2026) with its date and the purchases after it:
   being Cleared must never make a cancelled vendor invisible.
3. **Composition.** The portal gives today's scheme, not the date of opting in, so that date
   is the only question.
4. **GSTR-3B and rule 37A** (`judge3B`). A quarterly filer's first two months stay "N" for good
   and are read by the quarter's month. A return is also taken as filed when the vendor filed a
   later one: s.39(10), and rule 59(6) for a GSTR-1 / IFF; both are inferences and are worded
   so. "Not filed" needs the quarter's own month, or a monthly filer's, with nothing later.
   Reversal (Act now) only from data seen after 30 September following the FY; before that the
   vendor is asked to file by the date; older data is a Pull. What cannot be seen is Pull needed,
   never "not filed".
5. **Bills not in 2B** are looked for in every pulled 2A / 2B: by number, by digits with the
   same tax within 45 days, by date and tax, then under other GSTINs. The same amount in another
   month (rent) is not a match, nor is a document another booked bill holds. Found = the place
   is named and only the link is asked. Not found = the vendor is chased until 30 November
   following the FY (s.16(4)), after that the tax is recovered or charged off.
6. **2B not booked** is a matter of the books; asked only while the time limit is open.
7. **E-invoice:** §7.
8. **ITC for the year** is the vendor's ITC available in the year's 2B less credit notes (until
   29 Dec 2026 credit notes were added by mistake), else in the books. **ITC in question** is
   what the points at the row's own conclusion turn on, the same documents never twice. It is
   the ITC involved, not what was claimed or already reversed.

Law checked on 29 Dec 2026. Primary: rule 59(6) (CBIC), rule 48(4) / (5) and Notification
10/2023-CT, the portal manual on IRNs going blank. From secondary reports only: the Supreme
Court's order of 24 Jul 2026 on s.16(2)(c), and the High Courts on past-dated cancellation.

## 5. Limitations

Printed on the report (`LIMITATIONS` in `rules.ts`): a blank IRN is not proof; a filed GSTR-3B
does not show that the tax on your invoice was in it; the amounts are the ITC involved; the
portal's e-invoice flag is a pointer; TCS and OIDAR are told by shape; the cancellation reason
only where the portal shows it.

## 6. No silent gaps (28 Nov 2026)

Seen live on PBW (27 Nov 2026, extension 0.19.2): a Pull that saved nothing left the
report's registration and filing cells blank, with nothing to say whether the lookup
had run, failed or was never asked for. Since then:

- **Every cell the report could not fill says why**, as `Not retrieved — <reason>`
  (`NOT_RETRIEVED`, `lookupGap` / `fieldGap` / `twoAGap` / `filingGap` in `engine.ts`).
  The reasons, most specific first: the lookups view is not there (migration); the
  GSTIN is not a valid one; its last lookup failed (with the portal's or the
  extension's reason and date); the latest run was refused, is stalled (open with no
  heartbeat for 3 minutes, `RUN_STALL_MS`), is still running, or ended before this
  GSTIN (with its stop reason); the last Pull was refused; no Pull yet. A field the
  portal page did not show says so with the lookup's date; a field missing from an
  uploaded sheet names the file. GSTR-2A columns name the months not pulled ("Pull
  fetches it"). A GSTIN the portal does not know reads "Not applicable: the GSTIN was
  not found on the portal". The judgement columns (E-Invoice Applicable / Risk, ITC
  Eligibility) say "Not known yet" with the reason: a gap is never non-compliance.
  Composition is judged only when the taxpayer type was read.
- **Data coverage.** A sheet `Data coverage` (`coverageSheet()` in
  `vendorRiskReports.ts`, an `extraSheets` entry, so in the Excel and the PDF too):
  per field how many vendors have it from the portal, from an uploaded sheet, or not
  retrieved; the FY's GSTR-2A / 2B months pulled and missing; the client's recent
  lookup runs (when, by whom, status, counts, stop reason, a snapshot kept). The KPIs
  add Registration retrieved, Filing data, GSTR-2A months, GSTR-2B months and the
  latest lookup run, and `meta` carries "Latest lookup run". A run refused, stalled,
  failed or stopped, vendors never looked up and months missing are shown as alerts
  above the table (`table.alerts`, `VendorRiskView`).
- **The run ledger** (`vendor_lookup_runs`, migration `20261128120000`): the app
  inserts one row per Pull before it sends the job (`recordRun` on the Pull plan):
  `planned` with the GSTINs asked for and the extension version seen, or `refused`
  (with the reason) when no extension answered or it is older than 0.19.3; a refused
  Pull is also a message that stays on the Reports page until dismissed. The run's id
  goes to the extension as `run_id`; the extension marks it `started`, then `running`
  with its stage, counts and a heartbeat, and ends it `done`, `stopped` or `failed`
  with a snapshot of a page it could not read; a Pull the extension rejected at once
  marks it `failed` from the app. Every lookup row carries `run_id`. RLS open to
  public, with the client allotment guard; `vendor_gstin_latest` is unchanged (no
  `run_id`): the engine reads errors and runs from the tables themselves (`loadLookupErrors`,
  `loadRuns`).
- **The Pull fetches what the report reads** (`planVendorStatements`): the FY's GSTR-2A
  and GSTR-2B months not yet pulled (or due again, never a month the portal said is not
  generated) go first, as one `gstr2a2b_pull` with `want` on 0.13.0+ (else one pull per
  return); then the lookups. Only the lookups need 0.19.3; an older extension still
  pulls the statements and its lookup part is refused and recorded.
- **What the report needs goes first** (`neededFirst`, 29 Dec 2026): the engine's
  `pullGstins` (an open point of enough ITC turns on the registration or the filing table),
  the largest ITC first, then the missing, then the stale. **Pull only what is needed** (the
  Pull action `REPULL_MISSING`, called Re-pull missing before) asks just those. A GSTIN
  already answered is needed only for its filing table, so an extension before 0.21.14
  (`FILING_TABLE_VERSION`), which cannot read it, is not sent back for it.
- **Upload vendor lookup sheet** (a second upload of the report, `uploads: [...]` on the
  catalog entry; `parseVendorLookupSheet` / `uploadVendorLookupSheet` in `load.ts`): for
  when the portal cannot be reached. Columns (`LOOKUP_SHEET_COLUMNS`, headers matched
  loosely, within the first 25 rows): GSTIN, Legal name, Trade name, Status,
  Registration date, Cancellation date, Taxpayer type, Constitution, Address, Last
  GSTR-1 filed, Last GSTR-3B filed, e-invoice (Yes/No); GSTIN and at least one other
  needed; invalid and repeated GSTINs dropped. Each row is a `vendor_gstin_lookups` row
  with `source = 'manual_upload'`, `status = 'ok'`, `filings` NULL and the file, sheet,
  row and the last-filed dates in `payload`. The Data Source column reads "Uploaded
  sheet (file, date)"; its last-filed dates are shown but never read as a filing table
  (no filing finding from a sheet). A later Pull's portal row replaces it as the latest.

Checks: `node scripts/verify-vendor-risk.mjs` (Coverage, Lookup sheet, Lookup queue,
Layout), `node scripts/verify-report-pull-plans.mjs` (section 6c).

## 7. E-invoice assessment (29 Nov 2026)

Each vendor GSTIN gets an "E-Invoice Eligibility & ITC Risk Assessment"
(`judgeVendorEinvoice` in `src/lib/vendorRisk/einvoice.ts`, called by the engine; the row's
`einv`). It fills the three e-invoice columns of the Vendors sheet (which keeps its 26
columns together) and the **E-Invoice Assessment** sheet (one row per vendor: GSTIN,
name, applicability, basis, liable from, threshold in force, IRP enablement with its check
date, exemption, approaching / next FY, invoices without an IRN and the tax on them, what to
do, source; Excel only). Data coverage carries the IRP rows and the IRP check runs.

**The law.** Rule 48(4): an invoice dated D must go through the IRP when the supplier's
aggregate turnover in ANY preceding FY from 2017-18 exceeded the limit in force on D
(`EINVOICE_ERAS`, `thresholdOn(date)`):

| From | AATO above | Notification |
| --- | --- | --- |
| 01-Oct-2020 | ₹500 crore | 13/2020-CT as amended by 61/2020-CT and 70/2020-CT |
| 01-Jan-2021 | ₹100 crore | 88/2020-CT |
| 01-Apr-2021 | ₹50 crore | 5/2021-CT |
| 01-Apr-2022 | ₹20 crore | 1/2022-CT |
| 01-Oct-2022 | ₹10 crore | 17/2022-CT |
| 01-Aug-2023 | ₹5 crore | 10/2023-CT (current) |

From 01-Apr-2025 a supplier with AATO ≥ ₹10 crore may not report an invoice to the IRP
more than 30 days after its date (GSTN advisory): a remark only, never a finding
(`IRP_30_DAY_RULE`). An invoice that should have been an e-invoice and was not is not an
invoice (rule 48(5)), so the ITC on it is at risk (s.16(2)(a), rule 36(1)).

**Positions (the firm's elected defaults, engineering judgement, not a firm sign-off):**

1. **Turnover evidence, one FY each.** The Search Taxpayer slab (its FY where the
   extension appends "(FY 2024-25)", else read as the year before the report's FY, and
   said so); the client's own purchases from the vendor in a FY (taxable value of its B2B
   invoices and debit notes less credit notes in 2A / 2B, amendments left out): a floor of
   the vendor's AATO, so above the limit it **proves** liability from the next FY. Evidence
   of a FY decides only invoices of later FYs (`requiredOn`).
2. **A slab's lower bound equal to the limit counts as above it** ("5 Cr to 25 Cr" makes a
   vendor liable from 01-Aug-2023); purchases must be strictly above the limit.
3. **Applicability.** Required (proven) when a preceding year's evidence exceeds the limit in
   force; liable from the first date the evidence proves (`liableFromDate`), shown "or earlier".
   Required (indicated) when the portal's e-invoice flag says Yes or IRNs are seen on its
   documents: a strong pointer, worded as one (GSTN enables GSTINs on returned turnover; the
   flag is not proof of liability). **Not required** when the slab is wholly at or below the
   limit, or the flag says No and no document carries an IRN. Otherwise not known yet.
4. **Exempt classes** (Notification 13/2020-CT para 2 as amended; 71/2020 cinema, 13/2022
   government): SEZ unit (not developer), insurer / banking company / financial institution
   incl. NBFC, GTA, passenger transportation, multiplex cinema admission, government
   department and local authority. Taken from the firm's own record (`exemption` on
   `vendor_einvoice_latest`, authoritative), the portal's taxpayer type or constitution, or a
   **portal legal name with Bank or Insurance** (words that need a licence: Banking Regulation
   Act s.7, Insurance Act s.3; from knowledge, not looked up). A PSU, statutory body or SEZ
   developer is **not** exempt (a remark). Any other name or nature of business (finance,
   transport, travels, cinema) is a pointer: with no IRN at all it becomes the one question
   `EINVOICE_EXEMPT_CONFIRM`, and the firm's record ends it.
5. **IRP enablement.** Enabled (date) / Not enabled from the IRP check or the firm's record,
   else why it is not known. **Enabled without proven liability is "voluntary or
   auto-enabled"**; with a slab at or below the limit the vendor is Not required, voluntary.
6. **Invoices without an IRN** (`EINVOICE_NO_IRN`, `EINVOICE_NOT_ENABLED` when the IRP says so):
   B2B invoices and debit notes dated on or after the liability, with no IRN on the 2B, 2A or
   Import 2B copy, leaving out reverse charge, no tax and ITC not available, and never more
   than the vendor's net ITC. **A blank IRN is not proof**: editing an auto-populated invoice in
   GSTR-1 blanks its source, IRN and IRN date (portal manual; that 2A / 2B then show it blank
   is an inference). So the vendor is never called non-compliant: from ₹25,000 the report asks
   for at most five of its largest invoice copies (`OPEN_FIRST`), below that it is only totalled.
7. **Credit notes without an IRN are never an ITC risk** for the client.
8. **Watch.** Purchases above the limit in force on the next 1 April, or at
   `EINVOICE_APPROACH_SHARE` (80%) of it, or a slab reaching up to it: a remark, not a finding.

Checks: §7 of `scripts/verify-vendor-risk.mjs` (each era, Mar vs Apr 2022 for a ₹30 crore
vendor, Jul vs Aug 2023 for a ₹7 crore vendor, SEZ unit, firm record, bank hint, PSU, IRP Not
enabled, voluntary, approaching, next FY, Not retrieved wording, a stalled / failed IRP run,
credit notes, the sheet, summary, KPIs and coverage).

## 8. Answers a person records (31 Dec 2026)

A point the report asks can be answered on it (Record answer on Act now, Your
decision and what waits under Monitor; desktop and phone), and it is then not
asked again. Rules in `src/lib/vendorRisk/decisions.ts`, form
`src/components/reports/VendorAnswerForm.tsx`, database `20261231160000`
(`vendor_risk_decisions`, `vendor_exemptions`, written only by
`vendor_risk_decide`). Elected by engineering judgement, like §4:

- An answer is for one client, year, vendor GSTIN and point. The three e-invoice
  findings are one point: the evidence words the question, the answer is the same.
- **Settled** answers: IRN seen, exempt, corrected in the books, the ITC stands
  (note required), ITC not claimed or reversed (note required), recovered from the
  vendor or charged off. The point leaves the lists; the check says who answered,
  when and why. It is never hidden: the Answers tab and sheet list every one.
- **Waiting** takes a day (within a year): under Monitor until then, asked again on
  it.
- **Asked again** when the ITC under the point has grown by ₹1,000 or more since
  the answer (₹25,000 for "IRN seen"), and the point says why.
- An answer holds for its own year. Last year's is shown beside this year's point.
- **Exempt** is a fact about the vendor: one record for every client and year. Taken
  back anywhere, it is open everywhere. It stands before a lookup sheet's exemption.
- A Pull is never answered away: a finding at "Pull needed" cannot be answered.
- The log is append only. Taking back is a row. The database refuses an answer
  given over one the person has not seen, and saves several vendors all or nothing.
- Who may answer is the duty `decide_vendor_risk` (Settings → User Control → Roles &
  Responsibilities), ticked at the start for the Firm Admin and the GST Manager.
- After a save only the answers are read again; the rest of the report is the data
  it was built from. Several years merged into one report show no buttons.

## The filing table (extension 0.21.14, 29 Dec 2026)

The lookups work live, but no filing table was ever captured: *Show Filing Table* opens a
Financial Year dropdown with **its own SEARCH**. 0.21.14 chooses each FY and presses it, and
keeps only rows it can tie to this GSTIN; an error there leaves the registration row as it is.
**Not confirmed live.** After the first run read `payload.fys`, `payload.note` and
`payload.filing_snap` of a row.

## Search Taxpayer lookup (extension 0.19.0; the page flow since 0.19.2; the run ledger and the public page fallback since 0.19.3)

The report's **Pull** looks up the client's suppliers on the GST portal's
logged-in *Search Taxpayer* and keeps every answer in
`vendor_gstin_lookups` (migration `20261127140000_vendor_gstin_risk.sql`).
A GSTIN's registration is public and the same for every client, so a lookup
row has no `client_id`; `via_client_id` records only whose portal login made it.

### What a Pull asks for (`src/lib/vendorRisk/gstinSearchPull.ts`)

`planVendorGstinSearch({ clientId, periods, extVersion })`:

- **Which GSTINs.** The client's suppliers over the financial year of the months
  picked, from every place the app holds them: each `ctin` in the pulled
  GSTR-2A / GSTR-2B summaries (`gst_filed_returns`), `twob_import_docs.supplier_gstin`,
  `books_register.supplier_gstin` and the uploaded vendor master
  (`vendor_master_entries.gstin`, any upload of the client). Only GSTINs with a
  known shape and a good check character (`checkGstin(...).valid`), never the
  client's own.
- **Only what is stale.** A GSTIN with an `ok` or `not_found` lookup in the last
  30 days (`vendor_gstin_latest.looked_up_at`) is left out; missing ones first (never
  looked up, then an error), then the oldest. With none, all of them again (a refresh,
  said in a note). Pull only what is needed: §6.
- **Statements first.** The FY's missing GSTR-2A / 2B months go before the lookup job (§6).
- **At most 150 a Pull** (each looked up on the portal's page, about 10 to 15 seconds;
  `ReportsPage` waits about 15 seconds a GSTIN);
  the note says how many are left for the next click.
- **Extension version.** The lookup job is left out and the plan says "needs browser
  extension v0.19.3" (`GSTIN_SEARCH_VERSION`, `lookupRefusal`) only when the installed extension is
  older (or did not say its version); the refusal is recorded as a run (`blocked`, §6). `MIN_EXTENSION_VERSION` is unchanged (0.16.0): every other screen
  keeps working with 0.18.7.
- The job is `{ mode: 'gstin_search', periods: [first month of the FY], gstins, label }`;
  `ReportsPage` records the run, then passes `gstins` and `run_id` to the extension with the usual `__gstkPullSection`
  message (with the app user's `actorId`), and re-checks an open preview for
  about 5 seconds a GSTIN.

### What the extension does (`extension/content.js`, `handleGstinSearch`, 0.19.2)

**Seen live with 0.19.1 (27 Nov 2026).** 0.19.0 asked guessed API addresses from
fowelcome: `POST services/auth/api/search/tp` got the portal firewall's HTML
"Request Rejected … Your support ID is …" page, and `.../search/taxpayerDetails`
HTTP 403, which it took for a dropped session: the run stopped after one GSTIN
(0 found, 1 failed, 149 not looked up) with the person still logged in. 0.19.2
lets the portal's own page do the search instead.

1. The client's usual login (CAPTCHA typed by a person, the session identity
   check), then `services/auth/fowelcome`.
2. **The Search by GSTIN/UIN page**: the dashboard menu's own link (an `<a>`
   reading "Search by GSTIN/UIN", or one whose `href` holds `searchtp`), else
   `services/auth/searchtp`, else the public `services/searchtp` (which asks a
   CAPTCHA, see below). Each address is tried once; the one whose form shows is
   kept for the run (and opened again after a re-login).
3. **For each GSTIN, on that page**: typed into the GSTIN box (`#for_gstin`, else
   the visible text box whose id / name / placeholder / ng-model names GSTIN or
   UIN) with input / change / keyup / blur (as `setVal` fills every portal form),
   then Search pressed (`#lotsearch`, else the visible button reading "Search";
   once more after 15 s with no answer, never after a refused request). The result
   is the panel's labels for this GSTIN (the page's text names it, or the labels
   changed) or the page's own JSON for it; "No records found" / "invalid GSTIN"
   in the page's message elements (`.err`, `.alert-danger`, `[role=alert]`, …) or
   its JSON is `not_found`. Then **Show Filing Table** (a button or link reading
   so) and the table read; for each FY of the job that the page's FY dropdown
   offers (`2025-2026` or `2025-26`), that FY is chosen (and a Search / Go next to
   it pressed if the table does not change) and its rows read.
4. **Two sources, merged.** `inject.js` (page world) copies every
   services.gst.gov.in request whose address names search / taxpayer / return
   details (address, method, request body and headers, status, the answer) into
   `sessionStorage.__gstkGS`; the content script reads the copies made since its
   Search press. The JSON taxpayer and filing list are mapped as below; every
   column the JSON does not give is read off the page (label → value, a list's
   items for Nature of Business Activities and the jurisdictions). `payload`:
   `flow` (`page` / `replay`), `page` (the address), `sources` (per column:
   `json`, `page` or `replay`; filings `json`, `page`, `json+page`), `json` (the
   page's requests and answers), `dom.labels` (every label read and its value),
   `dom.filings`, `fys` (each FY: shown / read / not offered), `refused`,
   `replayOff`. An error row keeps the requests seen, the page's messages and a
   text snapshot of the page, so a wrong selector or mapping can be fixed from it.
5. **The faster path.** After a lookup whose details and filing table both came
   as JSON from the page's own `/services/auth/` requests carrying the GSTIN,
   those requests are sent again (same address, method, body and headers, the
   GSTIN swapped) for the next GSTINs. Any answer that is not that JSON (the
   firewall's page, a 403, …) turns this off for the rest of the run and that
   GSTIN is looked up on the page. The public CAPTCHA API
   (`services/api/search/taxpayerDetails`) is never called by GST Keeper.
6. One `vendor_gstin_lookups` row per GSTIN, inserted through the extension's
   usual `/rest/v1` path (`saveVendorGstinLookup` in `background.js`, which sends
   `x-gst-source: extension` and `x-gst-actor` = the job's `actorId`):
   `status` `ok` / `not_found` / `error`, `error` (the reason or the portal's
   words), `looked_up_by` (the app user), `via_client_id`, `extension_version`,
   `payload` as above. `looked_up_at` is the database's clock.

### Runs that went silent (26 Dec 2026, `20261226211000`)

A run whose tab closed never wrote its end. `vendor_lookup_runs_close_silent()` closes
every open run with no word for 2 hours as `stopped`, with the reason, whenever a new run
is asked for. What it had saved stays; the next Pull asks for the rest.

### Guardrails (`gsConf`)

| Situation | What happens |
| --- | --- |
| "Request Rejected" page, HTTP 403 / 404 / 405, an HTML answer to a request | "endpoint refused": the GSTIN is retried once (page reloaded), then an `error` row naming the refusal (and its support ID) and "the session was still open"; the run goes on. Never "session ended". |
| The session really ended | Only on evidence: the tab is on the login / error page, the page shows a login form, or fowelcome (opened to check after a failure on a page that shows no Logout) does. Then the client's usual login runs again, at most twice a run; the lookups resume from the GSTIN not yet saved (nothing is saved twice). A third loss stops the run with the reason. |
| A CAPTCHA on the search page | Never filled or solved. The banner reads "Type the CAPTCHA on the portal page to continue"; Search is pressed only once the box holds what a person (or the firm's own CAPTCHA extension) typed, steady for one poll. Not typed within 3 minutes: an `error` row for that GSTIN, and the next one. |
| No answer | 45 s a GSTIN (a CAPTCHA wait not counted), one retry after reloading the page, then an `error` row and the next GSTIN. |
| A "No records found" left on the page | The page is reloaded before the next GSTIN, so it is never read as that GSTIN's answer. |
| The logged-in page does not answer (0.19.3) | After its retry (not a CAPTCHA left untyped) the GSTIN is tried once on the public `services/searchtp`; `payload.served_by` (`logged_in`, `logged_in_replay`, `public`) and `first_try` record it; an error row names both pages. The next GSTIN goes back to the logged-in page unless two were already served by the public one. |
| The first GSTIN fails on every page (0.19.3) | The run stops at once (`stopped`, the pages named, the snapshot on the run); the rest are not tried. |
| A thrown error (0.19.3) | The run is marked `failed` with the message, stack, GSTIN reached, page and snapshot; the banner says so; the job is cleared. |
| Failures in a row | The run stops after 5 failed lookups in a row, with the last reason; 4 then a success goes on. |
| GST Keeper does not take the rows | Two failed saves stop the run. |
| Pace and progress | 2 to 3 s between GSTINs; the banner shows "n of N" with found / not found / failed. A reload resumes after the last saved GSTIN; Pull again takes what was not reached (still stale). |

**No CAPTCHA is ever solved or bypassed**, and no OCR, solver, proxy or cloud
runner is involved: the CAPTCHA, where the page asks one, is a person's.

### Not confirmed live (27 Nov 2026)

- The logged-in Search by GSTIN/UIN address (`services/auth/searchtp`) and the
  menu text; the page's selectors (`#for_gstin`, `#lotsearch`, the result labels,
  "Show Filing Table", the FY dropdown and whether it needs its own Search) follow
  the public Search Taxpayer page.
- Whether the logged-in page asks a CAPTCHA (handled either way).
- The page's own request addresses and whether a replay of them is accepted (the
  replay turns itself off on the first refusal).
- The "No records found" / "invalid GSTIN" wording (codes `SWEB_9035`,
  `SWEB_9022`, `FO8000` in a JSON answer).

After the first live run, read a row's `payload` (`page`, `sources`, `json`,
`dom.labels`, `snapshot` on an error) and fit the selectors or the label list
(`gsLabelMap`) to it.

### Field mapping (portal key → column)

From the page's own JSON (or a replay of its request). A column the JSON does not
give is read off the page by its label (`gsLabelMap`): Legal Name of Business,
Trade Name, Effective Date of registration, Constitution of Business, GSTIN / UIN
Status, Taxpayer Type, Administrative Office / Other Office (state or centre by
the "(JURISDICTION - STATE / CENTER)" beside it), Principal Place of Business,
Nature of Business Activities, Date of Cancellation, Aggregate Turnover (its FY
from the label), e-invoice where shown; the filing table by its column headers
(Return Type, Financial Year, Tax Period, Date of filing, Status, Mode).

The taxpayer object is the answer itself or its `data` / `taxpayerInfo` /
`taxpayerDetails` / `result` wrapper (a JSON string there is parsed).

| Column | Portal key |
| --- | --- |
| `legal_name` | `lgnm` |
| `trade_name` | `tradeNam` (or `tradeName`) |
| `reg_status` | `sts` (as worded: Active, Cancelled, Suspended, …) |
| `reg_date` | `rgdt`, dd/mm/yyyy → ISO date (an impossible date is NULL) |
| `cancel_date` | `cxdt`, dd/mm/yyyy → ISO date (blank → NULL) |
| `cancel_reason` | `cxRsn` / `cancelReason` / `cnclRsn` (key not confirmed) |
| `taxpayer_type` | `dty` |
| `constitution` | `ctb` |
| `state_jurisdiction` | `stj` |
| `centre_jurisdiction` | `ctj` |
| `address` | `pradr.adr`, else `pradr.addr` parts (`bno, bnm, flno, st, loc, city, dst, stcd, pncd`) joined |
| `nature_of_business` | `nba` (array; a single string becomes one item) |
| `ato_slab` | `aggreTurnOver` + ` (FY ` + `aggreTurnOverFY` + `)` |
| `einvoice_status` | `einvoiceStatus` (a boolean becomes Yes / No), else NULL |
| `filings` | every object with `rtntype` in the filing answer (`filingStatus: [[...]]` or any array): `{ rtntype, fy, taxp, dof (ISO), status, mof }`; `[]` when the answer holds an empty list; NULL when no table was read |

### Tests

`extension/test/23-gstin-search.test.mjs` (the real `background.js`, `content.js`
and `inject.js` against a fake portal with a small DOM and a fake database): the
job carries its GSTINs and no other mode's does; the menu's link, typing, Search,
the result and Show Filing Table; the mapping from the page's JSON and from the
page alone (FY dropdown chosen per FY); the replay, and a refused replay falling
back to the page; "Request Rejected" and a 403 with the person still logged in
never stop the run; a real logout logs in again and resumes; a third session loss
stops; a CAPTCHA waited for (never filled), one never typed giving an error row;
`not_found` and the clean reload after it; five failures in a row stop, four do
not; a database refusing the rows; a resumed run; no search page anywhere;
`inject.js` copying only on services.gst.gov.in; and (0.19.3) the run ledger
(`run_id` on every row, heartbeats, the outcome), the early stop with its snapshot,
the public page fallback, a thrown error marking the run failed, and no search page
ending the run stopped.
