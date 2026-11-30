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
| Filed returns | `gst_filed_returns.pulled_at`. A 2B saved as its summary only counts as partial. |
| GSTR-1 JSON | `full_json_pulled_at`, with `_gstk.complete`. |
| E-invoice details | `einvoice_pulls` |
| Ledgers | `pulled_at` |
| Year statements | by FY |
| Notices | `client_sync_status` |
| Refunds, DRC-03, profile, challans | latest `pulled_at` |
| Vendor lookups | `vendor_lookup_runs` |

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
