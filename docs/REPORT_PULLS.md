# Reports Hub: Pull asks first, and every report says when its data was pulled

30 Nov 2026. Two complaints: a Pull of a 12-month period sometimes fetched 8, 9 or 10 months without saying why, and the "last pulled" date and time was missing or wrong on many reports.

## Why fewer months ran

1. Each report's planner (`src/lib/reportPullPlans.ts`, `planGstr2a2bPull`, `planGstr8aPull`, `planEinvoiceVsGstr1Year`) fetches **only what is missing**. Months already held were skipped, and nothing said so.
2. A report that reads two returns (GSTR-3B and GSTR-1), or a PAN's other GSTINs, plans several jobs. The extension ran **one job per click**, and the rest were named only in a toast that said "click Pull again".
3. A year report stops at last month (this month's return is not filed yet). So FY 2026-27 has 7 months today, not 12.

## What happens now

**One confirmation for every report** (`src/components/reports/PullConfirmDialog.tsx`, opened by `handlePullSection` in `ReportsPage.tsx`). Nothing is sent to the extension until Start pull. The dialog shows:

- the client, the period range, and the months that cannot be pulled yet;
- month by month, each source the report reads, whether it is held (Pulled, Partly pulled, Last pull failed, Not pulled), and its last pull date and time in IST;
- what this Pull will fetch for each month;
- three choices:
  - **Fetch only what is missing**: the report's own planner.
  - **Re-pull all N months**: every source of every month (`forcedPlan`).
  - **Pick months**: tick months in the list.
- the numbered list of jobs it will run, and any note or blocker from the planner. If the extension is older than 0.20.0, it also says which jobs need another click.

**What a report reads.** The sources come from `src/lib/pullCoverage.ts`: `reportSources` (the catalog's `pull.reads`, else the mode's) and `reportMonthScope` (`pull.monthScope`, else derived from the mode and `periodScope`). Each source's coverage is read from where the pull writes:

| Source | Where it is read from |
|---|---|
| Filed returns | `gst_filed_returns.pulled_at`, judged whole or not by `src/lib/pullState.ts` (below) |
| GSTR-1 JSON | `full_json_pulled_at`, with `_gstk.complete`. |
| E-invoice details | `einvoice_pulls` |
| Ledgers, year statements, challans, refunds, DRC-03 | `gst_pull_status` where the database has it (how the last pull ended), else the rows' own `pulled_at` |
| Year statements | by FY |
| Notices | `client_sync_status` |
| Refunds, DRC-03, profile, challans | latest `pulled_at` |
| Vendor lookups | `vendor_lookup_runs` |

**Pulled or incomplete: one rule (26 Dec 2026).** `src/lib/pullState.ts` (pure, `node --experimental-strip-types scripts/verify-pull-state.mjs`) judges every held return; `src/lib/heldReturns.ts` reads what it needs (never the documents). The dialog, "Fetch only what is missing", the strip on screen and the Excel / PDF Data pulls section all use it:

| Verdict | When |
|---|---|
| Complete | every part the pull should bring is held |
| Incomplete, with the reason | a 2A with suppliers whose invoices, notes or amendments were not read, or without its notes; a large 2B saved as its summary only, or with some files missing; a GSTR-3B pulled as a draft; a GSTR-1 file with sections missing or still being prepared again; figures held whose latest pull failed (`last_error`, or `PULL FAILED` in the status) |
| Failed | the last pull ended in an error and nothing is held; filed on the portal but no figures came; **the figures are of another GSTIN** (`foreignGstin`) |
| Not pulled | never pulled, not filed, or not generated (said in words) |

- Incomplete and failed months are asked for again by the next Pull, and the note names them. A pull is always started by a person, so a month the portal cannot give is not asked in a loop.
- A 2A whose amendment sections (0.21.12) the portal refused is still complete, with a note: those sections are not confirmed live.
- **Another GSTIN's figures.** On 25 Dec 2026 two clients' 2A and 2B were pulled while the portal was signed in as another client (16 months of 2B). The 2B states its GSTIN, so `ownFigures()` takes such a 2B out of the 2A vs 2B, 8A, Vendor Risk and Reply figures, and it is asked again. A 2A states no GSTIN: it cannot be told, so pull it again with the 2B.

**A new add to a report's Pull** must declare `pull.reads` when it reads more than its mode, so the confirmation and the stamps list every source.

## Extension 0.20.0

`__gstkPullSection` may carry a `queue` of further jobs. The extension runs them one after another in the same Pull, logging in again only for another client. It reports `__gstkPullQueueProgress` and `__gstkPullQueueDone`, and `__gstkPullSectionResult.queued`. All-clients runs still take one month per click.

Successful writes to `gst_filed_returns` send `pulled_at`. Failed writes send `updated_at` only.

## Last pulled, in every report

**Database.** Migration `20261130120000_filed_returns_pulled_at.sql` adds `gst_filed_returns.pulled_at`, the last write that brought figures. Its trigger fills `pulled_at` for older extensions and uploads, and never moves it on a failure. The trigger also keeps `updated_at` as the time of the last try. Existing rows are backfilled from `full_json_pulled_at` / `updated_at`.

**Reports Hub.** ReportsPage attaches the coverage to every built table as `ReportTable.pulls`. Every export carries it:

- **Preview header:** a "Data pulled" strip, with month by month detail.
- **Excel:** a "Last pulled" field in the identification strip, and a "Data pulls" sheet.
- **PDF:** the same field, and a "Data pulls" section.

All times are IST, through `src/lib/pullStamp.ts`.

## The filed GSTR-1 file, a year at a time (extension 0.21.3, 12 Dec 2026)

**What went wrong.** The GSTR-1 reports (HSN Summary, Summary, Customer Wise, and the others whose Pull is
`gstr1_json_pull`) read the portal's offline GSTR-1 file. The portal prepares a file it has not prepared
before in up to 20 minutes. Up to 0.21.2 the Pull asked for one month, waited about 90 seconds, wrote
`PENDING` and moved on, so a 12-month Pull walked through every month but saved only those already
prepared: KV Infocom 1 of 12 (9 Dec 2026), Tisha International 1 of 12, Sarkhej Motor Transport 3 of 12,
SBL-GJ stopped at Nov 2025 when its session dropped (11 Dec 2026). It looked like the Pull stopping midway.

**What happens now.**
- Every month of the Pull is asked first (one call each, 1.5 s apart), so the portal prepares them side
  by side. The months still being prepared are asked again every 30 seconds; each is saved the moment its
  file is ready. The Pull waits as long as files keep arriving and gives up 25 minutes after the last new
  file (2 hours at most).
- Each month's row says where it stands as it changes: `PENDING: the portal is preparing the file (asked
  HH:MM IST)`, the file itself (status `Filed`), `NOT FILED / NOT FOUND`, `PULL FAILED: <why>` (after five
  failed asks in a row; a passing fault is tried again), or at the end `PENDING: the portal had not prepared
  this month's file after N min …; Pull again (Fetch missing)`.
- A dropped session logs in again (three times at most) and carries on with the months not yet saved; a
  month saved is never asked again.
- The Reports page shows the Pull month by month while it runs (`PullLiveStatus`: Saved, Portal preparing,
  Not pulled, Waiting; read every 20 seconds), the Pull dialog says what the last Pull said of a month it
  did not bring, and the HSN report's coverage notes carry it too.
- `gstr1_full_pull` (the full-year documents report) no longer saves a month whose section-by-section read
  got no answer at all (every section a web page, as live since 4 Dec 2026); such a record saved before is
  counted as not held (`hollowGstr1`), so Fetch missing asks for it again.
- Test: `extension/test/31-gstr1-json-collect.test.mjs`.

## GSTR-1 Summary Report: the portal's own summary (28 Dec 2026)

**What went wrong.** One client's FY 2025-26 Pull brought 2 of 12 months: two months answered HTTP 404 (the
portal gives the address of a file it prepared days earlier and, it appears, no longer serves) and the rest
stayed `PENDING`. The preview and Excel then printed a "Not built" block for each missing month and no total.

**What happens now.**
- The report's Pull is `gstr1_pull` (`api/gstr1/summary`), which answers at once; no file is waited for.
- A month is read from the filed file when one is held, else from that summary (`sectionsFromPortal`; its
  `ttl_tax` is the taxable value, amendments at `act_*`), else from the books draft, marked as a draft.
  The Pull dialog counts a month as held by either (`gstr1any` in `src/lib/pullCoverage.ts`).
- Several months: the months held added up first, then each month; the missing months are named once, on the
  strip and in the heading; a "Month wise" sheet. A filed month's total keeps its rule (11B not deducted).
- Rate Wise, HSN, Customer Wise and the other reports that need documents still read the file, so they can
  still meet the wait or the 404.
- Test: `node scripts/verify-gstr1-summary-report.mjs`.

## A failed pull keeps what is held (extension 0.21.13, `20261226210000`, 26 Dec 2026)

- **One door for list areas.** `portal_pull_replace(p_area, p_client_id, p_period, p_rows, p_error)` replaces a
  client's rows of one area and period in one transaction (credit, cash and liability ledger, challans, credit
  reversal, RCM statement). With `p_error` it changes no row and only records the failure.
- **`gst_pull_status`** holds, per client, area and period: `ok`, `last_ok_at`, `last_attempt_at`, `error`,
  `rows_saved`. A report must read it to tell "nothing on the portal" from "not pulled" or "last pull failed".
- **`gst_filed_returns`** (GSTR-1, 2A, 2B, 3B): the trigger `gst_filed_returns_z_keep_good` refuses to let a failed
  or empty answer replace figures; the failure goes to `last_error` / `last_error_at`, and `pulled_at` stays the
  last pull that brought figures.
- **Status `Figures pulled (filing not confirmed)`**: the figures came, but the portal's filed status did not.
  It is never to be read as Filed.
- Tests: `extension/test/32-pull-keeps-data.test.mjs`, `supabase/tests/full_schema/test_99_portal_pull_safe.sql`.

## Figures of another client are never saved (extension 0.21.13, `20261226212000`, 26 Dec 2026)

- The portal keeps one login per browser. Logging another client in while a pull ran saved that client's returns under
  the first one (found 26 Dec 2026). Never log in as another client in a browser that is pulling.
- The extension checks before each save (`otherLogin`): the GSTIN inside the figures, else the portal's own answer to
  whose login it is. The database refuses figures carrying another GSTIN (`gst_filed_returns_zz_own_gstin`), and the
  app reads none (`foreignGstin`, `wrongGstinWords`).
- What had been saved that way was set aside whole in `gst_filed_returns_set_aside` (SQL editor only); those months read
  "PULL FAILED: the figures held were another client's" until pulled again.

## IMS, TDS / TCS credit, Liability Part II and blocked credit (extension 0.21.13, 26 Dec 2026)

**Not confirmed on the live portal yet.** These four pulls were written from the portal's public manuals: the
menu words are known, the page addresses and the names inside the answers are not published. The app says so in
the Pull dialog and in the "not pulled" message until a pull of that kind has once brought a record
(`pullConfirmed`: any `gst_filed_returns` row of the type with status `Pulled`). Compare the first one with the portal.

| Report | Mode | `return_type` | Saved under | Portal page |
|---|---|---|---|---|
| IMS: Inward Invoices and Action Taken | `ims_pull` | `IMS` | the month of the pull (the list is as it stands, no month to choose) | Services › Returns › Invoice Management System, View under inward supplies |
| TDS and TCS Credit Received | `tdstcs_pull` | `TDS_TCS_CREDIT` | the month | Services › Returns › TDS and TCS credit received |
| Liability Register, Part II (Demands) | `liability2_pull` | `LIABILITY_REG_2` | the FY's March | Services › Ledgers › Electronic Liability Register › Part-II |
| Blocked Credit (Rule 86A) | `blockedcredit_pull` | `BLOCKED_CREDIT` | the FY's March | Services › Ledgers › Electronic Credit Ledger › Blocked Credit Balance |

- **How it reads.** The extension opens the page by the portal's own menu link, lets the page load its own data
  and copies those answers (`inject.js`, only in the tab running such a pull); the table on screen is the second
  source. No address of the portal's data is guessed.
- **Read only.** Every press goes through `npPress`, which refuses anything that could accept, reject, save, reset,
  generate, submit, sign or file (`npRefuses`). Where the portal shows TDS / TCS records only after GENERATE
  SUMMARY, a person presses it on the portal first.
- **What it says.** `Pulled` only when the records tie with the counts the page shows; `Pulled (the portal shows no
  records)` only when the page says so; `PARTLY READ: <what is short>` when there was no earlier pull to protect;
  else `PULL FAILED: <why>` and the earlier figures stay. What was not understood (names only, never figures) is in
  `summary._meta.notUnderstood` and in the client's sync log, step `newportal`.
- Extension older than 0.21.13: the Pull is refused with the reason, for it would open the wrong page.
- Code: the block "IMS, TDS / TCS credit received…" in `extension/content.js`, `src/utils/newPortalReports.ts`. Tests:
  `extension/test/32-new-portal-pulls.test.mjs`, `node scripts/verify-new-portal-reports.mjs`.

## What a report says about the data it read (26 Dec 2026)

- `src/utils/pullState.ts`: a return the portal shows as not filed is called its saved draft; figures kept
  while the latest pull waits or failed say so, with the reason and the date of the pull that brought them
  (`last_error`, `last_error_at`, `pulled_at`). They are "Note:" parts of the subtitle, so they go into every
  export.
- `src/lib/optionalColumns.ts`: a column a firm's database does not have yet is left out of the read, and
  the report says the figure was not read.
- Ledgers: a row "PULL FAILED: …" is a note, never an entry. Reference number, return period, interest, late
  fee, penalty and other amounts show once a pull has brought them; the credit ledger's cess and reference
  are read from the portal's row text for older pulls.
- Refunds: the sanctioned amount is the portal's, else the RFD-06's in the case folder, else "Not read",
  never 0. The source ledger, where the portal gives none, follows the refund type for excess cash balance
  (cash), exports without payment and inverted duty (ITC); other types read "Not read".
- Challans: only PAID, FAILED, EXPIRED, INITIATED and NOT PAID are put in words; any other code is shown as
  "Code X (not known)".
- Additional Notices and Orders lists the department's papers in the case folders that View Notice and
  Orders does not hold.
- Check: `node scripts/verify-portal-reports.mjs`.

## Annual Return (GSTR-9 / 9C)

The 9 / 9C steps do not use a report's Pull: everything they read comes by one pull, `src/lib/gstr9/annualPull.ts` (`docs/GSTR9_9C_WORKINGS.md` §88). What it saves is the same data the reports read, so a report opened afterwards has it.

GSTR-9 as Filed and 9/9C Data Pull Status (1 Jan 2027) have no Pull button: they read what Annual Return's one pull saved (§88 and §89 of `GSTR9_9C_WORKINGS.md`).
