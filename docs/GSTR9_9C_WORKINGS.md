# GSTR-9 / GSTR-9C workings — design, data sources and positions

Replaces `docs/GSTR9_9C_DATA_MODEL.md` (v2, Aug 2026). The Annual Return
module was rebuilt from scratch on 28 Sep 2026 against the firm's own
working, `MASTER_PMS.xlsx` (12 sheets: MASTER, PL-OUTPUT, PL-INPUT,
DUTIES & TAXES-OUTPUT, DUTIES & TAXES-INPUT, RCM, GSTR 9-OUTPUT,
GSTR 9-INPUT, GSTR 9C, ANNEXURE, GSTR-9, NOTICE FORMATE).

**Read §5 (data-source rule) and §6 (positions) before changing any figure.**

## 1. What was wrong with the previous build

A cell-by-cell audit (28 Sep 2026) found the old module partial or wrong on
most of the workbook's logic, for example:
- GSTR 9-OUTPUT's "auto-populated" column was rolled up from the app's own
  `gstr1_data`. 6A, 4G, 8A, Table 9, Annexures 1/2 and the "As per 3B"
  columns read hand-typed pseudo-returns in `gst_filed_returns`. The keys it
  read (`'GSTR-3B'`, `'Apr-25'`) never matched what the extension writes
  (`'GSTR3B'`, `'04/2025'`), so the portal pulls were never used.
- The input-services balancing figure, the 9C "Any other expense 2" plug,
  the Table 12/13 IF() split, 5H, 8B, the credit-note sign in GSTR 9-OUTPUT,
  per-head tax (everything was one netted number) and cess were missing or
  wrong.
- Locking was cosmetic, unsaved edits were lost on tab switch, paste from
  the firm's own sheet shifted columns, and SGST had to be typed twice.

All annual-return tables were empty in the live project, so the rebuild
replaced them with a document store (§3) and no data was migrated.

## 2. The workspace (UI)

**Home — all clients (applicability register).** `/annual-return` without
a client lists every client for the chosen FY (`register/ApplicabilityRegister.tsx`).
Staff type or paste each client's **aggregate turnover** for the year
(`client_annual_turnover.aggregate_turnover` — the same figure the late-fee
slab reads, typed once) and the register decides who files
(`src/lib/gstr9/applicability.ts`): GSTR-9 is required above ₹2 crore
(up to ₹2 crore the year is exempt — year-wise notifications to FY 2023-24,
Notification 15/2025-CT from FY 2024-25 onwards), GSTR-9C above ₹5 crore
(rule 80(3); ₹2 crore for FY 2017-18). Below a threshold the return is
prepared only if the client wishes — chosen per return in the register
(`gstr9_opt_in`, `gstr9c_opt_in`, with a note); 9C by choice needs GSTR-9 to
be filed. Composition (GSTR-4), tax deductors (GSTR-7), ISDs and clients not
registered during the year are not applicable. The superadmin may override
a client's year to Required or Not required for GSTR-9 and 9C each, whatever
the turnover says (Override column; `gstr9_override`, `gstr9c_override`, with
a reason, who and when), only through `annual_return_set_applicability_override`
(a trigger refuses every other write of those columns; 9C Required with GSTR-9
Not required is refused; Auto clears it; a registration that files no GSTR-9
stays Not applicable; 20261127120000). Others see the marker but cannot change
it. Aggregate turnover is the
PAN's, so GSTINs of one PAN are flagged when their figures differ and a
figure typed for one is offered to the PAN's blank GSTINs. The
**Sign-off** column shows where each working stands — Not started →
Preparing → Prepared → Verified → Locked, or Sent back — who has it now and
for how many days it has been at that stage (the period's allotment and
sign-off, `annual_return_activity` for the sheets saved, and
`annual_return_signoff_changes` for figures changed since a sign-off). A
click opens the row's allotment and sign-off. A GST manager or the
superadmin allots one row there, or many at once from the column's menu:
all to one person, or spread across chosen staff by their current load,
keeping a PAN's GSTINs together. Whose work (2 Dec 2026): Waiting on me
(named to me and my step now), Any manager can sign (GST managers and the
superadmin only: verify or review steps nobody is allotted to), Allotted to
me (named in any role, not locked, whatever the step) and Everyone; counts
follow the tab shown. Prepare, send back, withdraw and
unlock can be done from the register; verify and review & lock happen
only inside the working, which saves everything and checks the open
differences first — the register links straight to the sign-off dialog
there. The register exports to Excel (the clients shown, Big4 working paper). Layout (19 Dec 2026): a title strip with the year's due date and days left, the rules behind "How it is decided"; status cards in two groups (23 Dec 2026), each of which sets the grid's filter when pressed (again to take it off): Sign-off, under the pipeline bar, has Waiting on me, Not allotted, one card per stage (Not started, Preparing, Returned, To verify, To review, Locked; edge in the bar's colour), Changed and Stuck 14d+; On the GST portal has GSTR-9 filed, GSTR-9 pending (overdue named), GSTR-9C filed, GSTR-9C pending, Not pulled and Every return filed (the phone register shows the same as nine cards); one toolbar (tabs, search, Whose work, Pull filed status, Excel, reload, More: bulk allot); the GST portal filter bar; and a "Filtered by" line naming every filter in force, each removable, with Clear all. Inside a working, a chip next to
Save shows the client's applicability, and the 9C step says when 9C is not
required.

`/annual-return?client=…` is a guided step workspace. The title, client and FY sit on
one row; the steps are a sticky bar of chips across the top (one row on a
1920 px screen, two on a 1366 px laptop) with each step's open-difference
count, so the working keeps the full width. Each step opens with its main
table in the first screen: independent parts are tabs (kept in the URL, e.g.
`?salestab=audit`, `?gstr9tab=8`, with open counts on the tabs), long tables
scroll inside themselves with their header and totals pinned, and notes fold
to one line. Every step's row of tabs is one shared component
(`StepTabsList`, `reco/StepTabs.tsx`): it stays pinned under the step bar
while the step scrolls, with the controls beside it (view switches, Fill tax,
Export), an inner row (Portal data's GSTR-9 tables, GSTR-3B parts) pins under
it, and labels wrap onto a second line rather than scroll sideways. Switching
tabs while pinned opens the new tab from its top. Links from the Overview, the Review list and other steps open
the tab a figure or difference is on. Where a table shows both, the rate
follows the taxable value (pasting from the sheet keeps the sheet's column
order). Every entry grid behaves like the Excel sheet:
- keyboard entry: Enter/Tab/arrows move, typing replaces, F2 edits;
- `=a+b` expressions are accepted and kept (shown again on edit, like Excel);
- paste a block straight from the firm's sheet — columns are taken in the
  sheet's own order;
- **SGST is locked to CGST** (firm decision, 3 Oct 2026): SGST is never
  typed anywhere in the workings — every SGST column, and every State/UT tax
  row (GSTR-9 Tables 14 and 19, GSTR-9C Table 16), shows the CGST figure,
  shaded, and a CGST entry (typed, pasted or cleared) carries it
  (`lockSgst` in `grid/columns.ts`; `follows` on fixed rows). A pasted block
  still lines up — its SGST cell is skipped. The exceptions are the portal's
  own per-head figures — the as-filed GSTR-3B (Portal data months, Duties &
  Taxes "As per 3B", RCM Part A) and GSTR-9 Table 9 as the portal computes it
  (and its payable override) — where SGST is the return's own figure, typed
  only by a superadmin; and a set-off, which records a DRC-03's or GSTR-3B's
  amounts head by head;
- tax is computed from the rate where the sheet does (`=D*18%`), and the
  implied rate is checked on every ledger;
- totals are always visible; every change autosaves (no Save buttons);
- every difference is shown next to what causes it, with its justification
  entered on the same row.

| # | Step | Excel sheet(s) | Entered here |
|---|---|---|---|
| 0 | Overview | MASTER | progress, status, lock |
| 1 | Portal data | "AS PER 3B", "AS PER GST PORTAL", "AUTO POPULATE FROM 9" cells | fetch / upload / type |
| 2 | Sales | PL-OUTPUT | Part A, Part B, audit-report total |
| 3 | Purchases & ITC | PL-INPUT | sections A/B/C, row 75; the 9C expense head of every ledger (column "9C expense head" of each section grid; "Suggest 9C heads" on (B)) |
| 4 | Duties & Taxes | DUTIES & TAXES-OUTPUT / -INPUT | monthly ledgers (typed directly, or rate-wise per month: Sales / Credit note / Purchase / Debit note become the sum of their rate lines, `rateWise` on the month, `src/lib/gstr9/rateWise.ts`, quick-add rates 0.25, 1.5, 3, 5, 7.5, 12, 18, 28 and 40%, any other typed; the engine reads only the summed group; a Sales ledger at 1.5% or 7.5% has no own GSTR-9C Table 9 row and goes to 9K1 Others); a Builder client's Output rate lines can be entered from receipts (GST inclusive) by project and type: consideration = receipt ÷ (1 + effective 1 / 5 / 12%), a third deemed land, the rest the taxable value at the notified 1.5 / 7.5 / 18%, as `backCalculateFromInclusive` in the Builder module (`src/lib/gstr9/builderReceipts.ts`; the project's type from its units' classification, `builderProjectRates.ts`; a rate or value typed by hand drops the receipt), LYE, other adjustments; the as-filed 3B columns are read-only here (typed only on Portal › As-filed 3B) |
| 5 | RCM | RCM | Part B expense categories × month; Part A (as-filed 3B 3.1(d)) read-only |
| 6 | Outward reco | GSTR 9-OUTPUT | category tags (from step 2), justifications |
| 7 | ITC reco | GSTR 9-INPUT + GSTR-9 Tables 6/7/8/12/13 + GSTR 9C | every typed ITC cell: 6A1 and Table 6 entries (6G override, 6K–6M) under the working; Rule 42/43; Table 7; Tables 8 (8C, 8E, 8F, 8G, 8H1), 12, 13; the 9C Table 14 working (computed, was step 8) |
| 8 | Annexures | ANNEXURE 1–5 | Annexure 1 D9/D10, Annexure 3 rows 2–4, Annexure 4 |
| 9 | GSTR-9 | GSTR-9 | Table 9 overrides, 5I–5K, 10, 11, 14–18 (Tables 6–8 only show what ITC reco holds) |
| 10 | GSTR-9C | (official tables 5–16, Part V) | adjustments, reasons, certification |
| 11 | Notice format | NOTICE FORMATE | 16B/16C/15G, 16(4), prior-year cells |
| 12 | Review & lock | — | every open difference, sign-off (prepared → verified → reviewed & locked), history & version snapshots (one tab) |
| 13 | Payables & set-off | ANNEXURE-3 · DRC-03 | output-/input-wise payable, set-off register (DRC-03 / GSTR-3B with evidence) |

**Tabs consolidated (Kunal, 26 Nov 2026).** Step 8 "9C expense heads" had no
input or difference line of its own, so it became ITC reco › "9C Table 14 ·
expense heads" (`reco/Table14Card.tsx`) and the steps after it moved up one
(old links `?step=expense` land there, `?expensetab=ledgers` on Purchases ›
9C heads; `STEP_ALIASES` in `overview/steps.ts`). Its "Ledgers by head" grid
moved to Purchases › 9C heads (`purchases/LedgersByHead.tsx`, filter
`?head=`), so a head is tagged in one place. Since 11 Dec 2026 (Kunal) the "9C heads" tab is gone: it only
repeated the ledgers of (A)–(C), whose own "9C expense head" column sets the
head; the per-head totals are ITC reco › 9C Table 14, whose "n ledgers" open
the section grid, and figure links that pointed at the tab now land on Table
14's rows (`purchasesHead` in `figure/targetsReco.ts`); `?purchasestab=heads`
opens (B) Expense. ITC reco's tabs run in working
order: the working (with 6A1 and the Table 6 entries), 7C/7D · Rule 42/43,
Table 7 entries, Tables 8, 12 & 13, 9C Table 14. Also folded: Review's
revision history and snapshots are one tab (`?reviewtab=snapshots` opens it);
Sales' "GSTR-9 Table 5" tab (books vs portal lives on GSTR-9 › Table 5 only;
Portal's Table 5 shows the portal figures only); Duties › Input's RCM and P&L
comparisons are links to the RCM step and Purchases row 81 (the duplicate
line `dti.pl` is gone, `purchases.dt` is the one); the as-filed 3B is typed
only on Portal; Annexure-5's paper C6 is exported once, under Sales; the
portal "not fetched" lines sit on the Portal step.

## 3. Storage

`annual_return_docs` — one JSONB document per (client, FY, doc key):
`sales`, `purchases`, `duties_output`, `duties_input`, `rcm`, `portal`,
`gstr9`, `annexures`, `gstr9c`, `notice`, `justifications`, `settings`.
The shapes are in `src/lib/gstr9/types.ts`; `defaults.ts` fills anything a
stored doc lacks.

- Docs hold only what staff type or what was fetched from the portal.
  Every formula is computed by `src/lib/gstr9/engine.ts`, never stored.
- Saves go through `save_annual_return_doc(...)`, which checks the version
  the editor loaded — a concurrent edit by someone else is refused, and the
  workspace reloads instead of overwriting it.
- A trigger rejects any write to a doc while the FY is **locked** in
  `annual_return_periods`, so the lock is enforced by the database, not the
  UI. The period is select-only for the app; allotment and sign-off go
  through SECURITY DEFINER functions that refuse a stale or disallowed
  change. **A year is signed off in three stages by three different
  people** — prepared, verified, then reviewed and locked by a GST manager
  or the superadmin who ticks the review checklist
  (`src/lib/gstr9/signoff.ts`); the reviewer, role, checklist, note and the
  payables at the lock are stored on the period. See *Allotment and
  sign-off* below.
- **Figures that come from a source are locked to the holders of the duty
  *Type over source figures*** (`edit_annual_source_figures`; since
  23 Dec 2026 the database asks the duty too, `20261223150000`) (firm
  decision, 2 Oct 2026). Two kinds: portal data (the GSTR-9 system-computed
  figures and the as-filed GSTR-3B — on Portal data and wherever they show:
  Duties & Taxes "As per 3B", RCM Part A), and the figures the working fills
  in from another table or return, stored as an override that is null while
  the filled-in figure is used: GSTR-9 6A1, 6G, 7E, Table 9 payable, Table
  12; Annexure-3 excess ITC; GSTR-9C 5A, 5Q, 7B–7D1, 7F, Table 9, 9Q,
  12A–12C; notice-format rows read from GSTR-9, the GSTR-3B and Annexure-4.
  Staff still bring portal figures in by pull or upload (a re-import cannot
  replace a figure typed over by hand); only a holder of the duty can type
  over, reset or restore one. Figures staff enter from their own working
  stay open (books, adjustments, Annexure-3 RCM to be paid — nil unless
  typed, RCM tax by rate, Table 13, Annexure-4, the reasons). The list is
  `src/lib/gstr9/sourceLock.ts`; the workspace refuses such a change before
  it is made and the database refuses it on save (trigger
  `annual_return_docs_source_lock`, by `gst_can` for the signed-in person,
  never the role a save names; such a change is labelled "source figure typed
  over" in the log, "superadmin, locked figure" before 23 Dec 2026).
- **Every change is logged** in `annual_return_change_log` by an AFTER
  trigger on `annual_return_docs` — one row per changed figure: sheet, path
  inside it (list rows matched by id, with the row's ledger/description as
  it was), old and new value, who, when, and an action label the save RPC
  passes (`p_action`: "Imported as-filed GSTR-3B from the portal",
  "Restored version 12", "Copied the ledger list from FY …"; default
  "Edited"). Allotments, sign-offs, status changes and set-offs are logged
  too. The log is select-only for the app; only the SECURITY DEFINER
  trigger/RPCs write it. `src/lib/gstr9/audit.ts` turns a path into words
  ("Part A (taxable) › “Sales @18%” › Taxable value"). Autosave runs 0.7 s
  after a change and at once when the tab is hidden or closed.
- Whole-sheet **snapshots** (restore points) are kept in
  `annual_return_doc_history` (select-only), each with a reason: one per doc
  per 10 minutes of autosaving, one before a different person's edit, one
  before a restore (`p_force_history`) and one of every sheet at the lock.
- Raw portal payloads (GSTR-9 system-computed JSON) are kept unchanged in
  `gst_filed_returns` (`return_type = 'GSTR9_CALC'`, `period_month = '03/YYYY'`),
  the same table the extension already uses for as-filed returns.
- RLS is `FOR ALL TO public USING (true) WITH CHECK (true)` on the working
  docs, as everywhere in this app (CLAUDE.md). The audit records — change
  log, snapshots, period, set-offs — are `FOR SELECT TO public` and written
  only by SECURITY DEFINER functions, so the app cannot rewrite them.

### Allotment and sign-off

Each client's working for a year is **allotted**, then **signed off in
three stages by three different people**: Prepared → Verified → Reviewed &
locked. The rules are in `src/lib/gstr9/signoffFlow.ts`, which decides what
the screens offer and says in words why not; the database enforces the same
rules (migration `20261011100000_annual_return_allotment_signoff.sql`). One
sign-off covers GSTR-9 and GSTR-9C together.

- **Allot.** A GST manager or the superadmin allots a preparer, and
  optionally a verifier and a reviewer (`annual_return_allot`, one working
  or many at a time). The reviewer must be a GST manager or the superadmin,
  and the three must be different people. With no verifier allotted, any
  GST manager or the superadmin verifies; with no reviewer, any of them
  reviews. A preparer cannot be changed once the working is prepared, a
  verifier once it is verified, nor anyone once it is locked. A row that
  someone else changed meanwhile is skipped, not overwritten.
- **Prepare.** Anyone on the GST team (every staff level) marks the working
  prepared from their own login, with an optional note. When no one is
  allotted, whoever marks it becomes the preparer; when someone else is
  allotted, it is marked for that preparer ("Marked prepared for …") and the
  allotment stays (the firm, 24 Nov 2026, `20261124100000`). The allotted
  verifier and reviewer may not. Something must have been saved in the
  working. **Self-validation first** (the firm, 25 Nov 2026,
  `20261125100000`): the working may be marked prepared only with no open
  difference and once the preparer has answered every self-validation
  question that applies (`src/lib/gstr9/selfCheck.ts`; trimmed on 26 Nov
  2026 at Kunal's request to what the app cannot check and what would let a
  wrong return be filed, `20261126110000`): always, books agree with the
  audited accounts, blocked ITC reversed, HSN summary; only when the figures
  call for it, missing portal figures explained (a month's 3B or the GSTR-9
  system-computed figures not in the working), reverse charge paid (RCM in
  the year), late fee (the due date, 31 December after the FY, has passed),
  additional tax paid (a payable not yet set off in the register), GSTR-9C
  liability paid through DRC-03, and, when GSTR-9C is filed, the audited
  accounts in hand with the verification filled. Only the preparer is asked,
  and only until the working is marked prepared (or sent back to them): the
  verifier and the final review see the answers, folded, never the
  questions. Each is answered Yes, No (with a remark of
  at least 5 characters on why and what is being done) or, where it allows,
  Not applicable; it is asked under the step it concerns ("Self-validation
  on this step") and every one still open is put again in the Mark prepared
  dialog, whose button stays off until all are answered and the app's checks
  pass (no open difference; when GSTR-9C is filed, no portal JSON error).
  Answers are the sheet `selfcheck`; Mark prepared writes `submitted` (the
  questions required and what the checks found) and `annual_return_signoff`
  refuses a prepare unless every core question and every required one is
  answered properly and nothing was open (`annual_return_selfcheck_problem`).
  The answers print on the sign-off paper (A3) and show to the verifier on
  Review & lock → Sign-off.
- **GSTR-9C reasons are required.** A GSTR-9C difference line (5R, 7G, 9R,
  12F, 14T) that needs a reason stays open until both its justification and
  the form's own reasons table (Tables 6, 8, 10, 13, 15) are typed
  (`DiffLine.remarkMissing`), because the filed statement carries those
  reasons; not when GSTR-9C is not filed for the year (`ctx.no9c`).
- **One matter, one remark (18 Dec 2026, Kunal).** The justification on 5R,
  7G, 9R, 12F and 14T and the text of Tables 6, 8, 10, 13 and 15 are one
  remark (`src/lib/gstr9/linkedReasons.ts`): saving the justification writes
  the table, typing in the table writes the justification (its disposition and
  read effect kept). A pair saved before the link that says two different
  things keeps the line open ("12F and Table 13 differ", `DiffLine.remarkDiffers`)
  and the table box shows both wordings with Keep one / Join both; a verified
  or locked working shows them read-only until it is reopened. Workings locked
  before 11 Dec 2026 (`ctx.bvpLegacy`) are not flagged.
  `node scripts/verify-gstr9c-linked-reasons.mjs`.
- **Verify.** The allotted verifier, or a GST manager or the superadmin —
  never the allotted reviewer, nor whoever prepared it or is allotted to
  prepare it, except that a GST manager or the superadmin may verify their
  own preparation with a reason (at least 5 characters, printed as the
  verification note and logged "Verified own preparation"; the firm, 24 Nov
  2026, `20261124120000`). Review & lock still needs a third person. It needs no open difference, and is done inside the working
  after its changes are saved, never from the register.
- **Review & lock.** A GST manager or the superadmin who neither prepared
  nor verified it ticks the review checklist and locks the year
  (`set_annual_return_status`); every sheet is snapshotted and the payables
  are frozen. Only the superadmin may lock a working that was not verified,
  or one they prepared or verified, and only with a reason — an
  *override*, recorded on the period (`signoff_overrides`), in the log and
  on the working papers' sign-off page (A3).
- **Send back.** With a note saying what needs fixing. At Prepared, the
  verifier or a GST manager / the superadmin sends it back to the preparer
  (the prepared stamp is cleared). At Verified, a GST manager or the
  superadmin sends it back to the verifier (the verification is cleared) or
  to the preparer (both are).
- **Withdraw.** Whoever signed a stage, or a GST manager / the superadmin,
  may withdraw it while the next stage is unsigned.
- **Unlock.** The superadmin, a GST manager or the `unlock_sheets`
  permission, with a reason. The year goes back to Verified: the prepared
  and verified stamps stay, the review is cleared (the log keeps it). A year
  locked without a verification goes back to Prepared.
- **Changes since a sign-off.** Figure changes after Prepared or Verified
  are counted from the change log — changes to the sheets only, not status
  rows, payables or reasons for differences, and not the signer's own. They
  are flagged in the register and the working, and must be ticked as
  checked at the next sign-off: the verification checks those since
  Prepared, the lock those since Verified (since Prepared when the
  superadmin locks without a verification). The database refuses the
  sign-off if more changed than the signer was shown. A change never resets
  a sign-off. The counts checked are kept (`changes_at_verify`,
  `changes_at_lock`).
- **Stale clicks.** Every sign-off change bumps `signoff_rev`; each request
  carries the value the user was looking at and is refused if someone else
  changed the sign-off meanwhile.
- **Saves during a sign-off.** A sheet save and a sign-off on the same
  working wait for each other: every sheet write takes the period row
  `FOR SHARE` (`annual_return_docs_guard`, which also creates the row on a
  working's first save), a sign-off takes it `FOR UPDATE` and stamps the
  time once it holds it, and change-log rows are timed when written
  (`clock_timestamp()`). A change saved while someone signs is therefore
  counted in that sign-off or falls after its stamp — never in between.
- **Who the slots name.** A sign-off by someone with no allotted slot makes
  them the allotted one (the preparer, verifier or reviewer) — except a lock
  under a superadmin override, which leaves the reviewer slot as it was.
- **Functions.** `annual_return_allot`; `annual_return_signoff` (prepare,
  withdraw, verify, send back); `set_annual_return_status` (review & lock,
  unlock); `annual_return_signoff_row` (the period as the app reads it, with
  the sheets saved, the stage and the changes since sign-off);
  `annual_return_unacked_changes` (the changes a signer must check); the
  view `annual_return_signoff_changes` (the register's flag). Every
  allotment and sign-off is a `period` row in `annual_return_change_log`.
- **Identity.** Who is acting is looked up in the database by user id
  (`profiles`, `user_roles`, `user_permissions`), not declared by the
  browser. The app has no server session, so separation of duties prevents
  mistakes, not a determined insider (§6, position 20).
- **Years locked before 11 Oct 2026** were verified and locked in one step.
  They show as "verified and locked in one step" (a `legacy` override); no
  verification is invented for them.
- **Client logins** see the stage and the signers, but not the allotment,
  the send-backs or any sign-off note — on screen, in the revision history
  and in the working papers.

### Payables and set-off

Once the working is complete, what Annexure-3 leaves payable is disclosed
**output-wise** (clause 9 difference, RCM to be paid, other output payments)
and **input-wise** (excess ITC claimed, other input payments), per head —
nothing is netted across heads or across the two sides
(`Workings.payables`). A payable is set off only against evidence in the
system (`annual_return_payable_setoffs`, CHECK constraints):
- a **DRC-03 imported into the system** — one synced from the portal by the
  extension (`gst_drc03_filings`, "Sync DRC-03s from the portal"), which
  cannot be used for more than it paid per head, or one imported by
  uploading its copy with ARN and date; or
- an **effect given in a GSTR-3B** — its return period, filing date, the
  table it went into, and the filed GSTR-3B's copy (mandatory).

Copies go to the `annual-return-evidence` bucket, which is upload- and
read-only (a copy on record cannot be replaced or deleted). Set-offs are
**not** blocked by the lock (DRC-03s are usually paid after filing);
removing one needs a reason and keeps it in the register, struck through.
Annexure-3's "already paid" is now this register's total; the old typed
`a3AlreadyPaid` field is no longer read.

## 4. Engine map (sheet → code)

`computeWorkings(docs, ctx)` returns one object with a section per sheet:
`sales` (PL-OUTPUT), `purchases` (PL-INPUT), `dto` / `dti` (Duties & Taxes),
`rcm`, `outward` (GSTR 9-OUTPUT), `itc` (GSTR 9-INPUT), `c14` (GSTR 9C sheet),
`ann1`–`ann3`, `g9` (GSTR-9 Tables 4–13), `gstr9c` (official 9C tables),
`notice`, plus `diffs` — every difference line, with its justification state.

Comments in `engine.ts` cite the workbook cell each figure reproduces.
`scripts/verify-gstr9-engine.mjs` is the acceptance test: it types the
workbook's manual cells into the doc shape, runs the engine and compares
**275 figures** against the values Excel cached. Run it after any engine
change:

```
node scripts/verify-gstr9-engine.mjs /path/to/MASTER_PMS.xlsx
```

(The workbook is client data and is not committed.) On 28 Sep 2026: 275
passed, 16 of them documented deviations (§6), 0 failed.

## 5. Data-source rule (firm, 28 Sep 2026)

**The GSTR-9/9C workings never read the app's own GSTR-1 or GSTR-3B data**
(`gstr1_data`, the GSTR-1 / GSTR-3B prep pages, `buildGstr1Summary`,
`buildGstr3bJson`), because those may differ from what was actually filed.

Portal figures come only from the GST portal, fetched by the browser
extension from the client's own login, or uploaded, or typed. The portal's own
filed GSTR-1 and GSTR-1A, pulled by the extension, are read only by the portal
bridge (§18), to explain differences; no figure of the working comes from them.

| Figure (Excel cell) | Source | Fallback |
|---|---|---|
| GSTR 9-OUTPUT column B, GSTR-9 4A–4L | GSTR-9 system-computed (`returns2/auth/api/gstr9/details/calc`) `table4` | typed |
| GSTR-9 6A | system-computed `table6.itc_3b` | Σ 4A of the as-filed GSTR-3B — whenever 6A itself is absent, even if other GSTR-9 figures are present |
| GSTR-9 6G (ISD) | system-computed `table6.isd` | typed |
| GSTR-9 8A | system-computed `table8.itc_2b` (`itc_2a` before FY 2023-24) | typed |
| GSTR-9 Table 9 | system-computed `table9` | typed |
| D&T-OUTPUT "AS PER 3B" (L:N) | as-filed GSTR-3B, 3.1(a) + 3.1(b) tax | typed |
| D&T-INPUT "AS PER 3B" (X:Z) | as-filed GSTR-3B, 4A(1)+4A(4)+4A(5) − 4B(1) − 4B(2) | typed |
| RCM Part A (monthly) | as-filed GSTR-3B 3.1(d) | GSTR-9 `table4.rchrg` (annual), unless some month has 3.1(d) pulled or typed |
| GSTR-9 7E (s.17(5)) | as-filed GSTR-3B 4B(1) | typed |
| Notice "ITC used 4A(5)", "Reversed 4(B)(2)", "4(D)" | as-filed GSTR-3B | typed |

"As-filed GSTR-3B" means the filed return the extension reads from the
portal (`gst_filed_returns`, `return_type 'GSTR3B'`), never the app's
prepared 3B. A month the portal reports as not filed (`NF`) is never
imported, even if a saved draft comes back with it. Every portal figure carries a source chip (Portal / Upload /
Typed) and can be overridden; a re-import never silently overwrites a
typed value. The GSTR-9 pull endpoint was read from the portal's own
`gstr9ctrl.js` but has **not yet been exercised live** — if it fails, use
Upload (the JSON saved from the portal) or type the figures.

## 6. Positions — where the engine departs from the workbook

These were decided during the rebuild on engineering and legal-form
grounds, **not yet confirmed at a firm sign-off**. Each is visible on
screen where it applies.

1. **RCM Part B taxable adds all expense blocks.** The sheet's `D28:D39`
   adds only two of the four blocks (`=D52+D71`) while the tax columns add
   all four, understating Part B taxable by ₹1,66,000 on the sample. The fix
   flows to PL-INPUT D77/D79, GSTR 9C D25, 9-INPUT C13 and Annexure-1 D12/D15
   (on the sample, D15 becomes +120.64 instead of −1,65,879.36).
2. **Differences are shown in one direction: Books − Portal**, labelled on
   screen. The RCM sheet's `D43` is Part A − Part B; the engine shows the
   negative of it. The audit-report check stays Report − Books (D56).
3. **"AS PER BOOK" in GSTR 9-INPUT is the Duties & Taxes net after Last
   Year Effect (U26)**, not U24, and **6A1 defaults to the Last Year
   Effect**. The sheet compares 7J (current-year ITC) with a book figure
   that still contains prior-year ITC; the two only agree while LYE is 0.
4. **Table 8B = 6(B) alone from FY 2024-25** (9 Dec 2026), as the portal fills
   it and keeps it uneditable: "ITC as per sum total of 6(B) above"
   (Notification 13/2025-CT of 17 Sep 2025; GSTN FAQs on GSTR-9 for FY 2024-25,
   16 and 18: "Amount reported in the Table 6H will not be part of Table 8B").
   ITC reclaimed (6H, the Duties & Taxes O + R) therefore no longer lowers 8D.
   FYs before 2024-25 keep the old form, 6(B) + 6(H). The app never lets 8B be
   typed, and there is no GSTR-9 JSON that could send another figure
   (`src/lib/gstr9/t8bRule.ts`). Unlike Table 12, locked workings follow it
   too: the portal fixes 8B, and 8D feeds no payable, so only the 8D shown
   moves. The sheet (label "6(B) above") already
   summed 6(B) only, so on the FY 2024-25 sample 8B and 8D now equal the sheet.
   Where a reclaim belongs (FAQs 7 to 9, 25): a reclaim of ITC reversed in the
   same FY goes to 6H; a Rule 37 / 37A reclaim goes to 6H of the year of reclaim;
   any other reclaim of an earlier FY's reversal goes to 6A1, which the app
   takes from the Last Year Effect on Duties & Taxes (INPUT), not from O + R.
5. **Annexure-2 deducts all of Table 7**, not only 7H1: row G is split into
   G1 (7H1) and G2 (rest of Table 7). The sheet's J then always equals
   −(7A…7G) (−157 on the sample, the s.17(5) figure) and was being
   overridden by hand; with the fix J is 0 when LYE = 6A1.
6. **Annexure-1 SGST payable uses SGST** (the sheet copies CGST, `D21=D20`).
7. **Annexure-3 keeps the sheet's signed total**, then shows the DRC-03
   payable per head (only positive), excess paid separately, and the DRC-03
   already paid. Row 3 is prefilled with the ITC claimed above the books
   (7J − books, where positive) less Table 12, i.e. the gap the next FY's
   GSTR-3B did not reverse, which the Firm Admin can overwrite (until 7 Dec
   2026 it was prefilled with Table 12, which counted the same ITC as both
   reversed next year and paid by DRC-03; see position 9). Row 2 (RCM to be paid) **defaults to nil**: row 1 already
   compares the books payable *including* RCM Part B with Table 9 paid
   *including* 3.1(d), so books RCM not paid on the portal is already in
   it — prefilling row 2 with it would count it twice. That gap is shown
   next to row 2 as a hint; staff type row 2 only for RCM outside the
   books. The sheet types both rows.
8. **Table 9 tax payable** is the portal's figure (what the portal
   pre-fills), else 4N tax, and can be overridden. The sheet mixes the two
   (IGST from the portal, CGST/SGST from 4N). **GSTR-9C 9Q is GSTR-9
   Table 9's tax payable plus Table 14's differential tax paid**, per head
   (26 Dec 2026, Dharti Enterprise). The form's instruction to 9Q reads "the
   amount payable as declared in Table 9 of the Annual Return (GSTR9) shall
   be declared here. It should also contain any differential tax paid on
   Table 10 or 11"; the utility v2.9 help for FY 2024-25 onwards renames the
   row "Total amount payable as declared"; the ICAI Technical Guide on
   GSTR-9C (Dec 2025, §7.6 item 4) records that 9Q is derived from Table 9's
   tax payable, though its own Table 9 chapter says to take the paid. From
   24 Oct to 26 Dec 2026 the app took Table 9 paid from the row's label. The
   two are equal unless the payable is edited, so no return filed until then
   was affected (every filed GSTR-9 pulled had payable = paid), and the
   portal's check of an edited payable is **not yet seen live**. What was
   paid above the payable stays a line of GSTR-9 Table 9 (payable vs paid),
   not of 9R. Until 27 Nov 2026 Table 14 was left out (the portal refused Elenza Arista's 9C: `tot_amt_paid` CGST / SGST did
   not match GSTR-9, the Table 14 amounts exactly). **5Q and 9Q must equal
   the GSTR-9** (5N + 10 − 11; Table 9 payable + 14 paid): the portal refuses the
   upload otherwise (`annul_turn_decl`, `tot_amt_paid`, then `unrec_turnovr`
   / 9R with them). The lines `gstr9c.5Q` / `gstr9c.9Q` are *must match*
   differences (`DiffLine.mustTie`): no reason closes them, so they block
   Mark prepared, Verify and Review & lock until the figure is reset or the
   GSTR-9 working is corrected, and the Portal JSON tab refuses the file
   (rule `G9TIE`). **5Q and 9Q are confirmed from the GSTR-9 as filed**
   (28 Nov 2026, `Gstr9cDoc.filedG9.turnover` / `.paid`), typed in the 5Q
   and 9Q cells themselves (the form keeps the government layout; no extra
   table). The 27 Nov check compared 5Q with the working's own GSTR-9, which
   is computed from the books, so it could not fail while the filed GSTR-9
   differed (Elenza Arista again: working 5N 7,77,83,451.00, filed
   7,77,83,451.34; the portal compares to the paisa). Until a cell is
   confirmed it carries an amber "Confirm from filed GSTR-9" badge whose
   pop-over gives the why, two steps and a "Same as filed" button (stores
   the working figure when the filed GSTR-9 shows the same); the lines
   `gstr9c.g9filed.5Q` / `.9Q` stay open (blocking every sign-off) and the
   JSON is refused (`G9FILED`). The working vs filed difference is shown for
   information (`gstr9c.g9vsfiled.turnover` / `.paid`). The first layout
   (`t5N`, `t10`, `t11`, `paid9`, `paid14`) is still read.
   **From 10 Dec 2026 none of these is typed (the firm, Kunal).** The 9C
   utility's help (v2.9, "Read Me FY 25-26 onwards") names five cells to be
   filled from "GSTR-9C tables derived from GSTR-9": **5Q** (5N + 10 − 11),
   **7F** (4N − 4G − 4G1 + 10 − 11), **9Q** (Table 9 payable + Table 14 paid,
   per head, the position above), **12E** and **14S** (7J). They are read only
   from the filed GSTR-9 pulled from the portal (`gst_filed_returns`
   `GSTR9_FILED`; extension 0.21.2 adds the filed return's Tables 4, 5, 9,
   10 and 14 under `summary.g9cSections`, Table 7 as before;
   `src/lib/gstr9/filedG9Ties.ts`, passed to the engine as `ctx.filedG9`).
   7J is Table 7's `net_itc_aval`; where the portal returns Table 7 without
   its totals (seen 10 Dec 2026 on a nil Table 7), 7J = 6O less the sum of
   its rows 7A to 7H, so a filed nil Table 7 reads 0, never "not pulled".
   The cells are read-only ("Filed GSTR-9" / "Not pulled", a lock on the
   badge); `t5Q`, `t7F`, `t9Q` and `filedG9` are no longer read, and "Same
   as filed" is gone. A strip above the 9C tables says when the return was
   pulled and offers **Pull filed GSTR-9** (mode `gstr9_pull`). Until a
   figure is pulled the cell shows the working's GSTR-9, **provisional**:
   GSTR-9 and 9C are prepared together, so nothing is filed yet when the
   preparer submits (Kunal, 11 Dec 2026). Its line (`gstr9c.g9filed.5Q` /
   `.7F` / `.9Q` / `.12E`, note `G9_PROVISIONAL_NOTE`) is not open and
   reads "Provisional · GSTR-9 not filed": Mark prepared, Verify and
   Review & lock go ahead (the self-validation's JSON check leaves
   `G9FILED` out, `prepareJsonErrors`); only the 9C JSON waits for the
   pull, since the portal takes the 9C only after the GSTR-9 (Kunal, 11 Dec
   2026: a locked working follows the pulled figures). Once pulled, the
   working vs filed lines below show any variance. The JSON is refused
   (`G9FILED`, naming the cells and the tables the last pull did not
   bring). A table the portal answers "No Records found" for is nil. A
   return filed with nothing in Tables 10 to 13 comes back read but with
   rows 10 and 11 left out (22 Dec 2026): they are nil only when that
   answer's own total turnover equals 5N (+ 10 − 11); with no total, or
   another one, they stay "Not pulled", never nil. The
   working vs filed difference is shown for information for each
   (`gstr9c.g9vsfiled.*`). A working locked before 10 Dec 2026
   (`G9_PULLED_FROM`, `g9TieLegacyFor`) keeps its typed 5Q / 9Q while it
   stays locked; unlocked, it follows the pulled return. The section names
   the extension asks for Tables 10 and 14 (`TABLE10`, `TABLE14`) are
   confirmed live (Dec 2026); each table's outcome is kept in
   `g9cSections._read`.
9. **Table 13 is typed**, with the ITC reco's suggestion (MAX(books − 7J, 0),
   the negated row 28) shown next to it, because the residual is often an
   unexplained monthly difference rather than ITC actually availed in the
   next FY. **Table 12 is typed too (7 Dec 2026)**: it is the ITC of this FY
   actually reversed in the next FY's GSTR-3B (Table 4B, April to the s.16(4)
   cut-off of 30 November), a fact read from those returns, as the GSTR-9
   instructions describe it, and staff type it (no longer a Firm Admin
   source figure). The gap 7J − books (where positive) is ITC claimed above
   the books: it is shown as a gap to explain, split into Table 12 and the
   rest, which is paid by DRC-03 with interest u/s 50(3) where utilised
   (Annexure-3 row 3; reported in Table 7H once paid) or is a books error to
   correct. The sheet put the whole gap in Table 12 (MAX(7J − books, 0));
   that over-reports Table 12 whenever the gap was not reversed in the next
   FY's 3B. A working reviewed and locked before 7 Dec 2026
   (`src/lib/gstr9/t12Rule.ts`, `T12_TYPED_FROM`) keeps the old rule while it
   stays locked, so its figures and payables at lock never move. **8C = Table 13** (the firm, 24 Oct 2026; since 31 Dec 2026 less import of goods, §76), typed over when
   Table 13 holds imports or RCM, which 8C leaves out; the sheet took Table
   13 − Table 12, netting a reversal, which made 8D too large and could go
   below nil.
10. **Books side of GSTR 9-OUTPUT is split by category.** Each PL-OUTPUT
    Part A ledger carries a Table 4 tag (B2B by default, as the sheet puts
    everything in B2B), and negative rows are credit notes, so category
    differences mean something. Totals are identical to the sheet's.
    The buckets are every Table 4 row a sales ledger can belong to: 4A–4E,
    4F (advances on which tax is paid), 4G1 (an e-commerce operator's own
    u/s 9(5) supplies) and 4J (debit notes). In 4F a negative row is an
    advance adjusted against an invoice and nets 4F; it is not a credit
    note. The books-side extras on the Outward reco step (4F, 4J, 4K, 4L)
    are added to what the ledgers carry.
11. **Part B natures cover every Table 5 bucket** (5A, 5B, 5C, 5C1, 5D, 5E,
    5F, or "not reportable"); negative rows go to 5H. The sheet picks
    Part B rows by position.
12. **The input-services taxable value includes every non-inputs,
    non-capital-goods ledger** (the sheet's `C10` skips 9C rows B, C, N).
13. **5N is computed** (4N + 5M − 4G − 4G1); the sheet types it.
14. **Notice format**: columns are labelled by the head they hold (the
    sheet's headers are swapped and row 2 is shifted a column), prior-year
    8C is its own input (the sheet reads the current Table 12), and the
    labels match the formulas (`available = 1 + 2 − 3 − 4 − 5`;
    `net excess used = 7 − 6 − 8`).
15. **Tolerance**: a difference needs a reason when any head exceeds ₹10
    (per client/FY setting). The sheet has none; the old app netted heads.
16. **Missing portal data is one line, not a dozen.** Months with no 3B
    figures are not compared month by month; they are listed in a single
    "GSTR-3B not fetched for …" line per side (`dto.no3b` / `dti.no3b`).
    Presence is per side: a pulled/filed 3B counts for the whole month (a
    filed zero is a real zero); a hand-typed month only for the side typed.
    Likewise, with no GSTR-9 Table 4 from the portal the outward reco shows
    one `out.portal` line, and with only the annual GSTR-9 4G (no monthly
    3.1(d)) RCM is compared once, annually (`rcm.annual`).
17. **Table 5 vs the portal's Table 5** is shown for information only
    (`g9.t5.*`): Table 5 is filed from the books (PL-OUTPUT Part B); the
    portal's figures come from GSTR-1 and are a cross-check.
18. **GSTR-9 Table 19** (late fee payable and paid) is carried in the
    working; the sheet has no cell for it.
19. **GSTR-9C defaults.** Table 7B–7D1 default to the *net* Part B figure
    of each nature (credit notes included), as filed in Table 5. Table 12B
    (ITC booked in earlier years, claimed this year) is GSTR-9 Table 6A1 and
    12C is Table 13 less Table 12 (§32; before 25 Dec 2026 12B was the Last Year Effect
    less 6A1). Table 9 groups each ledger by its stated rate
    when that is a standard slab, else by the nearest slab to the stated
    (or, untyped, implied) rate. Each default can be overridden on the
    9C step.
20. **Sign-off workflow** (§3, *Allotment and sign-off*) — engineering
    judgement, not confirmed at a firm sign-off. Three distinct people
    prepare, verify, and review & lock; only the superadmin may override
    that, and only with a recorded reason. Verify and review & lock are done
    only inside the working, never from the register. Figure changes after a
    sign-off are flagged and must be acknowledged at the next one; a
    sign-off is never reset automatically. Unlock returns the year to
    Verified. One sign-off covers GSTR-9 and GSTR-9C together. Sign-off
    notes and the allotment are hidden from client logins. The superadmin
    account is treated as one person. There is no e-mail notification yet.
    The rules are checked in the database against the user id the app
    sends; with no server session, they prevent mistakes, not a determined
    insider.
21. **7E defaults to the as-filed GSTR-3B 4B(1) less 7A2, 7C and 7D**
    as typed (per head, never below nil). 4B(1) holds the Rule 38, 42 and
    43 reversals as well as s.17(5); the sheet's 9-INPUT E21 takes all of
    4B(1), so typing a Rule 42 or 43 reversal counted it twice in 7I.
22. **Imported capital goods go to 6E capital goods.** A capital-goods
    ledger tagged D · Imported goods is 6E capital goods, any other ledger
    so tagged 6E inputs (the sheet has no imported capital goods). 8H is
    all of 6E.
23. **8G is typed from the bills of entry** (ICEGATE; IGST and cess).
    Left blank it is 8H + 8H1, what was availed this year (6E) and next
    year, so nothing lapses. The sheet's 8G = 8H = 6E inputs made a typed
    8H1 a negative lapse in 8K. 8G is a typed figure, like 8H1, so it is
    not in the source lock.
24. **RCM with no ITC.** An RCM category set to "No ITC" (blocked u/s
    17(5), or used for exempt supplies) stays in the liability (4G vs
    books, Annexure-1 D, 9C Table 9 RC rows) and is left out of every ITC
    figure: Table 6, PL-INPUT row 77 / net ITC, Duties & Taxes RCM (U23),
    Annexure-2 A1, 9C 12A and 14P. The Duties & Taxes "AS PER 3B" RCM
    figure is 3.1(d) less that books RCM, since it is not taken in 4A.
25. **RCM in 6C / 6D by column.** Each 6C / 6D category says whether its
    ITC is inputs, capital goods or input services (the default, as the
    sheet). 6F is import of services.
26. **Quarterly GSTR-3B (QRMP).** For a client registered as IFF (QRMP),
    a quarter whose last month has a 3B on a side and whose first two
    months have none is compared as a quarter: the three months of books
    against that one 3B (`dto.<month>` / `dti.<month>` of the last month,
    which carries the whole difference). A month-wise filer is unchanged.
    Who is QRMP is decided per quarter by the scheme in force at the
    quarter's first month (`client_scheme_history`, else today's
    registration type; `src/lib/gstr9/qrmpQuarters.ts`, 17 Dec 2026): a
    client that moved to Regular after the year (e.g. from 10 Apr 2026)
    still filed that FY quarterly, so its quarters are compared as quarters
    and a quarter within the tolerance needs no reason.
    The portal's filing record counts too (25 Dec 2026): a later period's
    GSTR-3B cannot be filed while an earlier one is unfiled (s.39(10)), so a
    quarter whose last month is Filed and whose first two the portal
    answered "not filed" (`gst_filed_returns.status` = NF) was filed
    quarterly even when the client master says Regular
    (`portalQuarterEnds`). A month never pulled, a failed pull, or a client
    registered in the quarter's last month proves nothing. The Duties and
    RCM steps say when only the portal shows it, so the scheme is corrected
    in Edit Client. RCM (`rcm.<month>`) is compared by quarter in the same
    way. The quarter's first two months read "In Jun 3B", not "Not fetched".
    Workings verified or locked before this keep their earlier reading
    (`portalQuartersLegacyFor`).
27. **GSTR-9C 9K2** takes the Sales ledgers tagged 4G1 (an e-commerce
    operator's u/s 9(5) supplies), whatever their rate.
28. **GSTR-3B 4(D) from July 2022 is 4D(2) only.** Notification 14/2022-CT
    (Circular 170/02/2022) turned 4D(1) into "ITC reclaimed which was
    reversed under 4(B)(2) in an earlier period", which is not ineligible.
    The as-filed 3B's 4D (Notice format inward row 4) takes only 4D(2) for
    periods from 07/2022 and all of 4D before (`gstr3bOld4D`). A month
    applied before 24 Oct 2026 shows as not applied on the Portal step
    until the as-filed 3B is applied again. The exact first period of the
    new form on the portal is not confirmed live (July or August 2022).
29. **Table 9 payable, nil heads.** Once the portal's Table 9 is in, its
    payable stands for every head, a nil head included; 4N fills in only
    while the portal's Table 9 is missing (the app before 24 Oct 2026 took
    4N for any head the portal had at nil).
30. **Set-offs through GSTR-3B** name only tables that carry tax: 3.1(a),
    3.1(b) and 3.1(d) for output, 4(B)(1) and 4(B)(2) for ITC. 4(D)
    reports ITC and reverses none.
31. **8C below nil** (a negative Table 13 or typed 8C) is a difference line
    that needs a reason (`g9.8C`): the portal takes no negative 8C.
32. **Table 15 refund rows carry interest, penalty and late fee / others**,
    as every row of the form does (the app had them on 15E–15G only).
33. **Applicability follows the scheme in force during the year**
    (`client_scheme_history`, Edit Client), not today's registration type:
    a year under Regular (or QRMP) for any part files GSTR-9 for that part,
    marked "part year" in the register and on the workspace chip
    (`schemeSpans`); a year wholly under Composition / TDS / ISD is not
    applicable. The firm, 24 Oct 2026.
34. **Capital goods sold u/s 18(6) (the firm, 23 Nov 2026).** Each asset sold
    in the year pays the higher of (a) tax on the transaction value and (b)
    the ITC taken less 5 percentage points for every quarter or part since the
    purchase invoice (Rule 40(2), Rule 44(6)). "Higher of" is compared on the
    total; the shortfall (b − a) is split over the heads of (b) in proportion
    (IGST bought and CGST + SGST sold is common, so a head-by-head comparison
    would be wrong). A sale not in a Sales ledger is added to Table 4 (4B for a
    registered buyer, 4A otherwise), to the 9C Table 9 rate row and to the
    Duties & Taxes "as per P&L" output tax.
35. **The shortfall is an ITC reversal**, a computed Table 7H line, unless the
    client paid it as extra output tax on the invoice (then it is in Table 4).
    Not yet dealt with in the year, it is Annexure-3 row 5 and an input-side
    payable. Not yet posted to the books' ITC ledger, it is taken off the book
    figure of the ITC reco (row 25) and is Annexure-2 A3, so Tables 12/13 and
    Annexure-2 J are not disturbed by it.
36. **ITC taken is the credit availed**, before any Rule 42/43 reversal; the
    figure after Rule 43 reversals to date is shown for information. TRAN-1
    credit counts as ITC taken, from the original invoice date. ITC not taken
    (blocked, never availed) and the scrap proviso (refractory bricks, moulds
    and dies, jigs and fixtures) pay tax on the transaction value only.
37. **GSTR-9C 5O** carries the sale value of capital goods sold outside the
    P&L revenue (Annexure-5), added to what is typed in 5O, and overridable
    (`t5OCg`, source-locked like the other filled-in 9C figures). Annexure-1
    adds the same value and tax to the books side.
38. **A quarter is three months from the invoice date**, not a calendar
    quarter; a part counts in full, so a sale on the invoice date is quarter 1
    and one on the same date three months later starts quarter 2; 20 quarters
    reduce the credit to nil (`src/lib/gstr9/quarters.ts`, shared with Rule
    43 and s.18(4)). Assets written off, lost or destroyed (s.17(5)(h)) are
    recorded but not computed.

39. **Rule 42 working** (ITC reco › Rule 42/43; `src/lib/gstr9/rule42.ts`,
    checks `node scripts/verify-gstr9-rule42.mjs`; Kunal, 23 Nov 2026, the
    roadmap's recommended options). Off until switched on per client and FY;
    while off, 7C is as typed in Table 7. While on:
    - per tax period (month, or quarter for QRMP), per head:
      C1 = T − (T1 + T2 + T3), C2 = C1 − T4, D1 = E ÷ F × C2, D2 = 5% × C2;
    - **T** is the credit credited to the ledger (rule 42(1)(a), (d); Kunal,
      11 Dec 2026): the as-filed GSTR-3B 4A total (imports, RCM 4A(2) / 4A(3),
      ISD and all other ITC, the reclaims of earlier 4B(2) reversals included
      in 4A(5)) **less the period's 4B(2)** (Rules 37 / 37A, s.16(2)(b)/(c):
      off the ledger until reclaimed, so never apportioned twice; a reclaim
      counts in the period it comes back, a reversal of this year reclaimed
      next year in next year's T), less the capital goods credit in it (Rule
      43's). 4D(1) (ITC reclaimed, July 2022 on) is shown for information only
      (`itc4dReclaim`, re-import older months). **T3 untyped** is the period's
      4B(1) left after the typed Rule 42 / 43 reversals and the builder
      reversal (the year's figure taken off the periods in proportion), never
      below nil: s.17(5) credit is reported in 4A and reversed in 4B(1)
      (Circular 170/02/2022); a period where that leaves nothing takes the
      tags, and a typed T3 wins. A working **locked before 11 Dec 2026** keeps
      the 4A total base and tag-only T3 while locked (`r42BaseRule.ts`,
      `ctx.r42BaseLegacy`). **T1, T2, T4** and the capital goods credit are the
      Purchases / RCM credit-use tags for the year, spread over the periods by
      their share of 4A unless typed for a period;
    - **E and F per period** are the as-filed GSTR-3B 3.1 values
      ((c), and (a) + (b) + (c); 3.1(e) non-GST in neither, see below), kept by the parser from 23 Nov
      2026 (re-import older months), typed over where the books differ. A
      period with F nil takes the last period's E ÷ F; a period with no data
      takes the year's;
    - **E and F for the year** come from Sales: Part A is F; each Part B ledger
      has a Rule 42 class (defaulted from its Table 5 nature): exempt, nil,
      reverse charge outward, Schedule III para 5 and securities
      (at 1%) are in E and F; zero rated and interest on loans / Entry 84 and
      92A in F only; other non-supplies in neither. A typed "Rule 42 value"
      replaces the amount (land at stamp duty value);
    - **Non-GST supplies carry no reversal** (the firm, Kunal 11 Dec 2026,
      "no matter what"): GSTR-3B 3.1(e) and Sales 5F ledgers (class
      `non_taxable`) are in neither E nor F. This departs from s.2(47), under
      which a non-taxable supply (s.2(78): petrol, diesel, ATF, natural gas,
      crude, liquor for human consumption) is an exempt supply and Rule 42 would
      reverse on it; a client making such supplies carries that risk, which the
      tab's position note states. Schedule III items stay out as before. A
      working locked before 11 Dec 2026 keeps 3.1(e) and `non_taxable` in E and
      F, as reviewed;
    - **D2 is off** unless switched on with a reason;
    - **7C = the final for the year** (or the figure typed over it, §72); 7E keeps out of 4B(1) only the
      Rule 42 part the GSTR-3Bs reversed (the typed "Reversed" per period);
      Table 12 is not used for the true-up;
    - **Payables (input side)**: final less reversed, and interest u/s 50 at
      18% on the true-up from 1 April after the year, and on each short period
      from its return's due date (20th, 22nd for QRMP), both to the due date of
      the posting return (default 09 of the next year; a later one is warned).
      A period marked "Not utilised" (rule 88B(3)) carries no interest and
      needs a reason. A re-credit is shown, never netted;
    - difference lines: F and E books vs Σ periods (reason needed), final vs
      reversed (informational, settled in Payables);
    - export paper **C2A RULE 42-43** (with ITC reco and the full set).
    Builder project credit and the 9C wording: positions 42 and 43.

40. **Rule 43 working** (same sub-tab and switch as Rule 42;
    `src/lib/gstr9/rule43.ts`, checks in `scripts/verify-gstr9-rule42.mjs`;
    Kunal, 23 Nov 2026). It reads the client's `capital_goods_register` (§9)
    and its dated changes of use (`capital_goods_use_history`, written from the
    Rule 43 grid's "Use now / Since / Use before"):
    - an asset is in **Tr** for each month of the 60 from its invoice month
      while it is in common use on the month's last day, not from the month
      it is disposed of (the sale is s.18(6)'s, position 34), and only when
      credit was taken (`itc_route` not `not_taken`);
    - **Tc** is the register's ITC; an asset that came into common use from
      exempt-only / non-business use counts that credit less 5 points for every
      quarter or part from the invoice to the change (`quarters.ts`, the
      helper s.18(6) uses); one that came from taxable-only use keeps it whole;
    - **Tm = Tc ÷ 60** (rounded to the paisa), **Te = E ÷ F × Tr** per tax
      period at the Rule 42 working's E ÷ F for that period (so a QRMP quarter
      and a period without turnover follow Rule 42's carry);
    - **no annual re-computation**: 7D = Σ Te (superadmin override
      `r42.final7D`, locked in the DB too, `20261123150000`); 7E keeps out of
      4B(1) the Rule 43 part the GSTR-3Bs reversed (typed per period);
    - **Payables (input side)**: Σ Te less reversed, and interest u/s 50 at 18%
      on each short period from its return's due date to the due date of the
      Rule 42 posting return; "Not utilised" on the Rule 42 grid covers both;
    - an asset leaving common use in the year is flagged for review (rule 43
      has no re-computation; s.17(2)); capital goods credit tagged in the year
      with no common asset in the register is warned;
    - with the working off, 7D and 7E are as before (typed in Table 7).

41. **Builder advance roll-forward** (Sales › 9C Table 5 · Advances, the last Sales tab, Builder
    clients only, moved from the GSTR-9C step on 24 Nov 2026 at Kunal's request;
    GSTR-9C Table 5 links to it; `src/lib/gstr9/builderAdvances.ts`, data
    `builderAdvancesData.ts`, card `sales/BuilderAdvances.tsx`, paper D2A; the firm's TURNOVER IN 9C sheet,
    approved 23 Nov 2026; `node scripts/verify-gstr9-builder-adv.mjs`). Stored in
    the year's gstr9c doc as `builderAdv` (null = off). Advance received in the FY =
    closing advance − opening advance + revenue recognised; received and sales to
    date roll on; unadjusted at end = received to date − sales to date. While on it
    fills 5B (opening unbilled), 5C (closing advance), 5H (closing unbilled), 5I
    (opening advance), and 5J / 5O from its listed adjustments; the typed values of
    those six rows are not used. Positions taken (the plan's recommended options):
    an advance refunded to a cancelled member is **5O (+)** with its reason (5J only
    where a credit note was raised in the books, and then **5J (+)**: Table 5 adds 5J, the
    government utility's sign, which the card and paper D2A had shown as "Less" until 2 Dec 2026); the **tie-out with collections** is a
    check only, never a source of Table 5 (keeps §5): total collected from customers
    less GST included, cheques returned and refunds paid, against the advance
    received. The card's Table 5 and paper D2A list **every** row that makes up 5P with the utility's
    signs (`src/lib/gstr9/table5Lines.ts`: 5P = A + B + C + D − E + F − G − H − I + J − K − L + M + N + O),
    5O split into its roll-forward lines and its capital goods part, so the list always adds up to 5P;
    before 2 Dec 2026 it showed only the roll-forward's rows, and a capital goods sale in 5O made it
    look ₹ off. Table 5 equals the advance received only while **5A is the revenue recognised** in the
    roll-forward: the diff line `gstr9c.builder.5A` (5A − revenue) stays open until they agree or a
    reason is given, and the card warns when the advance received or 5P comes out negative. Because the firm's builders' GSTR-1 and GSTR-3B were mostly not prepared
    in this app, the Builder module usually holds no receipts, so the tie-out is
    **typed from the collection register / bank book** by default; "Fill from Builder
    module" reads its receipts (excl. GST, bounced cheques left out) and refunds only
    where that year's receipts were recorded there, and says so when there are none
    (likewise "Suggest from cancellations" for 5O). 5Q stays the portal GSTR-9; back years are entered
    once and **closed** by a GST Manager / superadmin; revenue recognised is typed
    and warned when it differs from 5A. **One open year per client**, held by the
    trigger `annual_return_docs_builder_adv` (`20261123150000`): a year's roll-forward
    changes only while it is open, the year before (when it holds one) is closed and
    no later year is closed, and its openings equal what the year before carries
    forward (typed only for the chain's first year). A year is closed by its Annual
    Return lock or by `annual_return_builder_close_year` (`annual_return_builder_closes`,
    select-only, a reopen stamps the row); only the superadmin reopens
    (`annual_return_builder_reopen_year`, with a reason, never while a later year is
    closed or the year's sign-off lock stands).
42. **Builder project credit** (Kunal, 23 Nov 2026). For a Builder client
    (not No-ITC), the approved working of Builder › ITC Reversal (carpet
    area, `src/utils/builderItcReversal.ts`, BUILDER_GST_POSITIONS §7A) is
    read into the year whose GSTR-3B carries it (its posting period;
    `builderReversal.ts`, `builderReversalStore.ts`). With the Rule 42/43
    working on, Σ of its years' net Rule 42 adds to 7C and net Rule 43 to 7D,
    and both are kept out of 7E as already in that 4(B)(1). Per rule, a net
    below nil is a re-credit in 4(A)(5): shown (check 6H), never netted
    against the other rule or the turnover figure. The turnover method (E ÷ F)
    stays for credit common to the whole business; tag the project's own
    credit T4 or T2 on Purchases, or switch the turnover method off (then 7C /
    7D are the builder working only and the Rule 42/43 Payables lines are
    not used). A superadmin override of 7C / 7D replaces the whole figure.
43. **GSTR-9C Tables 13 and 15 from the working** (`rule4243Reasons.ts`).
    On the GSTR-9C step, "Add the Rule 42/43 reason" appends the working's
    lines (7C and 7D reversed, the builder part, what is still to reverse with
    interest) to Table 13 or 15, in the utility's characters only. It never
    writes by itself: the reasons are the auditor's. Table 16 is filled from
    Payables, Rule 42 / 43 included (§30); its earlier fill button is gone.

44. **Builder project credit with the Rule 42/43 switch off** (Kunal, 26 Nov
    2026, position A). The approved Builder › ITC Reversal working posted in
    this FY adds to 7C (Rule 42) and 7D (Rule 43) whether or not the Rule 42
    working is switched on. With the switch off it adds to the typed 7C / 7D
    (ITC reco › Table 7 entries shows it as "+ builder") and is taken out of
    the 4(B)(1) that 7E defaults from, so it never lands in 7E.
45. **Every ITC input on ITC reco** (Kunal, 26 Nov 2026, position B). 6G
    (override), 6K–6M and 8C, 8E, 8F, 8G, 8H1 are typed on ITC reco
    (`gstr9form/ItcEntries.tsx`); GSTR-9 Tables 6–8 only show them, each
    typed figure a link to its entry. Same stored fields (`docs.gstr9`), so
    nothing moves in the data.
46. **Annexure-3 is the Payables register** (26 Nov 2026). Its total, set-offs
    and balance are the Payables lines, output and input side apart, with the
    Rule 42/43 payable and its interest as their own row, so the Overview's
    "DRC-03 balance to pay", Annexure-3 and Payables show one figure. A
    remainder of 1 paisa or more (`PAYABLE_EPS`) can be set off.
47. **Set-off caps** (Kunal, 26 Nov 2026, position D,
    `20261126100000_annual_return_setoff_caps.sql`). A set-off locks its
    evidence while it checks: a synced DRC-03 is capped per head at what it
    paid across every working of the client, an uploaded copy whose ARN is
    synced at that DRC-03, and an uploaded copy's ARN on record for another
    client is refused (an unsynced copy stores no amount, so it has no amount
    cap); a GSTR-3B effect is capped per head at that table's as-filed figure
    of the period across workings (uncapped while no 3B is pulled for it).
    An uploaded copy's ARN is checked too (16 Dec 2026,
    `20261218140000_annual_return_drc03_arn_checks.sql`, mirrored by
    `src/lib/gstr9/drc03Arn.ts`): it must be "AD" + the client's state code
    + MMYY + six digits + one check character, the DRC-03 date must fall in
    the ARN's month or the month after, an ARN one last character off a
    DRC-03 already on record for the client is refused as that DRC-03
    mistyped (pick it instead), and another client's ARN is refused naming
    that DRC-03's filing date.
48. **The GSTR-1A effect on Tables 4 and 5** (Kunal, 10 Dec 2026). From FY
    2024-25 the portal auto-populates GSTR-9 Tables 4 and 5 from GSTR-1, IFF
    and GSTR-1A (GSTN's consolidated GSTR-9/9C FAQs for FY 2024-25, Q5). Table
    4 here is the portal's system-computed figure while Table 5 is the books',
    so where the pulled figure leaves a GSTR-1A out, a supply the GSTR-1A moved
    between the tables (exports with tax in 4C turned into exports under LUT
    in 5A) is counted in both and 5N overstates the turnover. Outward reco ›
    **GSTR-1A effect** takes, signed, what the GSTR-1A added to or took off each
    of 4A to 4F, 4I, 4J (value and tax) and 5A, 5B, 5D, 5E, 5F, 5H (value), with
    a note of which GSTR-1A (`gstr9.g1a`). Table 4 = portal + effect (4N, 5N,
    the Outward reco comparison and the Table 17 tie follow); Table 5 stays the
    books', and its portal cross-check (`t5Portal`, `t5PortalTotals`) takes the
    effect. The final GSTR-9 still shows 4C / 5A differing from the
    system-computed GSTR-9 (§12), explained by a "GSTR-1A" remark naming the
    rows. The tab opens with a step-by-step guide (`reco/Gstr1aGuide.tsx`, 11 Dec
    2026: when to use it, who saves it, the signed entry with the example 4A
    +8,000, CGST / SGST +720, naming the GSTR-1A month and ARN, the Table 4 /
    Table 17 check, editing the same row on the portal before filing), and every
    books-vs-portal line of Tables 4 / 5, Annexure-1 and 4N vs Table 9 points to
    it from its disposition picker, as does Books vs GSTR-9 while a line is open.
    rows. Typed, not pulled (the extension does not read GSTR-1A figures), and
    a locked field: only the Firm Admin or a GST Manager changes it
    (Kunal, 11 Dec 2026; `ROLE_LOCKED_FIELDS` in `sourceLock.ts` and the
    trigger `annual_return_docs_role_lock`, `20261211150000`, which also
    takes it off the Firm-Admin-only `annual_return_locked_fields` of
    `20261210120000`). Case: CROWNGLOBE FY
    2025-26, GSTR-1 Nov 4,88,428.12 and Dec 4,54,094.99 exports with IGST,
    books and GSTR-3B without; 5N 45,61,289.46 → 36,18,766.35, Table 17 ties.
    `node scripts/verify-gstr9-gstr1a.mjs`.
49. **An earlier FY's supplies declared in this FY's returns** (Kunal, 17 Dec
    2026). The form's instructions: Tables 4 to 7 report the values of the year
    being filed only; the earlier FY reports such supplies in its Part V (Table
    10 / 11, declared by 30 November) with their tax in its Table 14. The
    portal's system-computed Table 4 / 5 sums every GSTR-1 of this FY, so March's
    supplies in the April return, an invoice of last year filed late, or an
    amendment of last year's invoice (4K / 4L) sits there too. Outward reco ›
    **Previous FY supplies** takes them off (`gstr9.prevFy`, positive figures as
    the portal row holds them, 4A to 4F, 4I to 4L value and tax, 5A to 5F, 5H,
    5J, 5K value), with a note naming the supplies and where the earlier FY's
    GSTR-9 reported them. Table 4 = portal + GSTR-1A effect − this; 4N, 5N, the
    Outward reco comparison, the Table 5 cross-check and the Table 17 tie follow.
    **Table 9 is not touched**: it is the tax paid in the returns filed during
    the FY (its heading), so it keeps their tax, and the line 4N (+ 10 − 11) vs
    Table 9 adds the tax taken off back (`g9.4n9`). An informational line sets
    the tax taken off against the previous FY's Tables 10 − 11 on Annexure-4
    (`ann4.prevfy`). If the earlier FY's GSTR-9 left them out (or they were
    declared after its cut-off), they are reported nowhere else: leave them in
    this year's Table 4 and say so in the remark. The final GSTR-9 shows the rows
    differing from the system-computed one (§12), explained by a "Previous FY"
    remark. A duty, **Previous FY supplies in GSTR-9**
    (`edit_annual_prior_fy_supplies`, Firm Admin and GST Manager on day one;
    `DUTY_LOCKED_FIELDS` and `annual_return_docs_role_lock`, which since
    `20261219110000` asks duties for `g1a` too). The portal bridge flags GSTR-1
    invoices / notes dated in an earlier FY (`docs.prior`) and points 4K / 4L
    amendments of earlier documents here. Opt-in data, so locked workings are
    unchanged. Case: a builder, FY 2025-26: the April 2025 return declared FY
    2024-25 advances of 53,33,333.33 (CGST / SGST 40,000) in 4F and 26,66,666.67
    non-GST; Table 17 from the books 21,33,333.33 was short by 32,00,000 until
    they came off. `node scripts/verify-gstr9-prev-fy-supplies.mjs`.
50. **Additional liability declared in GSTR-9, paid by DRC-03** (Kunal, 17 Dec
    2026). The form's note on Part II lets additional liability of the year that
    was not declared in GSTR-1 / GSTR-3B be declared in this return. §16 keeps a
    DRC-03 payment out of GSTR-9 by default; where the firm chooses to declare
    the supply, Outward reco › **Additional liability** (`gstr9.addl`, 4A to 4F,
    4I, 4J value and tax, with a note naming the supplies and the DRC-03) adds it
    to Table 4 (Table 4 = portal + GSTR-1A effect − previous FY supplies + this)
    and its tax to Table 9's payable when Table 9 comes from the portal. Table 9
    paid stays what the 3Bs paid, so the Table 9 payable-vs-paid line shows the
    DRC-03 amount (informational when it equals the additional tax), and the
    clause-9 difference (books payable less Table 9 paid) still puts it in
    Payables, whose DRC-03 set-off and the Annexure-1 payable-vs-paid disposition
    keep the existing gate. The Outward reco row then ties by figure and the
    Table 17 tie includes the supply. "Add the books difference here" fills each
    of 4A to 4F where the books exceed GSTR-9. A duty, **Additional liability in
    GSTR-9** (`edit_annual_additional_liability`, Firm Admin and GST Manager on
    day one; `annual_return_docs_role_lock`, `20261219120000`). Opt-in data;
    locked workings unchanged. Case: the same builder, FY 2025-26: B2C
    21,33,333.33 (CGST / SGST 16,000) in the books, not in the returns.
    `node scripts/verify-gstr9-prev-fy-supplies.mjs` checks both positions.

Carried over from the workbook as-is (firm positions, flagged in the UI):
all Part B RCM goes to 6C input services unless a
category is set to 6D/6F, inputs / capital goods, or No ITC (positions 24–25);
interest/FD income is Non-GST (5F).



51. **Carpet-area Rule 42 / 43 for a Partial ITC builder** (Kunal, 18 Dec
    2026, positions A1 to A13 of the plan doc; `src/lib/gstr9/builderCarpet.ts`,
    card ITC reco › Rule 42/43 › Carpet area method, `node scripts/verify-builder-carpet.mjs`).
    For a client with sub-type Builder and ITC type Partial ITC the turnover
    method is replaced by carpet area (Rule 42(1) provisos): E/F per period
    from the projects' carpet (scheme per project, dated versions, units kept
    to sell after completion in E), else the client profile areas. Due = C2 ×
    E/F + T2 (Rule 42) and Te (Rule 43, same ratio); the carpet reversal
    actually made is 3B 4(B)(1) less typed T3 and the completion working posted
    that period. No annual true-up (Rule 42(2) excludes 5(b)): an excess
    carries forward inside the FY only and is otherwise held to completion; a
    short goes to Payables with interest from the period's due date to the
    posting period's (none when Not utilised). 7C = reversed + payable (Rule
    42), 7D the same for Rule 43; never 7E and never Table 12, even when paid
    in the next FY (flagged to Kunal against his Table 12 rule, consistent with
    position 39). Duties & Taxes › Input shows the carpet due / reversed /
    short per 3B period. Workings locked before 18 Dec 2026 14:00 UTC
    (`CARPET_FROM`) keep the old rule. The completion working (Builder › ITC
    Reversal) takes the carpet reversal reported in a year's 7E / 7H as
    reversed under Rule 42 (A13) and runs interest from 1 April after the
    completion FY for every year (A2); workings approved before then keep
    their frozen figures. SQL `20261219210000_builder_carpet_rule42.sql`.
    **Capital goods in the carpet working (26 Dec 2026).** Only assets on the
    capital goods register leave C2, in the month of their invoice, and Rule
    43 takes them (Te over 60 months). Capital goods credit tagged on
    Purchases but not on the register stays in C2 and is reversed at E/F in
    its month, as the GSTR-3B does (ITC Summary), with a warning on the card.
    Before, the year's tagged credit was spread over every month by its share
    of 4A and, with an empty register, reversed nowhere, so each month's due
    fell short of the GSTR-3B's; the turnover method keeps the spread because
    its yearly true-up settles it. The Rule 43 part read as reversed is never
    more than the period's carpet reversal (a month that reversed nothing has
    nil in both parts, so Short is never above Due).
    **A later catch-up settles earlier months (Kunal, 26 Dec 2026; replaces
    "never backwards" of A11).** A period's excess first settles the same
    FY's earlier shorts, oldest first, then is carried forward. The settled
    tax is in 7C / 7D once (as reversed) and out of Payables; its interest
    runs from the short period's due date to the day the settling GSTR-3B was
    filed (its due date when not known). Never across a year.
    **The area split on Duties & Taxes › Input (26 Dec 2026).** For a Partial
    ITC builder only, a box above the month grid shows residential, commercial
    and total carpet with their shares and the reversal share E ÷ F
    (`carpetSplits` / `carpetSplitRows`), one pair of columns per run of months
    when a dated area changes it, and project by project when there are several.
    A due figure's tooltip shows common credit × share, and the RCM ITC inside
    it: the base is the as-filed 3B's whole 4A, RCM included in the month it was
    taken, though the grid's books columns beside it leave RCM out. The same split and the
    period-wise due / reversed / short go into export paper B4 and the phone's
    Duties & Taxes step. Every other client sees none of it.

## 7. Portal fetch (browser extension)

Extension 0.3.3 or later is needed for the GSTR-9 pull; the Portal step
checks the version before starting it.

- **As-filed GSTR-3B** (12 months): the existing `gstr3b_pull` mode,
  started from the Portal step. The workspace then reads
  `gst_filed_returns` (`'GSTR3B'`, `'MM/YYYY'`) and shows a preview before
  applying.
- **GSTR-9 system-computed**: new `gstr9_pull` mode — after login it calls
  `/returns2/auth/api/gstr9/details/calc?ret_period=03YYYY&gstin=…` and
  `formdetails?rtn_typ=GSTR9`, and saves the raw JSON as `GSTR9_CALC`. The
  workspace parses it (`src/lib/gstr9/portalParser.ts`, tolerant of the
  known key aliases) and previews it before applying.
- **Upload**: the same parser accepts the JSON saved from the portal.

## 8. Where things live

| Concern | Code |
|---|---|
| Stored shapes, defaults | `src/lib/gstr9/types.ts`, `defaults.ts` |
| Every figure and difference line | `src/lib/gstr9/engine.ts` (`computeWorkings`, `diffStatus`) |
| Portal JSON parsing / applying | `portalParser.ts`, `portalImport.ts` (`applyHandEdits` for any typed portal figure) |
| Load / save / lock / history | `store.ts`, `components/gstr9/WorkspaceContext.tsx` |
| Revision log in words | `audit.ts`, `components/gstr9/overview/RevisionHistory.tsx` |
| Applicability register (home) | `applicability.ts`, `register.ts`, `components/gstr9/register/*`, migration `20261003100000_annual_return_applicability.sql` |
| Source lock (duty Type over source figures) | `sourceLock.ts`, migrations `20261002100000_annual_return_source_lock.sql`, `20261223150000_annual_return_source_duty.sql` |
| Sign-off checklist / roles | `signoff.ts`, `components/gstr9/overview/LockPanel.tsx` |
| Allotment & sign-off (three stages) | `src/lib/gstr9/signoffFlow.ts` (rules), `src/lib/gstr9/store.ts` (RPCs), `src/components/gstr9/signoff/*`, `src/components/gstr9/register/Signoff*.tsx`, migration `20261011100000_annual_return_allotment_signoff.sql` |
| Payables & set-off | `payables.ts`, `components/gstr9/payables/*`, `steps/PayablesStep.tsx` |
| Audit / sign-off / set-off schema | `supabase/migrations/20260929100000_annual_return_audit_signoff_payables.sql` |
| Grid behaviour (keys, paste, `=a+b`, SGST mirror) | `components/gstr9/grid/*` |
| Steps | `components/gstr9/steps/*` + one folder per step |
| Exports — working papers (Excel via ExcelJS, PDF via jsPDF), GSTR-9 PDF, Notice PDF | `export/papers.ts` builds one working-paper model (WP refs A1 Cover … F1 Revision history) that `export/excel.ts` and `export/pdf.ts` both render, so the two never disagree; `exportWorkbook.ts` / `exportPdf.ts` are the entry points. Every figure comes from `computeWorkings`; the paper layout keeps the firm's sheet names and row labels. ExcelJS and the renderers are lazy-loaded chunks. |
| Acceptance test | `scripts/verify-gstr9-engine.mjs` (needs the workbook path) |
| GSTR-9C portal JSON (offline utility v2.9: shape, codes, checks) | `gstr9cJson.ts`, `components/gstr9/gstr9c/PortalJsonPart.tsx`, `scripts/verify-gstr9c-json.mjs`; read `docs/GSTR9C_PORTAL_JSON.md` (14T is S − R on the form) |

## 9. Capital goods register and s.18(6)

The client's capital goods are one client-level register,
`capital_goods_register` (migration `20261123120000`), shared with the Rule
42/43 working: purchase columns (invoice, supplier, ITC per head, put-to-use
date, use class, with dated changes of use in `capital_goods_use_history`)
and disposal columns (date, value, rate, output tax, buyer, the scrap proviso,
related party, whether the sale is in a Sales ledger, how the shortfall was
dealt with, whether it is in the ITC ledger). RLS is open to public; every
change is in `gst_change_log`; a trigger refuses an edit in a locked year,
judged by the year of the date it touches (a sale by its disposal year, a
purchase change by its invoice year; a new asset by its disposal year only).

The Sales step's tab **Capital goods sold** shows the assets sold in the
working's year (and sales still without a date) and computes each
(`src/lib/gstr9/capitalGoods.ts`, `computeCgSale`, `summariseCgYear`); the
engine reads the register through `WorkspaceContext.capitalGoods` and lands
the figures as §6 items 34–37 say. **Annexure-5** (Annexures step, and paper
C6 of the Excel / PDF working papers) is the per-asset computation schedule.
Checks: `node --experimental-strip-types scripts/verify-capital-goods-sold.mjs`.

**Excel template and import (30 Nov 2026).** The tab's *Download template*
gives a working paper (W/P ref AR-CG-01, the house style: Instructions,
the entry sheet *Assets sold* with drop-downs and checks, SGST worked from
CGST) carrying this year's assets with their Ref; *Import from Excel* reads
it back by its column heads (`src/lib/gstr9/capitalGoodsExcel.ts`). Every
row is checked and shown (new, updated by Ref, refused, with each problem by
row and column) before anything is written; a row with an error is left out
whole; an updated asset keeps what the sheet does not carry (put-to-use
date, use class and history, Rule 43 reversals). The import then saves as a
grid edit does (a locked year is refused by the database). Checks:
`node --experimental-strip-types scripts/verify-capital-goods-excel.mjs`.


## 10. Remarks read into GSTR-9 effects (25 Nov 2026)

Kunal asked (25 Nov 2026) that a remark written on a difference line be read and its GSTR-9 effect suggested, and that a remark saying the effect was given in the next FY be carried into the next FY's GSTR-9.

- **Reading** (since 30 Dec 2026 a save reads by the rules only; the GST Assistant reads when Ask the assistant is pressed, §54). Saving a reason reads it at once: first by rules (`src/lib/gstr9/remarkEffects.ts`, `suggestFromRules`: months or FYs named against the FY, ITC or outward by the line, reversed / credit note / DRC-03 / timing words, the line's difference or one named amount spread over its heads), then by the GST Assistant (Edge Function `gst-assistant`, mode `remark_effect`, `remarkEffect.ts`), whose reading replaces the rules' if the remark is unchanged. A client with `ai_opt_out`, the assistant switched off or no key: the rules' reading stays. The reading is stored on the reason (`Justification.effect`) and shown in the reason pop-over and the Differences list.
- **Effects.** `next_fy_t10` (Table 10), `next_fy_t11` (Table 11), `next_fy_t12` (Table 12), `next_fy_t13` (Table 13, and 8C follows it less import of goods, §76), `prev_fy_itc` (6A1), `pay_drc03` (Payables), `timing`, `no_effect`.
- **Nothing changes until a person applies it.** The kind and amount can be edited first. *Add to Table N* adds the amount to that table of this FY's GSTR-9 (a Table 12 still on its computed figure is fixed as typed at computed + amount); *Already in Table N* records it without writing; *Dismiss* drops it. *Undo* takes off exactly what was added (and puts Table 12 back on its computed figure). A reason with an applied effect cannot be cleared before Undo; a changed remark is flagged and read again. Both writes go through the working's own saves (locks, source locks, change log).
- **Next FY.** The FY after reads the previous FY's *applied* next-FY effects (`carriedEffects`): a card on the Overview and Annexure-4 lists them with where each goes this year (Table 13: 6A1, not 6B; Table 12: out of Table 7; Tables 10 / 11: out of Table 4) and compares their totals with Annexure-4 (fill it from last year's working, which now holds them); and the reason pop-over of an ITC or outward line offers a ready reason built from them (*Use as reason*). Nothing in the next FY is written by itself.
- **Exports.** C5 Differences carries the effect, its next-FY treatment and its status (Big4 papers, same layout).
- Check: `node --experimental-strip-types scripts/verify-remark-effects.mjs`.

**DRC-03 is never Table 12 (Kunal, 18 Dec 2026).** ITC paid back through DRC-03, in this FY or the next, is a DRC-03 payment (`pay_drc03`, Payables); Table 12 holds only ITC reversed in the next FY's GSTR-3B. The rules read a remark saying "DRC" alone ("reversed via DRC") as DRC-03, and the AI is told the same.

## 11. Figure links to their source (25 Nov 2026)

Every figure on the GSTR-9 and GSTR-9C steps that comes from another step is a
link (dotted underline): a click opens that step and tab, scrolls to the source
row and flashes it (and the head's cell where it maps one to one). Typed rows,
figures a superadmin has typed over, and totals added up on the form itself are
not links.

- Mechanism: every row of the workspace's shared tables (`SheetGrid`,
  `MatrixTable`, `FormTable`, `reco/FigureTable`) carries
  `data-fig="<table label>|<row id>"` and each cell `data-col`
  (`src/lib/gstr9/figureLinks.ts`). A `FigTarget` names the step, tab params,
  table label, row and column; `<FigLink>` makes the figure clickable and
  `<FigureFocus />` (mounted once on the page) waits for the row, scrolls and
  flashes it (`src/components/gstr9/figure/FigLink.tsx`).
- Targets: `gstr9form/sourceTargets.ts` (Tables 4 to 8), `sourceTargets2.ts`
  (Tables 9 to 14), `gstr9c/sourceTargets.ts` (9C). **Renaming a table's
  `label` or a row id breaks its links**: search these files when you do.
- Portal data's inner GSTR-9 tab is in `g9portaltab`, its GSTR-3B tab in `g3btab`.
- A figure that is a sum lands on its first or main row (e.g. 9C 7B on 5D).
- Exports: on D1 (GSTR-9), D2 (GSTR-9C) and D3 (Notice) a figure links to the
  exact row and head of its source paper, in Excel (`#'Sheet'!E27`, written into
  the sheet's hyperlinks after ExcelJS so the cell stays a number) and in the
  working-papers PDF (the page of the row). Source rows carry `anchor`; a link
  whose anchor is missing falls back to a shorter anchor, then the paper's A1,
  and a link to a paper not in a one-step export is dropped
  (`src/lib/gstr9/export/model.ts`).

**Every tab (25 Nov 2026, later).** The same links run on every step: a figure
locked, computed or carried from another step or tab opens its source
(targets in `src/components/gstr9/figure/targetsData.ts` for Portal data,
Sales, Purchases, Duties & Taxes and RCM, `targetsReco.ts` for Outward / ITC
reco (incl. 9C Table 14), `targetsFinish.ts` for Annexures, Notice, Payables,
Overview and Review; a difference line opens its own row, `diffTarget`). A cell
a superadmin may type over keeps typing and its source chip carries the link.

**What to type, at a glance.** Cells look as in the firm's working papers
(`--cell-input` tokens, `SheetGrid`, `figure/CellLegend.tsx` shown under each
step heading): a cell to type is pale yellow with blue figures (an empty one
outlined); a figure from another tab is green with a dotted underline (a link);
computed or locked figures are grey. A locked working shows no yellow cells.

## 12. The final GSTR-9 against the system-computed GSTR-9 (26 Nov 2026)

Kunal asked (26 Nov 2026) that the GSTR-9 step show where the final GSTR-9 differs from the portal's system-computed GSTR-9 in a different colour, with a summary of the remarks that explain it.

- **What is compared** (`src/lib/gstr9/variance.ts`, `systemVariances`): the portal's GSTR-9 (`docs.portal.gstr9`) against the working's (`workings.g9`), cell by cell: Table 4 (its sub-totals 4H, 4M, 4N added up the form's way; in practice 4G, which follows RCM Part A), Table 5's values (books against the portal's; 5G, 5L, 5M from its rows, 5N = 4N + 5M − 4G − 4G1 of the portal), 6A, 6G, 8A, and the Table 9 tax payable (only while the portal's Table 9 is in). A cell differs when |final − system-computed| exceeds the working's tolerance. Nothing is compared while the portal's GSTR-9 is not fetched.
- **On screen.** A differing cell is peach with dark orange figures and a bar on its left (`--cell-variance` / `--cell-variance-foreground`, light and dark, Tailwind `cell-variance`); hovering shows "System-computed ₹x · final ₹y · difference ₹z". `MatrixTable` and `FormTable` take an optional `variance` lookup, `SheetGrid` a `variance` cell tone (Table 9's payable). The legend shows the swatch on this step only; each table's tab carries a count ("n differ from portal").
- **Inside each table, folded** (Kunal, 26 Nov 2026: no separate card, shown in the relevant clause only, compressed by default): Tables 4, 5, 6, 8 and 9 open with a one-line strip ("n figures of Table x differ … · k without a remark") that expands to that table's differing cells and its part of the summary. It lists each differing cell (row, head, both figures, the difference, the final a link to its row) with the remarks that bear on it: reasons on its own difference lines (`related` keys, e.g. 5D ← `g9.t5.5D`, 4G ← `rcm.*`, 9A ← `g9.t9.igst`) with their GSTR-9 effect (§10), and, by table, the GSTR-9C reasons tables (6 and 8 → Tables 4 / 5, 10 → 9, 13 and 15 → 6 / 8) and the self-check's No notes (by the question's step).
- **Summarise with AI** sends the cells, every remark and Tables 10 to 14 to the GST Assistant (`gst-assistant`, mode `variance_summary`, `supabase/functions/gst-assistant/varianceSummary.ts`): a summary per table and the cells no remark explains. Without a key, with the assistant off, a client opted out of AI or any failure, the rules summary (`rulesSummary`: grouped by table, the remarks quoted; a cell is unexplained without a reason on a related difference line) is written instead and says so. The last summary is kept on the working (`docs.gstr9.varianceSummary`: overall, tables, unexplained, at, by, source, digest) through the working's own save, and is marked stale once the digest of the differences and remarks changes. A locked working keeps the one it has.
- **Exports.** D1 opens with the summary (or a rules summary built at print, marked so) and the table of differences, the final linked to its row; every differing figure of D1's Tables 4 to 9 is filled orange with both figures in its comment (`fill: 'variance'`, Excel and PDF).


## 13. Part-year working: a client deactivated or cancelled in the year (27 Nov 2026)

A client marked **Inactive at hand** in Edit Client now carries an **Inactive from**
date (`clients.inactive_from`, `20261127100000`; the first day not active). The
year's working covers only the months the client was active
(`src/lib/gstr9/activePeriod.ts`): from the later of 1 April and the registration
date to the day before the earlier of Inactive from and the registration's
Cancellation Date (`registration_cancellation_date`). A month with one active day
is an active month.

- **Superseded 19 Dec 2026 (the firm):** "Inactive at hand" and its Inactive from date
  are about **return filing only** and have no effect on GSTR-9 / 9C. The Services tick
  for GSTR-9 / 9C overrides them: every ticked client is listed on the register as an
  active client (no inactive tag, no greying, no hide switch; the count equals the
  Services tick count), and the year's working runs to the registration's cancellation
  date only (`activePeriod` is no longer given `inactiveFrom`). A row is greyed only when
  GSTR-9 is Not applicable for the year.
- **Applicability (position):** the ₹2 crore / ₹5 crore limits still read the FY's
  aggregate turnover, never pro-rated.
- **Working:** `computeWorkings` takes `ctx.activeMonths`; months outside are never
  asked for (no "GSTR-3B not fetched" line, self-validation's 3B question), the
  pull fetches only the active months (a QRMP client also the quarter-end month of
  a quarter with an active month), and the month strips show them Not active.
  Figures found after the period are not dropped: they open
  `period.outside.out` / `period.outside.itc` on the Portal data step, to explain or remove.
- **Sign-off:** a started working records the period it covers
  (`settings.coveredPeriod`, a revision-log entry and a change since sign-off). A
  locked working is not rewritten; the page says the period changed.
- **Exports:** the cover sheet's PERIOD COVERED, the Excel identification strip and
  the PDF cover carry the period; the as-filed 3B table marks months Not active.

## 14. Filed status from the GST portal on the Annual Return home (1 Dec 2026)

The all-clients home shows, per client, whether GSTR-9 and GSTR-9C are filed on the
portal (columns "GSTR-9 on portal" / "GSTR-9C on portal", a KPI tile, Excel columns).

- **Source.** Extension 0.20.2's mode `annual_status_pull` logs each client in and reads
  `returns/auth/api/formdetails?rtn_prd=03YYYY&rtn_typ=GSTR9` (and `GSTR9C`): status
  (`FIL` / `NF`), ARN and `fil_dt`. It writes `gst_filed_returns` rows `GSTR9_STATUS` /
  `GSTR9C_STATUS` at period `03/YYYY` (status Filed / Not filed / "Portal status X" /
  "PULL FAILED: …"; `pulled_at` only when the portal answered; the answer in `summary`).
  No new table or migration. The GSTR-9 call is confirmed live (the figures pull has read
  it since Oct 2026: `FIL` with ARN and date for filed years, `NF` for FY 2025-26); the
  `GSTR9C` type on the same call is **not yet confirmed live**.
- **Reading.** `src/lib/gstr9/filedStatus.ts` (pure; `node --experimental-strip-types
  scripts/verify-annual-filed-status.mjs`), `filedStatusLoad.ts` (the read). GSTR-9 also
  takes the status an earlier figures pull stored (`GSTR9_CALC` / `GSTR9_FILED`); Filed is
  final (a later "not filed" never undoes an ARN).
- **Verdict and colour** (design system status tokens), against the due date 31 December
  after the FY: Filed (success; "late Nd" in red when filed after it), Pending (warning),
  Due in ≤ 30 days (warning with a clock), Overdue (destructive, days counted), Pull failed
  (destructive outline), Not pulled (dashed, muted); Exempt / Not required / Not
  applicable stay muted. A client the portal shows filed is Filed even when exempt. The
  client name carries the worse of the two as a left accent, as in Filing Status.
- **Pull.** "Pull filed status" asks first (`FilingPullDialog`): every client that files,
  what the portal last said and when (IST), clients that cannot be logged in (no saved
  login, refused password), and Fetch only what is not filed yet / Re-pull all / Pick
  clients. It sends `__gstkPullSectionAllClients { mode: 'annual_status_pull',
  period_month: '03/YYYY', clientIds }`; the page reads the status again every 15 s until
  every client picked has been tried. GET only: nothing is saved or filed on the portal.
- **One client (1 Dec 2026).** Each row of the home has its own Pull button, inside its
  "GSTR-9 on portal" cell so it is in view without scrolling (2 Dec 2026), and the same
  button in the "GSTR-9C on portal" cell (7 Dec 2026; one pull reads both returns), and inside a client's working the step heading carries a "Portal 9 / 9C" chip
  with the same colours and a Pull button for that client alone (`FiledStatusChip`). Both
  open the same dialog with that one client (`single`: no Fetch missing / Re-pull all
  choice; it pulls whatever the portal last said) and run the same extension job with
  `clientIds: [id]`. The pull logic is one hook, `useAnnualStatusPull`, shared by the home
  and the working; `loadAnnualFilings(fy, clientId)` reads one client's rows.
- **The tile counts each return (2 Dec 2026).** "Filed on the GST portal" shows GSTR-9 filed over
  the clients that file it, then GSTR-9C filed over the clients that file 9C, then how many have
  both (the Filed filter). Before, only clients with both filed were counted, so a filed GSTR-9
  whose 9C was still open did not count at all.
- **Portal filters, one return at a time (3 Dec 2026).** A "GST portal" row under the tabs filters
  GSTR-9 Filed / Pending / Overdue / Not pulled, the same for GSTR-9C, and together "Every return
  filed" and "9 filed · 9C pending", each with its count (`portalFiltersOf` / `portalFilterCounts`
  in `filedStatus.ts`). Pending is every pulled return not yet on the portal (Overdue its part past
  31 December); Not pulled includes a failed pull. Filed + Pending + Not pulled of one return add up
  to the clients that file it. Before, a client fell in Pending or Not pulled if either return did,
  so the tile read "60 pending, 38 not pulled" over 74 clients. The tile's figures open the same
  filters, and the Excel subtitle names the filter applied.
- **The filed PDF (2 Dec 2026).** With extension 0.20.3 or later, the one-client Pull (a row's
  button or the working's chip) runs mode `annual_pdf_pull`: it reads the status as above and
  downloads each filed return's PDF from the Annual Return page (VIEW, then the return's
  "Download … (PDF)"), kept only when the PDF shows the ARN, on rows `GSTR9_PDF` / `GSTR9C_PDF`
  (`summary.pdf_url`; why not, in `summary.note`). A green **PDF** link next to the status opens it
  through its short link (`FiledPdfLink`, `readPdfRow`). The all-clients Pull reads the status only.
  An extension before 0.20.3 reads the status only and the dialog says so. Not seen live when written.

## 15. Table 17 (HSN, outward) is compulsory and must tie (1 Dec 2026)

Kunal asked that the HSN summary of outward supplies be compulsory and that its taxable value tie, with the error put to whoever submits the working for verification. Mark prepared is refused, by the app (`src/lib/gstr9/hsnCheck.ts`, an automatic self-validation check) and by the database (`annual_return_selfcheck_problem`, `20261201100000`), unless:

- Table 17 has rows whenever there are outward supplies to summarise;
- every row carrying a value has an HSN / SAC code; and
- its taxable value equals **5N less 5F** within the working's tolerance (at least ₹1).

Why 5N less 5F: 5N is every outward supply the year reports in Tables 4 and 5 (4A to 4F with notes and amendments, 5A to 5F with theirs), already without 4G (the client's own inward reverse charge) and 4G1 (tax the e-commerce operator pays). Each of those carries an HSN / SAC except 5F, non-GST supplies (a builder's land value, Schedule III sales), so 5F is taken out. Advances on which tax was paid (4F) stay in: a builder's construction service is reported there before the invoice. Exempt and nil rated supplies (5D, 5E) stay in: they carry an HSN too. Tax is not checked against Table 4, only the taxable value. The app sends 5N less 5F with Mark prepared (`selfcheck.submitted.hsn`) and the database sums the Table 17 rows itself. This is an elected position, reversible if the firm reads the form otherwise.

**Verify and Lock too (2 Dec 2026).** A working prepared before 1 Dec 2026 could still be verified and locked with Table 17 empty. Verify and Lock now run the same check: the app refuses with the gap named, then stamps 5N less 5F in `selfcheck.hsnCheck`, and the trigger `annual_return_periods_hsn_guard` refuses the period row's move to verified or locked while `annual_return_hsn_problem` finds Table 17 empty, a row without a code, or a taxable value that does not tie (`20261202120000`).

**HSN Excel template (8 Dec 2026).** Tables 17 and 18 each have **Export template** and **Import template** (`src/lib/gstr9/hsnExcel.ts`, `HsnExcel.tsx`). The export is a working paper in the house style (W/P ref AR-9-17 / AR-9-18; Instructions sheet; entry sheet "HSN summary" in the on-screen column order, prefilled with the table's rows, a worked Total row and, for Table 17, the 5N less 5F figure and the difference). The import reads the sheet by its column heads, refuses a row with no or a bad HSN (4, 6 or 8 digits), a bad amount, rate or Yes/No, and warns (keeps the row) on a leading 0 Excel dropped, a unit GSTN does not know (UQC read through `src/lib/gstr1/uqc.ts`, a service is NA), a service with a quantity, a repeated HSN + UQC + rate and SGST differing from CGST. The rows imported replace the table's rows; before importing, the dialog shows Table 17's new total against 5N less 5F. The tie itself is unchanged: still checked at Mark prepared, Verify and Lock. Run `node --experimental-strip-types scripts/verify-gstr9-hsn-excel.mjs` after a change.

**Exempt and nil rated supplies, interest included (9 Dec 2026).** Kunal reported that Table 17 seemed not to count nil rated and exempt supplies. It does: 5N less 5F includes 5D (exempt) and 5E (nil rated), and the HSN summary must carry rows for them, as GSTR-1 Table 12 does. The gap in his case (FY 2025-26, short by ₹24,013.75) was an exempt ledger with no goods HSN, Interest Income ₹24,013.65 (the ₹0.10 left is rounding, within the ₹1 tolerance); the nil rated and exempt goods were already in at 0%. The tie is unchanged (no SQL). The check now names the Sales › Part B exempt / nil rated ledgers a shortfall is made of (the fewest, up to three, that make it exactly, leaving out a ledger whose amount a row already holds; never a guess), and Table 17 offers **Add a row for …**: the ledger's amount, rate 0, no tax; interest gets SAC 997113 (credit-granting services, the code used for exempt interest on loans, advances and deposits) and UQC NA, any other ledger leaves the code for the preparer. Under the table a line shows 5D and 5E against the Table 17 rows with no tax. The Mark prepared / Verify / Lock refusals and the import dialog name the same ledgers; the template's instructions say exempt interest needs a row. SAC 997113 is an elected default the preparer may change. Run `node --experimental-strip-types scripts/verify-gstr9-hsn-check.mjs` after a change.

**GSTR-1A (10 Dec 2026).** A Table 17 shortfall equal to a supply the GSTR-1 put in Table 4 and the books in Table 5 (or the reverse) is not a missing HSN row: the portal's system-computed Table 4 left out a GSTR-1A that moved it, and 5N counted it twice. Type the GSTR-1A on Outward reco › GSTR-1A effect (§6 position 48); 5N and the tie follow. The database check is unchanged: it reads the 5N less 5F the app stamps at each step.

**An earlier FY's supplies (17 Dec 2026).** A Table 17 shortfall equal to supplies of an earlier FY that this FY's returns declared (the April return carrying March's receipts) is not a missing HSN row: Table 4 should not hold them (Tables 4 to 7 report the year's own values; the earlier FY's Table 10 / 14 do). Take them off on Outward reco › Previous FY supplies (§6 position 49); 5N and the tie follow, and the check says so when Table 17 is short. Conversely a Table 17 row for a supply kept out of Table 4 (paid by DRC-03, which stays out of GSTR-9 under §16) shows as an excess, unless the supply is declared on Outward reco › Additional liability (§6 position 50). The database check is unchanged.

## 16. Books vs portal must tie: dispositions, DRC-03 and the gate (11 Dec 2026)

Kunal, 11 Dec 2026: whether a client files GSTR-9 alone or GSTR-9 and 9C, every difference between the books and
the portal must be tied, and must stop the filing until it is. Before this, any typed reason closed a line
("Justified"), the same difference was reasoned three times (the Table 4 row, the Table 4 total, Annexure-1 G),
Table 5 differences never blocked, and an unpaid Annexure-3 balance only asked one self-validation question.

**Books-vs-portal lines** (`DiffLine.bvp`, `src/lib/gstr9/bvpRule.ts`): Outward reco's Table 4 rows (`out.*`), the
Table 4 total (`out.total`), RCM 4G (`rcm.*`), Annexure-1 income (`ann1.income`) and tax payable vs paid
(`ann1.paid`), the Table 5 rows (`g9.t5.*`, no longer "for information"), and a new line `g9.4n9`: the tax in 4N
(+ 10 − 11) against Table 9's tax payable (the GSTR-3Bs), per head, which shows a supply left out of Table 4 whose
tax was paid in a 3B.

Such a line closes only when its figures tie (within the working's tolerance) or when its remark comes with a
**disposition**:

| Disposition | Closes when |
| --- | --- |
| Paid through DRC-03 | the remark names the DRC-03 (`DRC-03` / `DRC 03`); **DRC-03 stays out of GSTR-9** (the firm, 11 Dec 2026). The line is "untied" until Payables holds a DRC-03 set-off and nothing is left to set off. RCM paid in the next FY's GSTR-3B: §29 |
| Declared in Table 10 / Reduced in Table 11 | books higher (10) / lower (11) and that table holds a figure |
| Reported in another row | Table 4 ties on value and every tax head (a move inside Table 4), or Tables 4 and 5 together tie on value while Table 4 ties on tax (a supply in the wrong row). Since 15 Dec 2026 a tax difference left in Table 4 keeps it open. When Table 4 ties in total, the rows that still differ offset each other (typically the portal's original invoice in 4B and its GSTR-1 amendment in 4K−4L, while the books net it in 4B): picking "Reported in another row" on one of them fills a remark naming each row and Save reason closes them all together (`table4Offsets`; no separate button, Kunal 15 Dec 2026). Since 19 Dec 2026 (Kunal, V J Desai 4B −1,80,000 against 4K−4L +1,80,000) those offsetting rows close by themselves with that remark, status "Offset in Table 4", whatever was picked on them (a DRC-03 picked there is ignored and never reaches Payables); nothing to pick (`DiffLine.bvp.autoOffset`) |
| Value only, no tax | every tax head within tolerance |
| Portal tax higher, nothing due | no head shows more tax in the books |
| Previous FY supply | Table 4 / 5 rows: Outward reco › Previous FY supplies holds the difference on that row, on every head; §31 |
| Timing, evens out in the year | a month line (RCM by month) whose year total ties on every head; interest u/s 50 on tax paid in a later month is for the remark (added 11 Dec 2026) |

A remark effect the preparer recorded (Timing, Paid / to pay by DRC-03, Table 10, Table 11) stands for the disposition when none is picked (`dispositionOf`). A GSTR-1A, or a portal figure that leaves out a supply whose tax was paid in a 3B, is entered on Outward reco ›
GSTR-1A effect (§6 position 48); the row then ties by figure. The Table 4 total and Annexure-1 G take the closed
rows under them off their difference first (`bvp.residual`) and need a disposition only for what is left, so one
difference is disposed once. A Payables balance not yet set off is its own untied line (`pay.balance`), and the
self-validation question "Additional tax paid" is asked only of workings locked before the rule.

**The gate** (Kunal, 11 Dec 2026):

| | Mark prepared | Verify, Review & lock | GSTR-9C JSON |
| --- | --- | --- | --- |
| Line open (no disposition, remark missing, disposition that does not fit) | stops | GSTR-9 alone: stops; with 9C: shown | stops (`BOOKSTIE`) |
| Untied (DRC-03 or Payables not set off) | shown | GSTR-9 alone: stops; with 9C: shown | stops |
| Table 17 (HSN) | stops | GSTR-9 alone: stops; with 9C: shown | stops |

The app has no GSTR-9 JSON, so a client filing GSTR-9 alone is held at Verify and Lock (`signoffBlockers`); a
client filing GSTR-9C too is held only at the 9C JSON (`BOOKSTIE` errors, which `prepareJsonErrors` leaves to Mark
prepared's own checks). The app stamps `selfcheck.tieCheck` ({file9c, open, untied, hsnOk}) just before Verify and
Lock; the trigger `annual_return_periods_hsn_guard` (migration `20261211170000`) refuses Verify / Lock of a
GSTR-9-only client while open or untied is above nil or Table 17 does not tie, and lets a 9C client through.
This relaxes the Table 17 check at Verify and Lock of 9C clients (§15, 2 Dec 2026) and the open-difference check at
their Verify and Lock.

Workings locked before `BVP_FROM` (11 Dec 2026) keep the earlier rule while locked (`ctx.bvpLegacy`). Unlocked
workings follow it, so reasons given before on books-vs-portal lines are open again until a disposition is picked.
Run `node scripts/verify-gstr9-books-portal.mjs`.

**The recheck of 12 Dec 2026 (A to G).** Kunal asked why books and typed values did not seem to reach GSTR-9 and its
comparison with the system-computed return. Table 4 and Table 9 stay the portal's (11 Dec decision); the gaps were
elsewhere, chiefly ITC: 6B input services is the balancing figure, so 6J is nil by construction, and Annexure-2 J nets
to about 6K to 6M, which left "7J vs books" (for information) as the only ITC comparison. Now:

- **A. ITC.** `itc.books` (7J − books) is a books-vs-portal line. Its dispositions are ITC ones
  (`bvpDispositionsFor`): **Table 12** (reversed next FY; Table 12 must hold the excess on every head), **DRC-03**
  (Payables carries the gap not in Table 12, Annexure-3 row 3), **Table 13** (claimed next FY; Table 13 must hold the
  shortfall) and **lapsed** (books higher, not claimed; nothing due). A books error is corrected in the books, not
  disposed. Tables 10 / 11, another row, value only and portal-higher do not fit ITC lines.
- **B. Duties.** (Since 25 Dec 2026 the year's total asks and the months are optional, §36.) The monthly output tax and input tax lines against the GSTR-3B (`dto.<m>`, `dti.<m>`) are
  books-vs-portal lines; **timing** fits month lines only (RCM, output, input), while the compared year ties. An input
  line reads its difference as return − books (`itcFlip`). The year's total leaves out the month lines closed on
  their own by any other disposition (14 Dec 2026, Kunal: Oct −710 and Nov +710 even out, while March's ITC of
  2,202.58 claimed in the next FY is its own line, closed by **Claimed next FY (Table 13)**). While a gap is left, the
  timing warning names the months that may carry it (a difference on the gap's head, the same way round) and the
  disposition that fits. Interest u/s 50 on tax paid late still goes in the timing remark.
  Input months whose GSTR-3B is not fetched (the "not fetched" line `dti.no3b`) are outside the compared year; when the
  pulled GSTR-9's 6A (not typed over) equals the fetched months' 4A on every head, those GSTR-3Bs claimed no ITC and
  join the year at nil (16 Dec 2026, Kunal: Aug 405 booked, Dec 2,385 booked, both claimed in Mar's GSTR-3B). Otherwise
  a gap they would fill is named with "fetch it on Portal data".
  **Reversed in GSTR-3B (Rule 42/43)** (`rev3b`, 14 Dec 2026, Kunal) fits an input month line where the return claims
  less than the books because that month's GSTR-3B reversed ITC straight in 4B(1) (Rules 38 / 42 / 43, s.17(5)) or
  4B(2) and the books did not: that month's (quarter's) 4B(1) + 4B(2) must hold at least the difference on every head.
  That GSTR-9 Table 7 shows the reversal is checked by the Table 7 vs 4B(1) line (`itc.7e4b1`).
  **Previous FY ITC claimed this year (6A1)** (`prev6a1`, 15 Dec 2026, Kunal: April's 3B claimed CGST / SGST 549 of
  the previous FY) fits an input month line where the return claims more than the books because that GSTR-3B availed
  ITC of the preceding FY, reported in that FY's GSTR-9 Table 8C / 13. This FY's GSTR-9 shows it in 6A1 (from 6A), so
  it stays out of 6A2, 6B (the balancing input services), 7J, 8B (6B alone) and the Table 12 base. 6A1 (Last Year
  Effect on Duties & Taxes › Input by default, or typed on ITC reco) must hold at least the difference on every head;
  months so disposed share 6A1 in FY order. Offered up to the November GSTR-3B only (a quarterly filer's Oct–Dec
  return counts): after the s.16(4) cut-off the claim is time-barred and goes to DRC-03. A recorded `prev_fy_itc`
  remark effect stands for it. Annexure-4 still compares the previous FY's clause 13 with this 6A1.
  **Split across reasons** (18 Dec 2026, Kunal: Jan–Mar quarterly 3B claimed IGST 6,104.20 reversed in the June 2026
  3B, and CGST / SGST 2,790 each that was not): one line may carry two or more dispositions, each for its own part
  of the difference per head (and value), saved as `Justification.split` (`disposition` is then unset). The parts
  must add up to the whole difference on every head; each reason is picked once. A "Timing" part must even out within the year once
  this line's other parts and the months closed on their own are left out (Kunal, same day: IGST on Table 12, CGST /
  SGST 2,790 as timing against Aug 405 + Dec 2,385); a month split this way counts only its other parts as closed
  on its own for the other months' timing check. Each part is checked on its own amount exactly as a whole-line disposition is
  (Table 12 must hold the Table 12 part, a DRC-03 part needs the DRC-03 named, and so on). Payables carries only the
  DRC-03 part, the Table 12 credit taken off the ITC family's DRC-03 counts only the Table 12 part, and 6A1 is shared
  out by the 6A1 part. The status reads "Split: A + B". In the reason pop-over: "Split across reasons", pick the
  reasons, type each part's amount; "Left to place" must read nil before Save.
- **C. Tables 10, 11, 14.** Table 10 / 11 as a disposition must hold at least the line's own difference (value and
  each head), not merely a figure. Table 14 payable = tax on Table 10 less Table 11 (worked out, a minus
  included, since 31 Dec 2026, §73); `g9.t14.paid`: paid = payable, the same minus by itself where payable is one; `g9.t14.drc03`: what Table 14 shows paid needs a set-off on the output side of
  Payables. These must tie (no reason closes them). Read with the 11 Dec rule: DRC-03 stays out of GSTR-9 when
  the disposition is DRC-03; when it is Table 10, the form's Table 14 shows the tax paid for it.
  POSITION (17 Dec 2026, Kunal): a Table 10 supply is declared in the next FY's GSTR-1 (up to November) and its tax is
  normally paid in that year's GSTR-3B, so no DRC-03 exists. A GSTR-3B set-off (Payables › Record a set-off ›
  GSTR-3B: the return period, 3.1(a) / (b) / (d), filing date and the filed copy; capped by the database at what that
  3B table holds as pulled, `20261126100000`) in a return period **after this FY ends** backs Table 14 paid exactly as
  a DRC-03 does (`isAfterFyPeriod`, `payables.ts`). A GSTR-3B of this FY does not: its tax is already in Table 9.
- **D. Typed-over portal figures.** When a pulled GSTR-9 cell is first typed over, its system-computed figure is kept
  (`PortalDoc.system`, `applyHandEdits`; a re-import takes it off), and `typed.<path>` needs a reason; a Table 9
  payable typed over the portal's gives `typed.t9payable.<head>`. Cells typed before 12 Dec 2026 carry no system figure.
- **E. Table 5.** 5I, 5J and 5K are compared with the portal's Table 5 debit notes and amendments.
- **F. Table 7.** `itc.7e4b1`: 7A2 + Rule 42 / 43 as reversed + 7E against the GSTR-3Bs' 4B(1), shown when they
  differ (a typed 7E, or 7A2 / 7C / 7D above 4B(1)). More reversed in GSTR-9 is paid by DRC-03; less is corrected.
- **G. GSTR-9C Tables 11 and 16** reach Payables (9C clients): Table 11 above the clause-9 difference (output, `c11`)
  and Table 16 above Annexure-3 row 3 (input, `c16`), so the same tax is never counted twice. Since 24 Dec 2026 both tables are filled from Payables and only a typed
  figure counts here, above the side's whole tax (§30).

All of these follow the gate above and leave workings locked before `BVP_FROM` as they were.

**Tables 10 and 11 (11 Dec 2026).** The tie is now **5N − 5F + 10 − 11**: the year's turnover (5N + 10 − 11, the figure shown above Table 17 as "Turnover") less non-GST supplies. Tables 10 and 11 are this FY's supplies declared or reduced through amendments in the next FY's returns; the books, and so an HSN summary filled from them, carry them, while 5N does not. Case: SBL-UK FY 2025-26, Table 17 from books ₹29,03,55,949 against 5N ₹21,21,68,482; the whole ₹7,81,87,467 excess was Table 10. This replaces the 5N less 5F tie of 1 Dec 2026 (also an elected position, not a firm sign-off). The database still reads the figure the app stamps, so a working stamped before this change is checked against the old figure until the page is reloaded and the step re-run; migration `20261211160000` only changes the wording of the database's refusal. `node --experimental-strip-types scripts/verify-gstr9-hsn-check.mjs`.

**"Paid through DRC-03" tax counted once (18 Dec 2026).** One difference can show on more than one books-vs-portal
line: excess ITC on its GSTR-3B month (`dti.may`) and again on the year's 7J vs books (`itc.books`); short output tax
on its month (`dto.*`), on its Table 4 row (`out.*`, with the total and Annexure-1 income as one view), on Annexure-1 payable vs paid and on 4N vs Table 9; RCM on its months or on the annual 4G
line. When each is closed as DRC-03 the tax is one DRC-03, so `drc03TaxOnce` (`bvpRule.ts`) adds the months of a
family as one view and counts the largest view per head; Payables' alert compares that (`payables.drc03Tax`), not the
plain sum of the lines, with what Payables carries (Hatish FY 2025-26: May's 20,116.95 CGST + SGST on both lines,
40,233.90 once, not 80,467.80). The lines table still lists every line and shows the once-only total below.

**Deducted rows read the other way round (Kunal, 25 Dec 2026).** Credit notes (4I, 5H) and downward amendments (5K) are shown as positive figures but taken off the total, so books above the portal there means less supply and less tax. Every reason that has a direction reads them turned round (`isDeductedLine`, `sameMoney.ts`; `asSupply`, `bvpRule.ts`): a March credit note in the books, reported in June's GSTR-1, is "Reduced in Table 11"; fewer credit notes in the books is "Declared in Table 10"; "Portal tax higher, nothing due", the tax a DRC-03 owes and split parts follow. 4K − 4L is one line already net of 4L and keeps the plain direction. A closed 4I moves the Table 4 total and Annexure-1 G the same way round, so they are covered by it. A remark effect applied on a row and on its total adds to Table 10 / 11 once, in either order (`capTotals`, `remarkEffects.ts`).

## 17. Payables are live, and say what the client still owes (12 Dec 2026)

Kunal (12 Dec 2026, Shyam Girdhar FY 2025-26): the Payables step must follow every change on the other steps, and
must say whenever anything is still payable after the DRC-03 set-offs.

- **Live.** Payables, Annexure-3 and the alert are the engine's `w.payables`, recomputed on every edit of any step.
  What other users or screens change outside the working's sheets (the set-off register, the DRC-03s synced from the
  portal, the capital goods register) is read again on opening Payables and whenever the browser tab comes back
  into view (`refreshLive` in `WorkspaceContext.tsx`), with a "Read again" link and the time it was read.
- **Sources** (input side unless said): clause 9 difference (output, Annexure-3 row 1), RCM to pay (output, row 2),
  excess ITC not reversed in Table 12 (row 3), other payments on the side chosen (row 4), Rule 42 still due and
  interest u/s 50, Rule 43 still due and interest u/s 50, s.18(6) shortfall not reversed (Annexure-5).
- **POSITION: Rule 43 reaches Payables on the register alone.** The Rule 42 switch ("Use for GSTR-9 7C / 7D")
  decides what 7C / 7D report, not whether the client owes the reversal: Rule 43's shortfall and its interest are
  carried whenever the capital goods register holds a common-use asset in the year (before, only with the switch
  on, so Shyam Girdhar's 13.40 + 1.20 was on the Rule 43 card but not in Payables). Not for a builder with no
  ITC, nor with the turnover method off.
- **POSITION (14 Dec 2026, Kunal): Rule 42 follows the same rule.** Its still-to-reverse (final for the year less
  reversed in the GSTR-3Bs) and interest u/s 50 reach Payables with the switch off too: the switch decides only
  what 7C reports (Shyam Girdhar FY 2025-26: 28,632.30 + 4,999.19 was on the Rule 42 card, flagged "not carried").
  Workings locked before `PAY_R42_FROM` keep Rule 42 on the switch while locked (flagged "not carried" when off).
- **Alert.** `PayableAlert` on Overview, Review (both tabs) and Payables: "The client still has to pay ₹X after the
  set-offs recorded so far", split output / input with the rows it comes from; red above the tolerance, amber
  within it (still unpaid). The E1 export paper carries the same line.
- **Books-vs-portal lines closed as "Paid through DRC-03"** (§16) are listed on Payables with their tax, beside the
  payable and not added to it (clause 9 and the Annexure-3 rows already carry most of it; adding would count it
  twice). When their tax is more than Payables carries, a warning asks for the rest in Annexure-3 row 4.
- **POSITION (18 Dec 2026, Kunal, SHREEJI DEVELOPERS-NO ITC FY 2025-26): what those lines hold above the payable is
  carried as its own line** ("Books-vs-portal lines closed as Paid through DRC-03", key `drc03Bvp`, also Annexure-3
  after row 4). Shreeji: August books output tax was ₹32,000 more than the GSTR-3B (paid by voluntary DRC-03),
  while April's GSTR-3B paid ₹80,000 of last year's tax; the clause 9 difference netted the two to nil, Balance
  outstanding showed nil and no set-off could be recorded, so Verify stayed held. An excess paid on one return is
  not a payment of another, so per side (input = `dti.` / `itc.` / `ann2.` lines, output the rest) and per head, the
  shortfall `max(0, DRC-03 lines' tax − that side's payable)` is added. Only the shortfall: tax the clause 9
  difference or an Annexure-3 row already carries is never counted twice. The lines' tax is counted once per
  family of the same money (`drc03TaxOnce`). The DRC-03 is then set off against it in the register as usual. The
  row 4 route is no longer needed (the warning stays only for workings locked before `PAY_DRC03_FROM`, which keep
  the earlier register while locked). Check: `node scripts/verify-gstr9-books-portal.mjs`.
- Workings locked before `PAY_R43_FROM` (`payables.ts`) keep Rule 42 and Rule 43 on the switch while locked. Check:
  `node scripts/verify-gstr9-rule42.mjs` case 22.
- **Double-counting sweep (18 Dec 2026, after Hatish and Shreeji).** Same family of bugs, fixed together
  (`sameMoney.ts`, `bvpRule.ts`, `engine.ts`, `remarkEffects.ts`; checks in `verify-gstr9-books-portal.mjs` and
  `verify-remark-effects.mjs`):
  - *RCM is in Annexure-1 paid and 4N vs Table 9.* Both compare books output tax **including RCM** with Table 9
    (3.1(d) included), so an RCM line and `ann1.paid` closed DRC-03 are one difference. The output family now counts
    the larger of (output part + RCM part) and its whole views (`ann1.paid`, `g9.4n9`); before, RCM was a family of
    its own and was added again (2,500 + 2,500 owed shown as twice that).
  - *Only the owed direction* (`drc03Owed`). A line's DRC-03 tax is, per head, books above the return for output
    and RCM, the return above the books for ITC. A head running the other way (a payment under the wrong head, an
    ITC under-claim) owes nothing; it used to be `abs()`, so IGST 32,000 paid instead of CGST + SGST 16,000 each
    asked for IGST 32,000 as well.
  - *Table 12 is never paid again by DRC-03.* The ITC lines carry the whole excess; what Table 12 shows reversed in
    the next FY's GSTR-3B (and not already standing for a line closed "Reversed next FY (Table 12)") is taken off
    the ITC family before the shortfall (gap 40,000, Table 12 25,000: DRC-03 15,000, not 40,000).
  - *Only the same money absorbs a DRC-03 line.* The shortfall is measured against the clause 9 difference, GSTR-9C
    Table 11 and row 4 (output), and row 3, GSTR-9C Table 16 and row 4 (input); never against RCM outside the books
    (row 2), Rule 42 / 43, their interest or s.18(6) capital goods, which are other money.
  - *Table 14 backing.* A DRC-03 set off against output lines closed as DRC-03 pays those lines, so it backs Table 14
    paid only above their tax.
  - *Remark effects once.* Applying a remark to a table adds only what the same difference's other applied lines do
    not already hold (`effectsInTable` / `effectDelta`: `dti.may` and `itc.books` both applied to Table 12 put the
    10,058.47 in once); Undo takes off only what no other applied line still holds, and never wipes another line's
    Table 12 by putting it back on its computed figure. A total line (Table 4 total, Annexure-1 G) reads only what its
    closed rows leave (`bvp.residual`). An AI reading never replaces the rules' "Paid through DRC-03".
  - *Builder ITC reversal per project.* Each working's reversal (7C / 7D) and re-credit stand alone; one project's
    re-credit no longer nets another's reversal.
  - *Annexure-3* shows GSTR-9C Tables 11 / 16 as their own row, so its total equals the rows listed.
  - *POSITION (Kunal, 18 Dec 2026): a capital goods s.18(6) shortfall paid by DRC-03 is out of 7H.* As every DRC-03
    payment (11 Dec 2026), it stays out of GSTR-9: not in 7H (§6 position 35 put it there), but in Payables (input
    side, `cg186drc03`, Annexure-3 row 5) to be set off by the DRC-03. Posted to the books' ITC ledger, the books sit
    below 7J by it, so the ITC reco takes it back (`notInBooks` negative). Workings locked before `CG_DRC03_FROM` keep
    it in 7H while locked.
  Workings locked before `PAY_DRC03_FROM` (now 03:55 UTC on 18 Dec 2026, when #435 went live) keep the earlier reading
  while locked.

## 18. Why the system-computed GSTR-9 differs from GSTR-1 / GSTR-1A / 3B: the portal bridge (12 Dec 2026)

Kunal, 12 Dec 2026: the portal's system-computed GSTR-9 often does not match the
monthly GSTR-1 and GSTR-3B; give hints on each tab so the difference can be traced.
Scenario list and plan: https://claude.ai/artifact/RqVd7T1NotPSfZmSGMqLbs.

**Hints only.** Nothing here changes a figure or closes a difference line: Table 4
and 5 stay the system-computed figures (§5, plus the GSTR-1A effect of position 48),
and books-vs-portal lines close only by tie or disposition (§16).

- Engine `src/lib/gstr9/portalBridge.ts` (pure), checked by
  `node scripts/verify-gstr9-portal-bridge.mjs`. Reads the GSTR9_CALC already parsed
  into `docs.portal`, the as-filed 3B months, and `gst_filed_returns.full_json` of
  this FY's GSTR-1 and GSTR-1A and next FY's GSTR-1 for April to November
  (`loadBridgeReturns`).
- Each GSTR-1 line is put in the Table 4 / 5 row the portal sums it into
  (`bucketOf`): B2CS / B2CL 4A; B2B by `inv_typ` (SEWP 4D, SEWOP 5B, DE 4E, reverse
  charge 5C, else 4B); exports WPAY 4C, WOPAY 5A; advances 11A less 11B 4F; notes with
  tax 4I / 4J, without tax 5H / 5I; Table 8 to 5D / 5E / 5F. 4G is compared with
  Σ 3B 3.1(d). Amendments (4K / 4L, 5J / 5K) and e-commerce 9(5) (4G1 / 5C1) are not
  compared: GSTR-1 amendments carry only revised figures, and Table 15 is split by
  who reports it.
- 3B has no row-wise split of 3.1(a), so only 4G has a 3B figure row by row (the others read "in 3B 3.1(x) ↑"). At the top of the
  table, the year's 3B 3.1 lines are compared at the total level (`totals`, 14 Dec 2026):
  3.1(a)+(b) value against 4A + 4B + 4C + 4D + 4E + 4F − 4I + 4J + 4K − 4L + 5A + 5B,
  and its tax against the same Table 4 rows (4G is 3.1(d), 4G1 / 5C1 are 3.1.1);
  3.1(c) against 5D + 5E; 3.1(e) against 5F. A month whose as-filed 3B was imported
  before 23 Nov 2026 holds no 3.1 values (`threeBValuesMissing`): the value is then
  not compared until it is pulled again.
- Month by month, GSTR-1 (+ GSTR-1A) tax on Table 4 rows against 3B 3.1(a)+(b) tax:
  a gap makes 4N tax and Table 9 differ. A gap equal to the month's export / SEZ IGST
  is read as an LUT supply reported with payment in GSTR-1 (the Crownglobe case).
- Findings, each for one tab: calc pulled before a GSTR-1 / GSTR-1A was filed
  (Portal data); GSTR-1A months and whether their figures are held (Outward reco);
  4A / 4B and 4C / 5A moving by the same amount opposite ways; exports with IGST not
  paid in 3B; amendments of an earlier FY's documents in this year's 4K / 4L; this
  FY's documents amended or noted in next FY's GSTR-1 (to Tables 10 / 11, GSTR-9);
  4G from 3B (RCM); 6A counting a reversed and reclaimed credit twice, and why 8A
  differs from 2B (ITC reco); Table 9 from 3B 6.1 (GSTR-9); GSTR-1 vs 3B tax in the
  year (Payables). `BridgeHints` shows them under each step's open differences;
  Portal data › GSTR-9 vs GSTR-1 / 3B shows the row and month tables.
- Pulls from that tab ask first (held and missing months, Fetch missing / Re-pull
  all): GSTR-1 through `gstr1_full_pull` (extension 0.19.1+), GSTR-1A figures through
  `gstr1a_pull` (extension 0.21.4; portal addresses not confirmed live; months from
  July 2024; never writes `arn` / `filed_date`).


**6A against Duties & Taxes-Input "As per 3B" (17 Dec 2026).** The portal's 6A sums the year's GSTR-3B 4A as claimed (all five rows, before any reversal); "As per 3B" on Duties & Taxes-Input is 4A(1) + 4A(4) + 4A(5) less 4B(1) and 4B(2). So 6A = As per 3B + 4B(1) + 4B(2) + 4A(2) / 4A(3). Neither figure is wrong: the reversals go to Table 7, and a credit reversed in 4B(2) and reclaimed in 4D(1) in the same year is in 6A twice. The Input tab shows that bridge, month by month, whenever the two differ (`src/components/gstr9/duties/SixABridgeNote.tsx`). Seen on Vijayan Pandya FY 2025-26: April 4A(5) 3,937.50 reversed in April 4B(2), reclaimed in January 4D(1).

## 19. The filed return and its filed status are pulled only after Review & lock (16 Dec 2026)

The firm's rule: until a client's working for the FY is Reviewed & locked, the filed GSTR-9 / 9C is not pulled and no filed status is recorded.

**Changed 30 Dec 2026 (§61):** the filed *status* is read and saved for an open working too, because refusing it hid the very returns that were filed without the lock. The filed PDF and figures still wait for the lock.

- **Database** (migration `20261218130000_annual_filed_pull_after_lock.sql`): trigger `gst_filed_returns_annual_lock_guard` refuses the rows `GSTR9_STATUS`, `GSTR9C_STATUS`, `GSTR9_PDF`, `GSTR9C_PDF` and `GSTR9_FILED` for a client and FY (period `03/YYYY`) whose `annual_return_periods.status` is not `locked`, whoever writes them (app, extension, Helper, agent); `annual_filed_pull_refusal()` gives the reason. The extension already reports a refused save as "not saved" with that reason, so no extension change was needed. Internal calls (service role, pg_cron, SQL editor) are not refused.
- `GSTR9_CALC` (the portal's system-computed GSTR-9, needed to prepare) is never blocked. A `gstr9_pull` on an unlocked working saves it and is refused only the filed part.
- `GSTR9_FILED` is allowed for a year with no working data at all (no `annual_return_docs` row, period not past `not_started`), so Builder ITC reversal and notice evidence can still read the filed GSTR-9 of years never prepared here. Status and PDF rows always need the lock.
- **App**: the home's per-row Pull and the working's Portal chip are disabled with the reason (`ANNUAL_PULL_NOT_LOCKED`); the bulk Pull dialog lists unlocked clients as not pullable; GSTR-9C's "Pull filed GSTR-9" waits for the lock.
- Order of work: prepare → verify → Review & lock (9C 5Q / 7F / 9Q / 12E / 14S provisional; the lock never waits for the pull, PR #374) → file GSTR-9 → pull the filed GSTR-9 → 9C portal JSON (a working locked after 10 Dec 2026 reads the pulled figures). No circular dependency.
- Rows pulled before this rule stay and are still shown.

## 20. Table 8A not computed by the portal (17 Dec 2026)

For some GSTINs the portal's system-computed GSTR-9 (`GSTR9_CALC`) comes without a `table8` key at all
(FY 2025-26: Shree Maruti Infra, Leeba Infrastructure and three clients with no ITC). The GSTR-9 form then
shows 8A as nil, although the "Table 8A document details" Excel on the same page lists the GSTR-2B ITC.
8A is auto-populated and cannot be edited on the portal, so a typed 8A would never reach the filed return.

* The working keeps the portal's nil 8A. A pull or upload applied without Table 8 records
  `gstr9Meta.t8aNotComputed` (`src/lib/gstr9/t8aNotComputed.ts`); the 8A row on the GSTR-9 step and on
  Portal › GSTR-9 says "Not computed by the portal".
* 8D = −(8B + 8C) still needs a reason. Its reason pop-over offers a ready reason (portal did not compute 8A,
  ITC supported by the 8A document details, negative 8D lapses nothing and goes to neither 8E nor 8F,
  grievance number). Nothing is typed over, so no duty is involved.
* If the portal later computes 8A, a fresh Pull brings Table 8 and clears the flag; re-check the reason then.

## 21. ITC on kasar / vatav, discounts received and write-offs (18 Dec 2026)

Kunal asked that the preparer be asked, every time, about ITC on kasar / vatav, discounts received and
creditors or other balances written off, and that the effect be given where ITC was taken. Built in
`src/lib/gstr9/writeOffItc.ts` (pure), ITC reco › **Write-offs & discounts** (`WriteOffCard`), working
paper **C2C** (C2B is Rule 86B), rows in `docs.gstr9.writeOffs`. Check: `node --experimental-strip-types scripts/verify-gstr9-writeoffs.mjs`.

* **Question `itc_writeoff`** (selfCheck.ts, ITC reco step): asked of every working, Yes or No only, and a
  remark is needed whatever the answer (what the client does). In `c_core`, `c_no_na` and `c_note` of
  `annual_return_selfcheck_problem` (`20261219180000`).
* **Found in the books** by name (`looksLikeWriteOff`): Sales Part B ledgers, Purchases ledgers and the
  Duties & Taxes adjustments' reasons (kasar, vatav, rate difference, discount received, sundry balances
  / creditors written off or back, stock written off …; bad debts, round off and discount allowed are
  left out). Each is decided (Work out the ITC / No ITC); the preparer adds ledgers the names miss.
* **Per row**: what it is, how the ITC was dealt with, the ITC (rate on an amount that includes GST, or
  typed by head), dates and interest u/s 50 at 18% (from availment; dates assumed mid-year and by the
  treatment's usual date until typed), and the remark.
* **Law** (checked 18 Dec 2026): kasar / vatav and creditors written back are value and tax not paid,
  so Rule 37 / s.16(2) second proviso reverse the ITC for good with interest; a post-supply discount
  counts only by GST credit note with the ITC reversed (s.15(3)(b) as amended by the Finance Act 2025,
  s.34(2) proviso; Circular 253/10/2025 withdrew the certificate of Circular 212/6/2024), netting in 6B;
  a financial credit note needs no reversal (Circular 92/11/2019) unless the bill was paid short; goods
  written off are s.17(5)(h), 7E.
* **Effect** (firm rules): reversed in this FY's GSTR-3B → 7A (Rule 37), 7E (s.17(5)(h)), 7H (other),
  6B net (GST credit note), and 7A / Table 12 must hold what the working says (else open); reversed in the
  next FY's GSTR-3B → Table 12 and Payables; DRC-03 → out of GSTR-9, Payables once; already in the books'
  ITC ledger → the 7J − books gap carries the tax (Rule 37 interest still to Payables). Payables input
  lines `woff` and `woffInterest`, Annexure-3 row "ITC on kasar / vatav …". Rule 37 kinds can never be
  "no reversal".
* **Mark prepared** needs nothing open on the tab: `submitted.writeoffOpen` (undecided ledgers,
  incomplete rows, 7A / 12 short), refused by the database too.
* **AI**: gst-assistant mode `writeoff_effect` (`writeOffEffect.ts`) suggests kind, treatment, rate and
  the GSTR-9 place with its reasoning and a question to confirm; Apply writes it, nothing before.
* Workings locked before `WOFF_FROM` (18 Dec 2026) keep the earlier register: nothing reaches Payables.

## 22. Nothing changes after verification until the verifier withdraws it (18 Dec 2026)

Kunal: after a working is verified, no one changes anything unless the person who verified it withdraws the verification. Before this only a locked year refused edits, so a verified working kept taking saves (ten figure changes on the Purchases ledger grid and the GSTR-9C Table 15 reasons after one verification).

- **The database holds it** (`20261219200000_annual_return_verified_freeze.sql`): the trigger `annual_return_docs_verified_freeze` refuses every insert, update and delete of `annual_return_docs` (every sheet: ledgers, tables, reasons, heads, dispositions, settings, restores), `annual_return_carry_forward` and `annual_return_bs_pl_uploads` while the year is verified or locked, for everyone, the verifier and the Firm Admin included (`ANNUAL_RETURN_FROZEN`). The one write let through is Review & lock's own stamp of the Table 17 / ties check (`selfcheck.hsnCheck` / `tieCheck`, nothing else). The capital goods register refuses a change touching a verified or locked year (`capital_goods_year_locked`). Internal calls (SQL editor, service role) pass.
- **Who reopens it**: the person who verified (Withdraw verification, or Send back, which also takes the verification off). Anyone else needs the duty *Withdraw another's verification* (`withdraw_annual_verification`, ticked on day one for the Firm Admin only; untick it to make it the verifier's alone) and a reason of 10+ characters, logged as "Withdrew <name>'s verification". The reviewer no longer sends a verified working back on the review duty alone.
- **Left open on purpose**: Payables set-offs (they record a payment made after the working, as after the lock) and the applicability override. Unlock already returns to Verified, so an unlocked year stays frozen.
- **App**: `frozen` in the workspace makes every step read-only with a line naming the verifier; the sign-off rules mirror the database (`signoffFlow.ts`, `mayWithdrawOthers`).

## 23. Table 15 from the portal refunds and demand orders (18 Dec 2026)

Kunal: "in this pull from portal button, also pull refund data directly from portal into our GSTR-09 so team should not handle the entire things". Table 15 is now filled from what the Notices & Litigation sync already keeps for the client; no new portal call and no extension change.

- **Where**: the Portal step's **Pull from portal** reads Table 15 as well (it is local data, so it runs even when the portal pull cannot start); the GSTR-9 step's Table 15 card has **Fill from portal**. A blank Table 15 is filled straight away when nothing needs checking and the refunds were synced in the last 7 days; otherwise the comparison opens (portal figures by column, what the working holds, each application and order counted or left out with the reason) and nothing is written until **Apply**. Every cell stays editable; the card says when it was filled, on which basis, and how many cells were typed over since (`t15Portal` on the GSTR-9 doc). The dialog's **Sync this client from the portal** runs the Helper's `notices_bundle` for that one client.
- **Sources** (`src/lib/gstr9/t15Portal.ts`, loader `t15PortalLoad.ts`): `gst_refund_applications` with their case folder (`gst_case_folder_items.raw_json`: RFD-01 `refClaim`, RFD-04 `proordervo.proamtdtl`, RFD-06 `sancordervo.sancamtdtl`, PMT-03 `pmtordervo.rejamtdtl`); DRC-07 orders from `notice_facts` with their head-wise `gst_notices.demand`; payments from `notice_payments` (DRC-03 heads from `gst_drc03_filings`) and the APL-01 `orddtl.paidamt` of an appeal naming the order.
- **Positions (engineering judgement, not a firm sign-off)**:
  1. **Which year**: by default refunds **filed** in the FY (ARN date) and DRC-07 orders **issued** in the FY, whatever period they are for (the form's instruction: "refund claims filed in the financial year"). The other reading, refunds for a tax period of the FY and demands for the FY's disputes, is one click in the dialog and is remembered on the working.
  2. **15A** = each application's RFD-01 head-wise claim. A withdrawn application is no claim; one met by a deficiency memo (RFD-03) with no order is treated as not filed (rule 90(3)); a NIL refund application claims nothing.
  3. **15B** = RFD-06 gross plus the provisional refund it states (the RFD-06's gross is only what it adds to the RFD-04: a live order reads claimed 81,449, provisional 73,304.10, gross 8,144.90); with no RFD-06 yet, the RFD-04 provisional amount.
  4. **15C** = RFD-06 inadmissible amount (else a PMT-03 re-credit of a rejected amount). **15D** = claimed less sanctioned and rejected, only while no RFD-06 has issued, so it excludes the provisional refund received.
  5. **15E** = DRC-07 head-wise tax, interest, penalty, late fee and others. **15F** = the appeal pre-deposit (APL-01 paid amount) plus DRC-03s and pre-deposits recorded on the notices of the order's case (a recorded pre-deposit is not counted again when the APL-01 is on record; one recorded as a single amount is spread over the order's tax heads), never above E per column. **15G** = E − F.
  6. Flagged for a person, never guessed: an application with no head-wise RFD-01, a sanction status with no RFD-06 on record, an RFD-06 that does not account for the whole claim, an order whose heads were not read, an APL-04 or rectification order on the case.
- **Statuses as the Notices tab reads them (19 Dec 2026)**. Kunal: "check how refund mechanism is working [in Notices & Litigation] to identify which refunds are rejected and which are sanctioned, pending or any other status". Each refund's outcome and amounts now come from the Notices tab's own reading (`loadRefundLedger` → `outcomeOf` / `moneyOf` in `src/components/notices/reports/`, attached as `ledger` in `t15PortalLoad.ts`), so a refund is Sanctioned / Part rejected / Rejected / With the officer / Allowed on appeal / Withdrawn / Re-filed / Nil exactly as on that tab, with the same sanctioned, rejected and awaiting amounts; Table 15 only splits them by head (the RFD-06's own heads when its totals equal the tab's, else in the RFD-01 claim's proportion; an export with payment of IGST with no RFD-01 is IGST). The dialog shows the tab's word beside every refund. Where Table 15 differs from the tab, deliberately: a deficiency memo not yet re-filed is no claim (the tab counts it awaiting); a refund rejected and allowed on appeal is in 15B (sanctioned); a refund filed on an appeal order is counted on the original refund, not twice; a decided refund whose order is not read is in 15A and flagged, in no other row. Without the tab's reading (old data) the portal documents decide as above, and a rejected status with no order figures is wholly rejected.
- **Exports**: Table 15 in the GSTR-9 PDF / Excel carries a note naming the source when it was filled from the portal.
- Check: `node scripts/verify-gstr9-t15-portal.mjs`.

## 24. Rule 86B: at least 1% of the output tax in cash (18 Dec 2026)

Kunal (18 Dec 2026): Rule 86B is checked with no human effort, and any shortfall goes to Payables by itself.

- **Law** (read live 18 Dec 2026): rule 86B, inserted by N/N 94/2020-CT from 1 January 2021, not amended since. In a
  month whose value of taxable supply other than exempt and zero-rated supply exceeds ₹50 lakh, the credit ledger
  may pay at most 99% of the output tax. Exceptions: (a) income tax above ₹1 lakh in each of the last two FYs,
  (b) / (c) a refund above ₹1 lakh of unutilised ITC (zero-rated without tax, or inverted duty) received in the
  preceding FY, (d) cash above 1% of the output tax cumulatively up to the month, (e) a Government Department, PSU,
  local authority or statutory body; and the Commissioner's removal (second proviso).
- **Data** (`src/lib/gstr9/rule86b.ts`, read by `rule86bLoad.ts`): the as-filed GSTR-3B summaries of the FY pulled
  from the portal (`gst_filed_returns` GSTR3B): 3.1(a) value, 3.1(a) + (b) tax, and the 6.1 totals `tt_val`
  (`tt_csh_pd`, `tt_itc_pd`). On 1,141 live summaries cash + credit = 3.1(a) + (b) + (d) tax + interest + late fee
  for 98%; credit can pay none of RCM, interest or fee, so **cash that paid the output tax = cash less RCM, interest
  and late fee**, and credit the rest of the output tax (this also reads the 2% that do not tie). Read again with
  Payables' live data (`refreshLive`).
- **Exceptions, decided without a person:** (e) from the PAN inside the GSTIN (4th character G = Government, L =
  local authority; P, H, F, E can be none of them); for C, J, A, B, T the GST Assistant reads the legal name (Edge
  Function `gst-assistant` mode `rule86b_entity`, `rule86bEntity.ts`; a low-confidence yes counts as no), asked once
  when a month would otherwise be short and kept on the working (`gstr9.r86b.entity`, read again when the name
  changes). (b) / (c) from the refund applications synced from the portal (`EXPWOP`, `SEZWOP`, `INVITC`, sanctioned,
  above ₹1 lakh, filed in the preceding FY or the 60 days before it, rule 91(2)); **POSITION: a partly sanctioned
  refund whose sanctioned amount is not on the portal record counts on its claim.** (d) month by month.
- **POSITION (Kunal, 18 Dec 2026, decision card): the income-tax exception (a) is not established unless recorded.**
  The app holds no income-tax data, so the shortfall goes to Payables; the preparer records the exception once on
  the working (GSTR-9 › Table 9 › Rule 86B, with ITR / challan references; or the Commissioner's order), and the
  line comes off. Recorded and taken off go to the revision history.
- **Shortfall:** per month, credit used above 99% of the output tax (= 1% less cash), the month's own (later excess
  cash does not pay it), split over the heads in proportion to the month's output tax. Interest u/s 50 at 18% from
  the month's GSTR-3B due date to the GSTR-9 due date (31 December after the FY); the DRC-03 recomputes it to the
  day paid.
- **Payables:** output side, `r86b` and `r86bInterest`, `own` (no excess elsewhere on the side absorbs them, and no
  books-vs-portal DRC-03 line counts them as its money), Annexure-3's next row, E1, and the new paper C2B. Set off
  by DRC-03 in the register as usual.
- **Not judged** (listed, never carried): a month above ₹50 lakh whose 3B is not pulled or has no 6.1 totals; a
  quarterly 3B between ₹50 lakh and ₹1.5 crore (the month-wise value is not known); above ₹1.5 crore it is judged
  on the quarter. Months before January 2021 are out.
- **Shown** on GSTR-9 › Table 9 (Rule86BCard: exceptions with their reasons, the month table, the totals), and as a
  line on Overview and Review.
- **Client's decision not to pay (Kunal, 25 Dec 2026):** a client may decide, and confirm by mail, not to pay the
  shortfall. The card records it (mail date, sender, subject and what the client said) as `gstr9.r86bClient`, under
  the duty Rule 86B: client's decision (`exempt_annual_rule86b`, Firm Admin on day one; held in the database by
  `annual_return_docs_role_lock`, `20261225100000`). It is **not** an exception of Rule 86B: the months, the
  shortfall and the interest stay worked on the card and on C2B, marked as the client's decision; only Payables
  stops carrying them (`Rule86BResult.carried`), and they are listed under Payables' "not carried" lines (E1, the
  alert, the phone). If the mail shows income tax above ₹1 lakh in each of the last two years, exception (a) is the
  right record instead.
- Workings locked before `R86B_FROM` (`payables.ts`) keep no Rule 86B line while locked.
- Check: `node scripts/verify-gstr9-rule86b.mjs`.

## 25. Under review nobody edits; Return for changes (14 Dec 2026, applied 19 Dec 2026)

Kunal: "when any GST manager reviews, no one can make any changes unless it
gives back to the respective person; each stage shall have stricter
validation controls." Migration `20261219220000_annual_return_review_lock.sql` (written 14 Dec as 20261217140000, applied 19 Dec on top of §22),
tests `supabase/tests/full_schema/test_90_annual_review_lock.sql`.

**Who edits the sheets** (`annual_return_edit_refusal` in the database, read by
the save trigger `annual_return_docs_guard` and the capital goods register;
`editAccess` in `signoffFlow.ts`, `reviewBlock` in the workspace):

| Stage | Who may edit |
|---|---|
| Not started / Preparing | the GST team (team prepare, as before) |
| Prepared / Verified | nobody: preparer, verifier and Firm Admin alike |
| Returned for changes | only the person it went to (the allotted preparer or verifier; follows a re-allotment) |
| Locked | nobody; Unlock puts it back to Verified, still frozen, so it must then be returned |

The one write let through under review: the Table 17 / books-vs-portal stamps
(`selfcheck.hsnCheck`, `.tieCheck`) that Verify and Lock write just before they
land, only by someone who may sign that step, the answers and submission
untouched. Payment set-offs stay open, as after the lock.

**Steps**

- *Start review* (`start_review`): the verifier (or a Review & lock holder) at
  Prepared, a Review & lock holder at Verified. Records `review_started_*` /
  `review_step`; from then the signer can no longer withdraw.
- *Return for changes* (`send_back`): reason of 10+ characters, to the
  preparer (or, from Verified, the verifier), recorded as
  `returned_to_user_id` / `returned_to_name` / `returned_by` and in the
  working's history. Duty `return_annual_working`, or the allotted verifier at
  Prepared; at Verified also the person who verified it or a holder of
  `withdraw_annual_verification` (§22).
- *Mark prepared* again after a return: only the person it went to, with a
  note of what changed (10+). *Verify* again after a return to the verifier:
  only them, with a note.
- *Verify* and *Review & lock* also need the preparer's self-validation on
  record with nothing open (`annual_return_submitted_problem`); a working
  prepared before the self-validation existed must be returned.
- *Review & lock* is refused while the working is returned (no override); an
  override reason and an unlock reason need 10+ characters.

Duties, never roles: `review_lock_annual`, `return_annual_working`,
`allot_annual` (withdraw another person's sign-off before review starts),
`override_annual_signoff`, `unlock_sheets`.

## 26. One Pull: GSTR-9 system computed, its HSN summary and the year's GSTR-3B (19 Dec 2026)

Kunal (19 Dec 2026): the GSTR-3B pull is clubbed with the GSTR-9 system-computed summary, and the HSN summary the
portal auto-populates in GSTR-9 is pulled and saved in the working, where it stays editable.

- **One Pull** (Portal data › GSTR-9 system computed, "Pull GSTR-9, HSN & 3B"): `gstr9_pull` with the year's
  GSTR-3B months (the 3B section's active / QRMP months) as a queued `gstr3b_pull` (extension 0.20.0's queue), so
  one login and one CAPTCHA bring both. Each lands as before: the GSTR-9 figures open their preview, and the 3B
  section waits for its months and opens its own preview (`Gstr3bPullLink`). The 3B section keeps "Pull GSTR-3B
  only" to re-pull the months alone. Never from the phone app (the bridge's phone guard).
- **HSN summary** (extension 0.21.11): `gstr9_pull` keeps GSTR-9 Table 17 (outward) and Table 18 (inward) in the
  `GSTR9_CALC` summary (`table17` / `table18`), from the system-computed answer or the page, else `getDetails`
  `sec_name` TABLE17 / TABLE18 (not yet confirmed live); how each went is on `summary._hsnRead`.
- **Saved into the working** (`src/lib/gstr9/portalHsn.ts`, `usePortalHsn`): when the pull lands (or the Portal step
  next opens after one), each table is filled by itself only while it is empty or still holds an earlier pull's rows
  untouched. A table holding rows typed, pasted, imported or edited here is never replaced silently: the GSTR-9 step
  offers "Replace with portal HSN" (`HsnPortalLine`), asked first. Rows from the portal carry their portal copy
  (`HsnRow.portal`); a cell typed over is marked with the portal's figure. `gstr9.hsnPortal` records when each
  table was filled and its rows and taxable value; an Excel import clears it.
- **Editable and audited**: the HSN rows stay editable by whoever may edit the working (they are not locked as
  source figures; Kunal asked for them editable), and every save, the pull's own included, is logged per figure in
  `annual_return_change_log` like any edit. The Table 17 tie (§15) is unchanged.
- Check: `node --experimental-strip-types scripts/verify-gstr9-portal-hsn.mjs`.

## 27. Interest u/s 50: the working line by line, and the date it runs to (19 Dec 2026)

Kunal (Shyam Girdhar FY 2025-26, Rule 42 interest 4,999.19): every interest figure must show how it is
worked, and run up to a date he can enter.

- **One module** (`src/lib/gstr9/interest50.ts`): interest = amount × 18% × days ÷ 365 per head, to the
  paisa; days = the "to" date less the "from" date (the from date is not counted). Rule 42 (short periods
  and the true-up), Rule 43, the carpet-area working, Rule 86B and write-offs each return `interestLines`
  (what it runs on, amount, from with what it is, to, days, rate, interest); the figures are unchanged
  when no date is entered.
- **From**: a period's GSTR-3B due date (20th of the next month, 22nd for a quarterly return); the Rule 42
  true-up from 1 April after the year (rule 42(2)); a write-off from the date the ITC was availed.
- **To**: the date entered for the client and FY ("Interest u/s 50 up to", `annual_return_interest_dates`),
  else each working's default: the due date of the GSTR-3B the true-up goes into (Rules 42 / 43, carpet),
  31 December after the year (Rule 86B), the assumed settlement date (write-offs). For write-offs the date
  entered replaces only the assumed payment date of a row paid by DRC-03 with no date typed; a typed date,
  or a reversal in a GSTR-3B, stays (interest stops when the credit was reversed).
- **Not a figure of the return.** The date lives outside `annual_return_docs`, so a verified, under-review
  or locked working keeps it open: interest runs to the day of payment, and the GSTR-9 figures do not
  move. Only Payables' interest lines follow it. Written only by `annual_return_interest_date_set`
  (duty `set_annual_interest_date`, ticked for every staff level; every change in
  `annual_return_interest_date_log`). Migration `20261220100000`.
- **Where it shows**: ITC reco › 7C/7D Rule 42/43 (date beside "True-up in GSTR-3B of", the working under
  the final-for-the-year table, and under Rule 43 and the carpet card), GSTR-9 › Rule 86B, ITC reco ›
  Write-offs, Payables › Disclosure (the date on top, each interest line opens its working). The C2A,
  C2B and C2C papers carry a "line by line" table under each interest figure, with the date it runs to.

## 28. A solved difference takes its reason with it (22 Dec 2026)

Kunal: "whenever difference is solved and removes through any action of the user then the reasons should be
automatically removed for that difference."

- **When** (`src/lib/gstr9/solvedReasons.ts`, written by `WorkspaceContext` `clearSolved`): the line's own difference is
  nil or within the tolerance on every head, whatever solved it (an edit, an import, a pull, the capital goods
  register). The reason, its disposition or split and, for 5R / 7G / 9R / 12F / 14T, the linked Table 6 / 8 / 10 / 13 /
  15 text go together, so the screens, the Excel / PDF papers and the GSTR-9C JSON no longer carry them. Desktop and
  phone alike (one provider).
- **Never on a figure passing through nil**: it waits until everything is saved, every source is read without an error,
  the figures have stood still for four seconds and the cursor is in no field; and it checks that no other user has saved
  a newer sheet. An export, the JSON, Mark prepared, Verify and Lock do the same check at once when they save.
- **Also on opening** a working still in preparation, since a pull may have solved a difference meanwhile. A signed-off
  working (§22, §25) is never touched when read only, and for a holder of the edit duties only after they change something.
- **What stays**: a remark written while the line was already within tolerance; a reason whose line did not move but the
  tolerance was raised; a timing reason, since the month itself still differs though the year ties; a Table 4 row offset
  by another; a line missing because its source was cleared. A split keeps the parts whose heads still differ, and the
  line reads "Re-check".
- **Money is never moved.** A reason whose effect was applied to Table 10 to 13 stays until a person undoes the effect
  (the pop-over says so); then it goes. Typed Table 10 to 13 figures and DRC-03 / GSTR-3B set-offs stay as recorded, and
  the message names what to check.
- **History**: the revision history shows the earlier wording under "Reason removed automatically: its difference is solved".
- Check: `node scripts/verify-gstr9-solved-reasons.mjs`.

## 29. RCM paid in the next FY's GSTR-3B needs no DRC-03 (24 Dec 2026)

Kunal, on a client whose March 2026 RCM was paid in the May 2026 GSTR-3B and recorded in Payables: "It should not
block me here saying as DRC 03 not set off." The gate counted DRC-03 set-offs only, so a fully set-off Payables still
held Verify.

- **Position.** An RCM line (`rcm.*`), and the lines holding the year's whole output tax with RCM in it (Annexure-1
  payable vs paid, 4N vs Table 9), closed as "Paid through DRC-03 / next FY GSTR-3B (RCM)" are tied by a GSTR-3B set-off
  in Payables: output side, Table **3.1(d)**, a return period **after this FY**, filed copy on record. It must cover the
  lines' tax on every head, each difference counted once (`drc03TaxOnce`), with no balance left in Payables. The tax
  stays out of this GSTR-9, as a DRC-03 does.
- **The remark** names the DRC-03 or the GSTR-3B (`namesGstr3b`). The status reads "Paid through next FY GSTR-3B".
- **What still blocks**: tax not set off or set off in part; a GSTR-3B of this FY (already in Table 9); a set-off in
  another table. Outward tax paid in the next FY's GSTR-3B stays "Declared in Table 10" with Table 14 (17 Dec 2026), and
  ITC reversed there stays Table 12; the line says so.
- **Counted once**: a 3.1(d) set-off that answers these lines does not also back Table 14.
- **The reason per line** (`untiedReason`) is shown under each line that holds Verify, on the line's pop-over and on the
  phone, in place of one sentence about DRC-03. The GSTR-9C JSON gate reads the same `untied`. The database gate reads
  the count the app stamps at Verify and Lock, so no SQL.
- Interest u/s 50 on tax paid late is not worked out here; check that the GSTR-3B carried it.
- Check: `node scripts/verify-gstr9-books-portal.mjs`.

## 30. GSTR-9C Tables 11 and 16 are filled by the working (24 Dec 2026)

Kunal, on GSTR-9C Table 11: "tab-11 & 16 should be auto filled based on other data". Engine
`src/lib/gstr9/c9Additional.ts`; the screen, the PDF / Excel paper and the portal JSON read `workings.gstr9c.t11` / `t16`.

- **Source: Payables after the set-offs.** Table 11 is the output side, Table 16 the input side (A Central, B State/UT,
  C Integrated, D Cess, E interest). The form asks for the amount "payable but not paid", so tax already set off by a
  DRC-03 or a GSTR-3B is out; both cards show payable and set off. A set-off pays the tax first, then the interest.
- **An un-reconciled turnover is not a tax.** 5R / 7G is never multiplied by a rate: a refund of an advance, for one,
  carries none. A supply left out goes in Annexure-3 row 4 or its own line, and its tax then comes here. Tax paid in
  excess (9R above nil) shows nil.
- **Left out:** Rule 86B (cash in place of credit on tax already declared) and what the 9C's own typed rows add to
  Payables. 11H to 11K and 16F stay typed: the working computes no interest on those lines and no late fee or penalty.
- **Rate rows.** Books at one rate: all of it on that row, value = tax ÷ rate. Several rates: a short RCM or Table 4
  line whose tax is exactly one of the books' rates goes on that row; the rest goes to 11G1 "Others %" without a value,
  marked "Rate not traced", for a person to type at its rate. Never spread by guess.
- **Typing over** needs the duty Type over source figures (`t11Over`, `t16Over`; `20261224150000`). Delete brings the
  computed figure back. A figure typed before this date stands as typed. In Payables a typed row counts only above the
  side's whole tax. With several rate rows and only some typed over, raising one row by less than the others hold adds
  nothing to Payables: enter such tax in Annexure-3 row 4 instead.
- **Locked workings.** Locked before `C9_AUTO_FROM`: as typed, while locked. Later ones, and prepared or verified ones,
  follow Payables, so a set-off recorded or an interest date moved after the lock moves these two tables.
- **Part V stays typed.** The card and the JSON checks (`ADDLIAB`, a warning) say when it differs from Tables 11 and 16.
- The JSON is held until Payables is set off (§16), so in a JSON these tables are nil or within the tolerance.
- These are engineering positions on the form's wording, not a firm sign-off.
- Check: `node scripts/verify-gstr9c-t11-t16.mjs`.

## 31. "Previous FY supply" as a reason, and an entry the portal did not need (24 Dec 2026)

Kunal, on 4B of a client: an FY 2024-25 invoice (21,466, IGST 3,864) paid in the October 2025 GSTR-3B was typed on
Outward reco › Previous FY supplies, books then exceeded GSTR-9 by it, and no reason fitted.

- **The reason** (`prev_fy`, "Previous FY supply") is offered on the Table 4 rows (4G1 apart) and the Table 5 rows that
  Previous FY supplies can change. It is for books that carry the earlier year's supply in this year too. The entry on
  that same row must hold the difference, the same way round, on value and every head (`beyondPrevFy`), so it closes no
  more than what the return declared before the entry; the rest is split to its own reason. Nothing reaches Payables.
  GSTR-9C Table 5 shows the same difference (books against 5N) and takes its own remark.
- **The portal had left the supply out already** (`prevFyLeftOut`). That was this client's case: the system-computed
  Table 4 equalled the books, and its tax was short of Table 9 by exactly 3,864. The entry then took 21,466 of this
  year's own supplies off. Test: Table 9 payable less the portal's Table 4 tax (with the GSTR-1A effect, before the
  entry) equals the tax typed, on every head it holds, within tolerance. The line then says to clear the entry, whatever
  reason is picked, and so does the Previous FY supplies tab. Once cleared the row ties, and 4N vs Table 9 carries the
  tax paid for the earlier year ("Portal tax higher, nothing due"). An entry with no tax cannot be tested so.
- No role, database or export layout changes; exports print the reason as they do every other. The phone offers it too.
- Check: `node scripts/verify-gstr9-prev-fy-supplies.mjs`.

## 32. GSTR-9C 12B is GSTR-9 Table 6A1, 12C is Table 13 less Table 12 (25 Dec 2026)

Kunal: "Clause-12B & 12C of 9C has to be tallied logically with GSTR-09 reporting", fetched automatically from the
respective working. Code `src/lib/gstr9/c9Itc12.ts`.

- **Source.** 12B = Table 6A1 (preceding FY's ITC claimed this FY). 12C = Table 13 (this FY's ITC availed in the next)
  less Table 12 (this FY's ITC reversed in the next).
  They are the filed GSTR-9's once it is pulled (`table6.itc_otr`, Table 10 section `itc_availd` and `itc_rvsl`, these two together or not at all), as 12E is; else the
  working's. A figure the pull does not hold falls back to the working's. Filed against working is shown for information
  (`gstr9c.g9vsfiled.6A1`, `.13`, `.12`).
- **Why Table 12 is netted** (Kunal, 25 Dec 2026, on REVTI INFRA: "its net effect of claimed & reversal of gstr-09").
  ITC claimed this FY above the books and reversed in the next FY is in 7J but not in 12A, so 12F would show it though
  GSTR-9 Table 12 reports it. 12C may be negative; the 9C utility takes it. Table 12 stays what the next FY's GSTR-3B
  reversed: ITC to be paid by DRC-03 is never in it, so it stays in 12F with its reason. Where the client's books of
  this year still hold the ITC reversed next year, 12F shows the reversal and 12C is typed over.
- **12F carries 12B by the form's design.** 7J leaves 6A1 out from FY 2024-25 and the year's books ITC (12A) does not
  hold it, so A + B − C is above E by 12B. GSTN FAQ 28 on GSTR-9 / 9C for FY 2024-25 (consolidated 17 Dec 2025) says so
  and asks for the reason in Table 13. That is why 12B was kept nil before: it hid the figure to make 12F nil.
- **The reason writes itself.** The working puts the reason for 12B in Table 13 (screen, PDF, Excel, portal JSON); the
  12F line shows the form's figure and reads "Explained by 12B". Only the rest of 12F (`DiffLine.explained.residual`)
  is judged against the tolerance, needs a person's reason, or counts as solved (§28).
- **Not forced.** 12A may already hold earlier-year ITC where the client booked it this year (GSTN FAQ 31 leaves 12A to
  12C to the client's accounting). Then the rest of 12F shows it, and 12B is typed over.
- **Reclaims.** Table 13 also holds ITC reversed this FY and reclaimed in the next (FAQ 9), while 12A is after
  reversals, so 12C takes it off twice. The card points to the amount that may be this; it changes no figure.
- **Typing over** keeps the duty Type over source figures. A typed 12B / 12C that differs from GSTR-9 is its own line
  (`gstr9c.12B`, `gstr9c.12C`) and needs a reason; a typed 12B gets no automatic reason.
- **Locked workings.** Locked before `C9_ITC12_FROM`: as before, while locked. An FY before 2024-25 (no 6A1 on the form)
  keeps the earlier 12B. Prepared and verified workings follow the new rule.
- The phone shows Table 12 and the automatic reason. No database change.
- Check: `node scripts/verify-gstr9c-t12-tie.mjs`.

## 33. ITC on RCM goes with the payment (25 Dec 2026)

**Changed in part on 28 Dec 2026 by §39**: the ITC is the RCM as per portal itself, not the books less what is unpaid, and RCM
paid by DRC-03 carries no ITC in any year.

Kunal: "in RCM, if its paid in next FY then its corresponding ITC should not be disclosed anywhere in 9/9c and instead it
should be available at the event of payment in next FY". Code `src/lib/gstr9/rcmPaid.ts`.

- **Law.** CBIC press release of 3 July 2019, para (g), and GSTN FAQ 26 on GSTR-9 / 9C for FY 2024-25 (consolidated
  17 Dec 2025): RCM of one FY paid in the next, liability and ITC, is reported in the GSTR-9 of the year of payment. So
  it is in 4G and 6C / 6D / 6F of the next FY, not 6A1, and this FY does not disclose it in Table 8C or 13.
- **Out of this FY.** Books RCM (Part B) above 3.1(d) of this FY's GSTR-3Bs (Part A), per head, when it is above the
  tolerance. It leaves 6C / 6D / 6F, 6(O), 7J, 8 (through 6B), the books ITC (P&L, Duties & Taxes, 7J vs books),
  Rule 42 / 43 tags, Annexure-2, GSTR-9C 12A and Table 14 P / R. 12C (Table 13 less Table 12, §32) needs no change:
  12A, 12C and 12E all leave it out.
- **March's RCM** paid in March's GSTR-3B, filed in April, is in Part A: paid for the year.
- **Which expense.** The month's entry that is the whole difference (within a rupee), else the month shared by tax.
  "Tax not paid this FY" on RCM › Expenses & flows corrects it (clear to go back). It matters only for the GSTR-9
  table, the Rule 42 use and expenses with no ITC. RCM paid by DRC-03 within the same FY is typed as nil there.
- **Not guessed.** A month with books RCM whose GSTR-3B is not fetched stops the working out, with a warning. Tax paid
  under another head is paid; the step says so, since the extra may be last year's RCM hiding this year's short.
- **The tax stays payable**: Part B, the RCM lines, Annexure-1, GSTR-9C Table 9 and 11 and Payables are unchanged, and
  the DRC-03 / next-FY GSTR-3B set-off rules (§29) with them. FAQ 26 lets the liability go in the year of payment, so
  4G is as the portal fills it.
- **Into the next FY.** RCM step there shows what the previous FY left and Bring in adds it as a row marked "Previous
  FY" (also typed by hand): in the month of the 3.1(d) set-off recorded in the previous FY's Payables, else the first
  month the return pays more than the books, to be checked. It then counts in Part B, 4G's comparison and 6C / 6D / 6F.
- **Paid by DRC-03** ("Previous FY, paid by DRC-03"): only the ITC counts in the year of payment; the tax is in no
  3.1(d), so it stays out of Part B. Whether ITC is available on a DRC-03 payment is not settled: section 16 and Rule
  36(1)(b) ask for the self-invoice and the payment, no provision bars a voluntary payment, but nothing auto-fills
  4A(3) and the portal's RCM Liability / ITC Statement shows the claim as excess. Set the row to No ITC where not taken.
- **Time limit** s.16(4): a registered supplier's invoice up to the November GSTR-3B; an unregistered supplier's by the
  year of the self-invoice (Circular 211/5/2024). Not checked by the app.
- **Checked workings.** Verified or locked before `RCM_PAID_FROM`: the whole books RCM keeps its ITC, and nothing is
  offered to the next FY, as that GSTR-9 already shows it.
- Exports: B5 RCM has the ITC walk and each expense's part paid. The phone's RCM step shows the figures. No database change.
- Check: `node scripts/verify-gstr9-rcm-paid.mjs`.

## 34. An unexplained ITC difference is a hard stop; Table 13 is Yes or No (Kunal, 25 Dec 2026)

6B input services is the balancing figure, so Table 6 always ties. ITC the return and the books do not agree on shows
only in 7J vs books. It used to close on "Not claimed, lapsed" with any remark, and a GSTR-9C client could be verified
and locked with it open. Rules in `src/lib/gstr9/itcStop.ts`:

- **The stop.** While 7J vs books, Table 13 vs unclaimed ITC, 6J, Table 7 vs 4B(1) or P&L vs Duties & Taxes is open,
  Mark prepared, Verify and Review & lock are refused, for a GSTR-9C client too. This narrows the 11 Dec 2026 rule of
  §16 for ITC only: a 9C client's other lines, and a DRC-03 not yet set off, are still held at the JSON. The database
  holds it as well (`tieCheck.itcOpen`, `20261225160000`). No-ITC builders are not affected.
- **Yes or No.** There is no "suggested" Table 13. ITC reco asks: is all the ITC not claimed this year (books − 7J)
  claimed next year? Yes makes Table 13 that figure (a typed one within tolerance stays). No keeps Table 13 and needs a
  remark saying why (at least 20 characters). Both write 7J vs books, so one matter has one remark. Table 13 above the
  unclaimed ITC is its own line (`itc.t13`), closed by the same No.
- **"Not claimed, lapsed"** is refused for ITC Table 13 says is claimed next FY, for a reversal taken off twice, and
  without a real remark. **DRC-03** is refused on a head where the return claims less than the books.
- **A reversal taken off twice.** Some GSTR-3Bs leave suspended ITC out of Table 4A instead of showing it in 4B(2).
  6A is then already net and 7H1 takes it off again. It is recognised per period and head: the books' reversal is above
  4B(2) while the GSTR-3B's net ITC equals the books' net (a month that differs for another reason names none). "Take it out of 7H1" (`t7.revInside4A`) corrects it;
  never automatic, and Table 13 is answered only after it. Duties & Taxes keeps its own figures, and 6H is not changed.
- **Previous-FY ITC in the books (Pride Drugs, 25 Dec 2026).** 7J leaves out 6A1, but the books' months often hold that
  ITC too, usually among the reclaims, so the whole of 6A1 showed as ITC "not claimed" and had no reason to go to; put
  in Table 13 it would be claimed twice. The month lines decide it: a GSTR-3B that claimed 6A1 above its books is closed
  as "Previous FY ITC claimed this year (6A1)", and whatever 6A1 no month needed is in the books. That part
  (`prevFyInBooks`) is taken off the book figure on its own line, on screen and in the paper, so what remains is this
  year's difference only. A reason saved against the earlier figure stands if it fits the new one. 6H still holds
  every reclaim as Duties & Taxes has it; 6B is the balancing figure.
- **Over-claimed heads in the same answer.** Where another head claims more than the books, the answer puts it on
  Table 12 or DRC-03 and the one remark names the DRC-03.
- **On screen and in the paper** the difference inside 6B is shown with what it is made of, never as "hidden".
- **Checked workings.** Locked before `ITC_STOP_FROM`: unchanged while locked. Prepared or verified, not locked: the new
  rule applies at the next step; Return for changes (or the withdrawal of the sign-off) opens it for correction.
- Check: `node scripts/verify-gstr9-itc-stop.mjs`; `supabase/tests/full_schema/test_92_annual_itc_hard_stop.sql`.

## 35. A genuine reason saves; an unexplained difference still does not (Kunal, 25 Dec 2026)

4N vs Table 9 of a client read IGST -3,864 (FY 2024-25 tax paid in the October 2025 GSTR-3B) and CGST / SGST +37,036
(the tax on its Table 10 supplies, which Table 14 pays). No reason could be saved. What was wrong, and the rule now:

- **Table 10 / 11 tax and Table 9** (`t10TaxInTable9`). Tax on Table 10 is normally paid in the next FY (Table 14) and a
  Table 11 reduction falls in the next FY's return, so Table 9 never held it: 4N vs Table 9 no longer asks about it. It
  is counted only where 4N ties with Table 9 because of it (a supply left out of the GSTR-1 whose tax this FY's GSTR-3B
  did pay), or while neither reading ties and Table 14 does not pay it.
- **"Previous FY tax paid this year"** (`prev_fy` on `g9.4n9`, `ann1.paid`, `rcm.annual`). Only where the return shows
  more tax than the books on every head it covers, and the remark names the GSTR-3B. Nothing reaches Payables.
- **Two matters on one head.** A split part may run the other way: its amount carries a minus (last year's IGST 3,864
  paid, less RCM IGST 938 still due = 2,926). Parts must still add up to the difference, each is checked in its own
  direction, and Payables takes the DRC-03 part as tax owed. Picking the next reason fills in the balance, minus included.
- **"Reported in another row"** compares the rows of Tables 4 and 5 left after the rows, or parts of rows, closed by a
  reason of their own (Table 10, value only in 5F, ...), 5I to 5K included. Before, such a row kept a genuine move open.
- **Tighter.** Table 10 / 11 no longer close a head that differs the opposite way; a Table 5 row no longer closes as
  another row merely because Table 4 ties (workings locked before 25 Dec 2026 keep this one); "Value only" and "Reported in another row" are not offered
  on `g9.4n9` and `ann1.paid`, which compare tax only.
- No role, database or export layout change. The phone offers the same reasons; a split is still made on the desktop.
- Check: `node scripts/verify-gstr9-reason-saves.mjs`.

## 36. The year's total asks for the reason, a month's reason is optional (Kunal, 25 Dec 2026)

Duties & Taxes (output and input) and RCM compared books with the GSTR-3B month by month and every month wanted a reason,
though the differences mostly even out over the year. Now (`src/lib/gstr9/yearTotal.ts`):

- **Compulsory: the year's total**, lines `dto.year`, `dti.year` and `rcm.year` (the Total rows). Per tax head: IGST, CGST,
  SGST and cess never net against each other. The input total leaves the Last Year Effect out, as the months do.
- **Optional: each month** (`DiffLine.optional`). The difference stays on screen; the line is never open or untied. A reason
  given is kept and exported, and is marked "not counted" where it does not hold or its figures have moved.
- **A month's reason still counts.** What valid month reasons explain comes off what the total asks (`yearResidual`), so
  explaining month by month is as good as explaining the total. A head whose total ties asks nothing.
- **One difference, one question.** The part of `dti.year` that 7J vs books (`itc.books`) already asks is not asked again
  (`lessAskedOnBooks`, `bvp.askedOn`), except where it is previous-FY ITC in 6A1. The Annexure-1 tax line closes by itself
  where it is explained on `dto.year` / `rcm.year`.
- **The hard stop of §34 stands.** `dti.year` is one of the stopping ITC lines, and claims are judged as before: a
  "Previous FY ITC (6A1)" reason needs 6A1 to hold it, and only months up to November can carry it (s.16(4)).
  "Timing" is not offered on a year's total.
- **Interest.** No figure of §27 reads a month's reason. Output tax or RCM paid in a later month of the same FY carries
  interest u/s 50 that the workings do not compute; the month rows still show it, but no line asks about it any more.
- **Annexure-2** shows the previous-FY ITC that the books also hold (row A4), so its difference no longer stays open for the
  amount §34 takes off 7J vs books.
- **Locked workings** (locked before `YEAR_TOTAL_FROM`) keep the month rule while locked. No SQL, no role or duty.
- Exports: the year's reason prints on the TOTAL rows of the Duties & Taxes and RCM papers; the input paper
  has a row of its own only where §47 says so.
- Check: `node scripts/verify-gstr9-year-total.mjs`.

## 37. The figures in a remark are tallied with the difference (Kunal, 25 Dec 2026)

A line could read "Justified" while the amounts in its remark came to something else. Every remark on a difference line of
GSTR-9 and 9C, the GSTR-9C reasons tables (6, 8, 10, 13, 15) and the Table 13 answer are now read against the difference
(`src/lib/gstr9/remarkTally.ts`):

- **What it compares.** The line's difference as it is now, so a figure that moves later changes the result by itself. A
  total whose months or rows explain part of it, and 12F with 12B, is compared with what is left to explain (a remark that
  speaks of the whole difference tallies too). Per head: "(CGST+SGST)" is each head, or the two together if that is what fits.
- **What counts as an amount.** Rs, ₹, "/-", commas, paise, lakh and crore, or a figure beside a tax head. Dates, months,
  FYs, bill, ARN and unit numbers, rates, form, rule and table names and list numbers are left out. Interest paid with a
  DRC-03 is left out too.
- **How they add up.** Less, Add and minus are followed as written. Where the words and not signs give the direction ("52,000
  paid ... and 21,000 to pay"), either way round is accepted. A written total is never added to its points, and points that do
  not come to it are pointed out. A taxable value is tallied through the tax on it at a GST rate.
- **Tolerance.** The working's own per head (₹10 unless changed), at most a twentieth of a small difference; half a rupee
  per figure where many are rounded. A reading that has to be searched for must fit within about ₹1. Up to ₹10 on another
  head, beside one that tallies, is rounding.
- **Results.** Tallies; short or over by an amount (naming the figure without which it tallies); some heads given no figure;
  check by hand, when the wording cannot be read safely; no amount in the remark (said, not warned about).
- **One figure too many (31 Dec 2026).** Where the remark ties once a figure is left out, it is said to come to all its figures
  ("over by" the extra one), never to the extra one alone. On 12F, ITC claimed in the next FY is already taken off in 12C, so a
  remark copied from 14T, which does hold it, names it once too often: the note says so. (`DiffLine.takenOff`.)
- **A warning only.** It shows under the remark box while typing, as a mark beside the status, under Review > Differences >
  Remark to check, on the phone, and in the C5 paper (Excel and PDF). It opens or closes no line and holds no sign-off; the
  hard stop of §34 is separate and unchanged.
- **GSTR-9C.** The check only reads. The text of the reasons tables, the D2 paper and the portal JSON are as before.
- Rules only, no AI; no SQL, no role or duty.
- Check: `node scripts/verify-gstr9-remark-tally.mjs`.

## 38. GSTR-9C not enabled: its step is closed and nothing of it shows (Kunal, 26 Dec 2026)

A client that files GSTR-9 only (turnover up to the limit without the client's wish, or the Firm Admin's "Not required") still
had step 10 open, with red counts and 9C lines under Review. `gstr9cOff()` (`src/lib/gstr9/applicability.ts`) now decides it
once, as `ctx.no9c`:

- **Off** when it is known that no 9C is filed. **Not off** while it is not known (turnover not typed and no override): GSTR-9C
  stays open, as an unknown client may still file it. An override alone settles it, turnover typed or not.
- **The step.** Greyed as "9C not enabled" in the step bar, the Overview and the phone; step numbers do not move. An old link,
  Back and Next pass over it (`stepOff`, `overview/steps.ts`); a link to it opens GSTR-9 with a line saying why.
- **The lines.** The engine makes no `gstr9c.*` line, so every count, list, alert, self-check, the C5 paper and the
  stamp the database reads at Prepare, Verify and Lock (`selfcheck.tieCheck`) leave them out together. No SQL.
- **Also gone.** ITC reco's 9C Table 14 tab, a builder's Sales > Advances tab (it fills 9C Table 5 only), the review
  checklist's 9C item, 9C remarks in the variance report, the 9C JSON, and papers C3, D2 and D2A.
- **What stays.** GSTR-9, Payables, books-vs-portal and ITC are the same to the paisa. The "9C expense head" column of Purchases
  stays, as GSTR-9 Table 6 reads inputs, imports and capital goods from it.
- **Nothing is deleted.** Reasons, tables and roll-forwards typed for 9C stay saved and come back when 9C is enabled. An
  amount a 9C line's remark had written into Tables 10 to 13 stays there, and is changed in that table.
- Check: `node scripts/verify-gstr9c-not-enabled.mjs`.

## 39. RCM ITC is the RCM as per portal (Kunal, 28 Dec 2026)

Kunal: "Only ITC of RCM actually paid through GSTR 3B during the FY should be counted here", and the ITC reco row "should be
RCM — as per portal, paid in the year (RCM Part A)". Where the books are above the portal, RCM paid now by DRC-03 cannot be
claimed as ITC in the next FY; where the portal is above the books, the ITC is not reversed, since the RCM was paid. So a
books-vs-portal difference in RCM is never an ITC difference. Code `rcmAsPaid` in `src/lib/gstr9/rcmPaid.ts`.

- **The figure.** Part A (3.1(d) of the year's GSTR-3Bs, or GSTR-9 4G when only that is there), per head, to the rupee, less
  the RCM paid on expenses with no ITC. No tolerance and no netting between heads. It is the one figure in 6C / 6D / 6F, 6B
  (the balancing figure), P&L row 77, Duties & Taxes row 23, 7J vs books, Annexure-2 A1, Rule 42 / 43 tags, 9C 12A and row P.
- **Which table.** 3.1(d) is one total, so the books' expenses say how it splits over 6C / 6D / 6F, inputs / capital goods /
  services, credit use and No ITC. Each expense starts at its books figure less what is not paid (§33); the rest of the
  difference goes to the expenses of the months that differ. More paid than booked goes to the expenses with ITC first.
  No expense entered: 6C input services, the sheet's default.
- **Not fetched is not nil.** A month whose GSTR-3B is not fetched keeps its books figure, with a warning; with none fetched
  the whole figure is the books' and the row says so.
- **DRC-03.** An RCM row "Previous FY, paid by DRC-03" has no ITC, and Bring in is not offered for it. RCM paid in a GSTR-3B of
  the next FY is that year's ITC, as before (§33, FAQ 26).
- **What stays.** RCM > Books vs portal is still compared and explained, as tax payable: Part B, Annexure-1, 9C Table 9 / 11
  and Payables are unchanged.
- **Table 12A / row P of GSTR-9C** read "as per books" on the form; they carry the paid figure, so they tie to GSTR-9 7J.
- **Checked workings.** Verified or locked before `RCM_PORTAL_FROM` keep the figures they were checked with.
- No SQL, no role or duty. Check: `node scripts/verify-gstr9-rcm-paid.mjs`.

## 40. Splitting the year's ITC difference: the box helps place it (Kunal, 29 Dec 2026)

ACS Engitech FY 2025-26: "Months: books vs 3B" read CGST / SGST -93,279.30, made of 1,61,520 of last year's ITC claimed this
year, less 42,228.70 claimed next year and 26,012 lapsed; IGST -49,060.11 was 49,885.11 to pay back less 825 claimed next year.
It could be saved, but only by typing every part, and a grey Save did not say why. No rule on what closes a line changed.

- **What a reason starts with** (`splitPartFill`, only on `dti.year` and `itc.books`). Picking 6A1, Table 12 or Table 13 on a
  split fills what that table holds, with a minus where it runs against the difference; the other reasons take what is left on
  the heads they can explain. It is a start: every amount is typed over freely and the parts must still add up to the paisa.
- **Why Save is off** is written beside the button ("Still to place: IGST 0.11."), on the phone too.
- **Heads asked elsewhere.** Replaced the same day by §41: the box shows every head, and the phone splits too.
- **"No" on Table 13** with ITC of an over-claimed head in Table 13: that part is kept with a minus and the DRC-03 part is the
  excess plus it (825 claimed next year means 49,885.11 is paid back, not 49,060.11). Saved answers are not changed.
- No SQL, no role or duty. Check: `node scripts/verify-gstr9-itc-stop.mjs`.

## 41. One answer for the year's ITC: every head in the Duties & Taxes box (Kunal, 29 Dec 2026)

"I still didn't get IGST column to write the reason." IGST was left out of the year's box because 7J vs books asked for it.

- **The box shows every head that differs** (`bvp.box` on `dti.year`) until 7J vs books has its own reason. The parts must add
  up on every head shown. What the line itself asks (open or not) has not changed, so one difference is still counted once.
- **A reason on the year's total serves 7J vs books** (`yearAnswerOnBooks`), head by head. The 6A1 part stays behind, as 7J
  leaves last year's ITC out; the other parts must then add up to 7J − books within the tolerance, and pass that line's own
  rules (Table 12 / 13 hold them, a lapse has a full remark). Otherwise ITC reco still asks, and says why (`notServed`).
- **Table 13 is not asked again** where the reason puts the whole of that head's Table 13 on "claimed next FY" and says why.
- **The reverse** is §36's rule: a reason on 7J vs books serves the total. A line's own reason that holds always comes first.
- Payables takes the DRC-03 part once. ITC reco, exports and the phone show the reason with where it was given. The hard stop
  (§34), the tolerance and saved reasons are unchanged. The phone splits a difference across reasons on every such line.
- No SQL, no role or duty. Check: `node scripts/verify-gstr9-year-total.mjs`.

## 42. The year box says why a head is not asked (Kunal, 29 Dec 2026)

"Why IGST Bifurcation is not coming in Sorath now ?" IGST differed by 0.96, within ₹10, but the box said the months' own
reasons explained it, and no month had one.

- **One line per head left out** (`headsNotAsked` in `yearTotal.ts`, desktop and phone): it ties; it is within the tolerance
  (with the amount); its reason is on 7J vs books; or the months' own reasons explain it, in whole or how much of it.
- **6A1 on the year's total** (`prev6a1YearShort`): when the November limit (s.16(4)) is what holds it back, the message says
  so and gives the most that fits. "After the months already on 6A1" shows only when a month uses 6A1.
- **A lapse on a line where the return claims more than the books** now also says what to pick instead.
- Wording only: what is asked, what is accepted, the tolerance and saved reasons are unchanged. No SQL, no role or duty.
  Check: `node scripts/verify-gstr9-year-total.mjs`.

## 43. Last year's filed Table 13 supports 6A1 on the year's total (Sorath Builders, 29 Dec 2026)

The limit on 6A1 for "Input tax for the year" took each month's **net** excess over the books up to November. Sorath's April
GSTR-3B claimed last year's ITC and left out invoices of its own month, so 10,415.91 showed where 19,634.93 had been claimed,
and a genuine reason was refused.

- **The limit now** (per head): 6A1 not used by a month's own reason, up to the higher of the net excess up to November, and
  the previous FY's **filed Table 13** (Annexure-4, clause 13) less what the months use.
- **It cannot let more through**: the Table 13 route never goes above the ITC (4A) those GSTR-3Bs claimed in all, 6A1 must hold
  the part, the parts must still add up, and this year's ITC left out needs its own part and reason (Table 13, or lapsed).
- **The message** says which limit applies and to enter last year's Table 13 in Annexure-4 when it is not there.
- The engine decides, so desktop and phone behave the same. Annexure-4 itself is typed on a computer.
- No SQL, no role or duty. Check: `node scripts/verify-gstr9-year-total.mjs`.

## 44. Rounding in a split needs no reason (Softqube Technologies, 30 Dec 2026)

7J less books was IGST 3,532.21 with CGST / SGST -0.69. The split box asked for every paisa, so the 0.69 was put on "Not
claimed, lapsed"; the rule then said that part "holds no amount" and the line stayed on "Disposition incomplete".

- **A head within the tolerance (₹10) needs no part.** The box leaves it out and says so ("rounding, within ₹10"); Save waits
  only for the heads above the tolerance, still to the paisa.
- **A part that holds only paise is accepted** and asked nothing more, so splits saved this way close by themselves. A part
  with no amount at all is refused in the box and by the rule.
- Unchanged: an amount above the tolerance needs its part, and that part its own rule (Table 12, Table 13, DRC-03, lapse).
- Desktop and phone (`SplitEditor`, `pickProblem` in `ui.tsx`; `splitProblem` in `bvpRule.ts`). No SQL, no role or duty.
  Check: `node scripts/verify-gstr9-year-total.mjs`.

## 45. No minus in an ITC reason, and no reason that runs against its difference (30 Dec 2026)

Kunal, on ACS Engitech: "how remarks shall include not claimed or lapsed in negative?" and why last year's ITC is a reason
for "Months: books vs 3B". The scan of every FY 2025-26 working found more of the same kind.

**The box (ITC lines: `itc.books`, `dti.*`)**
- Each reason sits under what it does: "Makes the 3B higher than books" (6A1, DRC-03, Table 12) or "... lower than books"
  (Table 13, Rule 42/43 in the GSTR-3B, lapsed). Amounts are typed plain; a minus typed by habit is dropped. Below them: what
  the reasons come to, what the 3B is, and what is left, each as "49,060.11 higher". Timing parts (months) sit under "Either way".
- **Stored figures keep their meaning.** An amount is still stored along the difference (`partDiffs`); `itcPartShown` only turns
  it for the screen and paper. On opening, up to ₹1 on a reason of the wrong side is dropped as rounding; more is shown as typed,
  so the box does not add up until it is put right (`itcPartsOpened`).
- Less than ₹1 left on a head is rounding here (a GSTR-3B is in whole rupees). Other lines still place to the paisa.
- Exports (Duties & Taxes input and output, C5 Differences) print the split in words after the remark (`splitWords`).
- Last year's ITC is no longer a reason on the year row: see §46.

**The rules** (`reasonSide`, `drc03WrongWay` in `bvpRule.ts`)
- **DRC-03 only where tax is short.** Refused on a head where the return shows more output tax or RCM, or claims less ITC, than
  the books. Before, only 7J vs books checked this.
- A month's DRC-03 with nothing due puts nothing in Payables, so it is not counted: the year's total asks (never a stop itself).
- **Table 12 is not DRC-03.** A Table 12 reason (not a split) whose remark says DRC-03 and names no GSTR-3B is refused.
- **Not both.** 7J vs books wholly on DRC-03 is refused while Duties & Taxes puts part of it on Table 12.
- A note, not a stop: a DRC-03 whose remark speaks of the previous FY's ITC. Claimed up to the November GSTR-3B it is allowed
  (s.16(4)) and is 6A1; DRC-03 is only for ITC not eligible or claimed twice.
- Workings locked before 30 Dec 2026 12:00 UTC keep their reasons (`reasonSideLegacyFor`). No SQL, no role or duty.
  Check: `node scripts/verify-gstr9-year-total.mjs`.

## 46. Last year's ITC comes off the 3B, not out of the books (30 Dec 2026)

Kunal, on ACS Engitech: "last year ITC effect is being reduced from books instead of 3B". The year row "Months: books vs 3B"
left Last Year Effect out of books while the 3B still held it, so last year's ITC became a "reason" and this year's ITC not
claimed had to run the other way with a minus.

- **The year row (`dti.year`) compares this year's ITC on both sides.** Per head, last year's ITC (6A1 less what the months'
  own reasons used) is taken off the as-filed 3B: `workings.dti.lastYearOff`. The row, its box, the phone and the C5 / Duties
  & Taxes papers say how much. ACS: CGST / SGST is now 68,240.70 lower in the 3B (Table 13 42,228.70 and lapsed 26,012), not
  93,279.30 higher. It then equals 7J vs books on ITC reco.
- **Only on the evidence of §43**: up to what the GSTR-3Bs to November claimed above the books, or last year's filed Table 13
  (Annexure-4). What is not proved stays in the difference and the 6A1 reason says why. An excess a month's own reason already
  put on 6A1 proves nothing a second time.
- **Only where the 3B is higher on that head.** Where the head ties or books are higher, last year's ITC is in the books'
  months too, as 7J vs books already reads it (§34). A Last Year Effect typed with a minus is added back the same way.
- **6A1 is no longer picked for it.** Picked again on top, it is refused ("already taken off the GSTR-3B in this row").
- **Reasons saved before keep standing.** `withoutLastYear` reads one with a 6A1 part without that part and leaves the rest
  as it was; nothing is written to the working, and it is not asked again.
- **Table 13 and Table 12 are named under the reasons** (`TableLinks`): what the GSTR-9 table holds and where it goes (Table 13
  into 8C and GSTR-9C 12C, Table 12 off 12C), with a warning where the amount in the box differs. The box never writes to the
  table; the desktop has a link to ITC reco.
- Month rows keep the as-filed 3B. Workings locked before 30 Dec 2026 12:00 UTC are as they were. No SQL, no role or duty.
  Check: `node scripts/verify-gstr9-year-total.mjs`.

## 47. The input reason sits on Total (incl. LYE) (30 Dec 2026)

Kunal: "I want to explain the net differences after considering last year effect ... just want to write the reasons for
current year differences." Total (incl. LYE) holds last year's ITC in books and, as filed, in the 3B, so its difference is
this year's own. A second row "Months: books vs 3B" asked for the same figure and is gone.

- **The reason of `dti.year` is on Total (incl. LYE)** on the desktop and on TOTAL in the paper (`workings.dti.yearOnTotal`);
  the phone's box shows the same two figures. ACS: CGST / SGST 68,240.70, IGST -49,060.11.
- **A row "Current year: books vs 3B" stays only where the total is not this year's own difference:** the 3B does not show last
  year's ITC over the months' books, so 7J vs books reads it as booked in the months too (§34) and the total counts it twice
  (PBW, Pride, Shree Hari Infra). The reason is asked there and the row says why. Also where a month's GSTR-3B is not fetched,
  or the working was locked before §45.
- 6A1 that a month's own reason took is left out of this difference as well, so it equals 7J vs books; a saved reason follows
  (`withoutLastYear`) and is not asked again.
- No SQL, no role or duty. Check: `node scripts/verify-gstr9-year-total.mjs`.

## 48. Partial ITC builder: books are compared after the residential-area reversal (30 Dec 2026)

Kunal, on a Partial ITC builder: "in case it is reversible due to residential area then why should I mention the reasons? ...
User only needs to enter Purchase, debit note, suspended and on the basis of that reversal should be calculated and that ITC to
be compared with GSTR-3B and then if there is excess / less availment of ITC then reasons needs to be asked for."

- **The books' own reversal** (`dti.months[m].carpet`, `carpetBooksReversal`): the rule of the carpet working (E ÷ F × C2 + T2 +
  Rule 43 Te), with the books' credit in place of the 3B's: purchase less debit note, suspended ITC taken off and reclaims added,
  plus the RCM ITC that month's GSTR-3B took. A completion working posted in the month is added. A minus month reduces it.
- **It comes off before every comparison**: the month and year lines of Duties & Taxes, 7J vs books (`itc.carpetInBooks`),
  Tables 12 / 13 read from it, Annexure-3 row 3 and Annexure-2 (A5). Only ITC claimed above or below what is left asks.
  P&L vs Duties & Taxes stays before the reversal on both sides. An excess is still a hard stop (§34).
- **7C / 7D and Payables do not move.** They stay on the credit each GSTR-3B took, as filed (position 51), so "due" there can
  differ a little from the books' reversal when the 3B took more or less than the books. Both are shown, each with its name.
- **The excess in 4A before the reversal is shown, not asked** (`dti.carpetGross`): it is in GSTR-9 Table 6 and 8D.
- **Last year's ITC** (6A1) was reversed at the same share by the GSTR-3B that claimed it (the ratio of the first fetched
  period), so that share comes off too; the 6A1 left to explain a difference is after it.
- "Reversed in GSTR-3B" can use only the 4B beyond this reversal. A short carpet reversal closed as DRC-03 is in Payables once.
- A reversal of more than the year's own (an earlier year's catch-up) still differs, so it still asks.
- GSTR-9C 12F: 12A is before the reversal and 12E after it, so the working writes that part of Table 13 itself.
- A reason saved for the whole reversal no longer fits the small difference left, so that line asks again.
- Workings locked before 30 Dec 2026 14:00 UTC stay as reviewed (`carpetBooksLegacyFor`). No SQL, no role or duty.
  Check: `node scripts/verify-builder-carpet.mjs` (part 8).

## 49. ITC reco in plain words first, the full working one click away (Kunal, 30 Dec 2026)

Kunal and his staff found ITC reco › "ITC working — Tables 6 & 7" too technical. Wording and layout only: no figure,
check, stop or saved reason changed.

- The tab opens with a summary (`src/components/gstr9/reco/ItcPlainCard.tsx`, phone: `ItcPlainPhone`): ITC as per books,
  ITC claimed in the GSTR-3B down to this year's own, claimed more or less than the books, and what happens to it
  (claimed next year, lapsed, reversed next year, to be paid back by DRC-03, not explained yet), one sentence a head,
  and what is still to do. `src/lib/gstr9/itcPlain.ts` reads all of it from the workings and from the reason that
  stands: this line's own, else the one on Duties & Taxes. It computes no tax.
- "Show full working (Tables 6 & 7)" opens the row-by-row table with the form's row numbers. The choice is remembered on
  the PC, and a figure link to one of its rows opens it.
- DRC-03: where the 3B claims more than the books and part of the books' ITC is also claimed next year, the two add up
  (49,060.11 over the books, 825 claimed next year: 49,885 to pay back). Annexure-3 row 3 holds 49,060.11 and Payables
  adds 824.89 from the reason, so Payables, the reason and the summary all say 49,885. The full working's row 3 line
  names the whole DRC-03 beside it.
- Partial-ITC builders: the residential-area reversal is a line of its own between the books and the GSTR-3B.
- Exports keep their wording. Run `node scripts/verify-gstr9-itc-plain.mjs`.

## 50. The month grids always show the months (Kunal, 30 Dec 2026)

Pride Drugs: the note of §46 wrapped inside the "Current year: books vs 3B" cell, made that row over 300 px tall, and the
pinned totals then hid every month but June.

- A footer label is one line. Its explanation sits behind an (i) beside it (`FooterInfo`) and in the reason box.
- `SheetGrid`: a footer row may be `pinned`. On Duties & Taxes only the total (Input: also the current-year row) stays
  pinned; RCM, last year effect, Net ITC and P&L follow March. In every grid the pinned totals scroll with the rows once
  they would take over 40% of its height, and a cell reached by keyboard is scrolled clear of them.
- The note now says when Last Year Effect holds more than the GSTR-3Bs show over the months' books, with both figures.
- A month whose own reason stands, or is timing within the year, is no evidence of last year's ITC (§46): September's 153
  reversed in October was taken for it.

## 51. The ITC table prepared by AI, case by case, with the law and a verdict on each remark (Kunal, 30 Dec 2026)

(The verdicts, "Needs proof" and "warning only" below are superseded by §57.)

Kunal, on the table of §49: make it "dynamic for case to base basis", prepared by AI, "always logics to be displayed", rows and
columns by the facts of the client, by the latest law, and "each & every remarks should be ready by AI & AI needs to take a call
if it needs to be allowed or not".

- **The app makes the case** (`src/lib/gstr9/itcCase.ts`): the rows of §49, and blocks that may be opened (Table 7 by reason,
  the months in which the 3B and the books differ, what is paid back on Payables), each row with its amount, a plain logic and
  its law; the evidence held (3Bs read, the next FY's April to October 3Bs, Tables 12 / 13, DRC-03 recorded, 6A1 against last
  year's Table 13); and every ITC remark.
- **The assistant draws it** (Edge Function `gst-assistant`, mode `itc_case`, `diffTable.ts`): it picks blocks and columns, orders
  what happens to the difference, writes each row's logic, and for each remark gives Allowed / Needs proof / Not allowed, why,
  what is needed, and a ready remark with [blanks] for what is not known. It never gives an amount: an answer naming a figure
  that is not the case's, or law outside the list, is sent back once and then refused.
- **The law is a list** (`supabase/functions/_shared/itcLaw.ts`), each entry read at its source on `LAW_READ_ON`. A row with no
  entry shows none, and a verdict says so. Update the list, and the date, when the law changes; nothing is cited from memory.
- **The app's own checks are a floor** (`floorOf`): no or an unaccepted reason = Not allowed;
  a reason on the wrong side (ITC above the books said to lapse) = Not allowed; DRC-03 said or picked without a
  recorded DRC-03 that covers it = Needs proof; Table 12 / 13 without the next FY's 3B = Needs proof, and Not allowed when that
  3B, once read, shows less; a bare remark, or figures that do not come to the difference (§37) = Needs proof. The assistant
  may be stricter, never softer. A 3B shows a total, not the year of the ITC, so even a covering one is for a person to accept.
- **A warning only.** No gate, stop, figure or saved reason changes; Review shows a count. Making Not allowed a stop, with a duty
  to override it with a reason, waits for Kunal's word after the FY 2025-26 filing.
- **First live answers** (30 Dec 2026): amounts right, but one refused a sound "lapsed" on ITC claimed less than the
  books. Each remark now carries its side in words (`sideWords`; the sign of `diff` differs by line), a head within ₹1 is
  rounding, every amount in a remark is compared with the figures, today's date is
  given (the cut-off is past), and a row the assistant gives no law keeps the app's own.
- **Kept** in `annual_return_ai_tables` (`20261230160000`; staff read, only the function writes) under a fingerprint of the case:
  a changed figure, payment or remark makes it out of date, and it is prepared again as §54 says (button, or once at Mark
  prepared; since 30 Dec 2026 never by opening the tab). A locked working can be prepared too: most
  returns are uploaded after the lock, and the answer is advice kept outside the working. Without AI (off, no key, opted out, failed) the same
  table stands with the app's logic and checks.
- Phone: the same hook and verdicts. Exports: staff working papers get paper C2D; a client login's do not.
- Check: `node scripts/verify-gstr9-itc-case.mjs`; `supabase/tests/full_schema/test_93_annual_ai_tables.sql`.

## 52. Where a difference comes from, remarks replaced in the list, and GSTR-9C remarks by a person (Kunal, 30 Dec 2026)

Kunal, on the table and list of §51: "make this extra intelligent", "User can replace remarks directly from here", "in remarks, no
link of rules or law is required", "make this tab working" (Show / Hide full working), and "in 9c, only human remarks should go and
no AI suggested remarks would go".

- **Same amount found** (`src/lib/gstr9/itcLeads.ts`, read by `itcLeadsLoad.ts`): for each ITC line the app looks for its very amount
  in the opposite month, the one month that holds the year's gap, the wrong tax head, a bill (not in 2B, not in books, or in the
  pulled GSTR-2Bs of the year and of the next April to October), a credit note added in place of taken off, and rows 4(B)(1),
  4(B)(2), 4(D)(1) and 3.1(d) of that month's GSTR-3B. The whole difference first, then IGST and CGST with SGST apart; four at
  most; an amount shared by many suppliers is not offered. **A pointer only**: it changes no figure, no verdict floor and no
  gate. The workings still read nothing of the app's own data as a figure; the Import 2B ledgers are used here as places to look.
- The assistant gets the leads, tests them against the remark, treats remarks that belong together as one story, and names no
  section or rule in why, need or ready. Last year's ITC is judged by its own last date (30 November of the FY's first year): an
  "ITC of previous FY" reason on November to March needs proof. A sentence repeating the app's own check is dropped.
- **Still to do** names the next FY's GSTR-3Bs to pull where Table 12 or 13 rests on them (`ItcCase.toPull`).
- **Replace remark** (`src/components/gstr9/reco/RemarkReplace.tsx`, desktop and phone): opens with the ready remark, with the
  reason to pick where the line asks one; [blanks] must be filled; a split keeps its parts. The save is the line's own `justify`,
  and it is hidden wherever the reasons cannot be edited (§53).
- **No law under a remark**, on screen, phone or paper C2D. The rows of the table keep their law.
- **Full working** opens right under the table and is brought into view; it used to open below the remarks, out of sight, so the
  button looked dead.
- **GSTR-9C remarks are a person's**: ready remarks exist for GSTR-9 lines only and no longer have a Copy button; the GST
  Assistant neither words a 9C remark nor fills one (`PERSON_ONLY` in `src/lib/assistant/fill.ts`, on every 9C reason box;
  `isGstr9cLine`). The app's own fixed texts (12B of §32, the carpet area in Table 13) are the working's rules, not AI, and stay.
- Check: `node scripts/verify-gstr9-itc-case.mjs` (parts 8 to 10).

## 53. HSN, reasons and DRC-03 after the sign-off (Kunal, 30 Dec 2026)

Kunal: "after pulling GSTR-09, GST manager or firm admin can add HSN, reasons to write/edit & DRC-03 to be removed & add."
The filed GSTR-9 is pulled only once a working is locked, and a locked working refused every save.

- **Three duties, three things, whatever the stage (prepared, verified, returned to someone else, locked):**
  `edit_annual_hsn_signed` (GSTR-9 Tables 17 and 18), `edit_annual_reasons_signed` (every difference's reason and the
  GSTR-9C reasons tables 6, 8, 10, 13, 15) and `remove_annual_setoff_locked` (take a DRC-03 or GSTR-3B set-off off after
  the lock). Ticked for the Firm Admin and the GST Manager. Recording a set-off stays open to all staff, as before.
- **Nothing else opens, and the sign-offs stand.** The app saves only those parts (`save_annual_return_doc_part`), and both
  save triggers let a save through only when no other part of the sheet differs (`annual_return_signed_part_ok`,
  `20261231100000`; the same list is `SIGNED_PARTS` in `src/lib/gstr9/afterSignoff.ts`). A reason whose effect is applied to
  Tables 10 to 13 cannot be cleared, nor an effect applied or undone. "Yes" on the Table 13 question fills a figure, so it waits
  for an unlock; "No" with a remark does not. A pull never fills Table 17 / 18 by itself on a signed working: Replace does.
- **It shows.** `SignedEditsBanner` (desktop) and the working's home (phone) say what was changed since the sign-off, who
  changed it last, and what is open now: differences without a reason, Table 17 not tying, and payables not set off
  (a removed DRC-03 opens its payable at once). Read from the revision log, which also keeps the old and new figures.
- **HSN after filing.** A filed GSTR-9 cannot be revised. The HSN lines changed on or after the filing date the portal gave
  are listed then and now, by HSN and rate. If the working was locked that same day, from the lock. This compares with the
  working as it stood, not with the filed Table 17 itself, which the filed-return pull does not read.
- On the phone reasons are edited as on the desktop; HSN and set-offs are read there and changed on the desktop, as before.

Checks: `node scripts/verify-after-signoff.mjs`, `supabase/tests/full_schema/test_94_annual_after_pull_edits.sql`.

## 54. When the AI is called on GSTR-9 / 9C (Kunal, 30 Dec 2026)

Kunal: "AI API should be intelligently used in 9/9c tabs since it shall not trigger every now & then". The rule, one gate for every call:

- **The app's own checks run all the time** and call no AI: verdict floors, same-amount leads, the rules' reading of a remark.
- **AI runs when a person presses its button**, and once by itself at **Mark prepared**, for the ITC table, if the figures,
  evidence or remarks changed since it was last prepared (`itcRemarksForPrepare`; before the sign-off since §57, for at most 90 seconds).
- **Never** from opening a tab, a refresh, typing or saving. A saved remark is read by the rules; **Ask the assistant** in the
  reason box asks the AI. Rule 86B's kind of body is read by its button (**Read the name with AI**).
- **Nothing changed = the kept answer**, for everyone, whoever asked. Changed = the ITC table says it is out of date, with when and
  for whom it was prepared, and shows the app's own table with **Prepare again**. On an unchanged table Prepare again asks afresh.
- **No daily run over all clients.** Most workings do not change in a day, and one that does is asked for when it is ready.
- **One gate** (`supabase/functions/gst-assistant/annualGate.ts`, `askOnce`): a call must say `trigger: 'button' | 'prepared'`, else it
  is refused (a page from before this change is told to reload); the answer is kept in `annual_return_ai_tables` under a
  fingerprint of the question, one row per client, FY and key (`itc`, `variance`, `remark:<line>`, `writeoff:<ledger>`,
  `rule86b_entity`); two people asking together make one call, the second waits for the first's answer (a claim row
  `<key>#asking`, dropped after about three minutes if its request died).
- **A new AI feature on these tabs**: in the app call `askAnnualAi(mode, { trigger: 'button' }, body)` (`src/lib/gstr9/annualAi.ts`)
  from a button's click; in the function answer the mode with `annualAsk(sb, gate, body, { clientId, financialYear, key }, …)`; add
  the caller to the list in `scripts/verify-annual-ai-gate.mjs`, which fails on a call from an effect or outside the gate.
- **Type of use** is recorded: `assistant_usage.route` = `/annual-return#<mode>/<trigger>`. A kept answer records nothing, as nothing is spent.
- The GST Assistant side panel (Ctrl J) is a person's question each time and stays as it is.

Check: `node scripts/verify-annual-ai-gate.mjs` (in `npm run typecheck`).

## 55. One remark for one difference (30 Dec 2026)

Kunal: "whenever there is similar difference, a remark should be auto populated everywhere once entered at 1 place, to
avoid duplication". `src/lib/gstr9/sharedRemarks.ts`, run at the end of the engine; check with
`node scripts/verify-gstr9-shared-remarks.mjs`.

- **Read, never copied.** A line with no remark of its own reads the one written where the same money shows
  (`DiffLine.shared`). It is stored once, on the line it was entered on, so a change there changes it everywhere, and a
  locked working shows it without anything being written.
- **The same money** is one comparison seen at two places (`viewOf`: output tax and RCM with Annexure-1, 4N vs Table 9 and
  9R; input tax with 7J vs books, P&L vs D&T, 12F and 14T; 5R with 7G and the audit report line; one head of Table 9; the
  CGST and SGST of one typed-over row), equal on every head within the tolerance and the same way round. Two months, or
  two rows, are never the same money.
- **Only the amount is equal:** the remark is offered under the box ("Use this remark"), never filled.
- **A person's own remark is never replaced.** Where two wordings stand for the same money the other one is offered.
  Words typed twice before this rule, word for word the same, move together when either is changed (`twinLines`).
- **It closes a line only where the line's own rules accept it.** A books-vs-portal or ITC line still needs a reason that
  `bvpProblem` accepts; if it does not, the words are in the box and the line stays open. A remark that explains a part says so.
- **DRC-03 is counted once:** only the line the remark was entered on puts tax in Payables.
- **GSTR-9C** takes a person's words only (§52). Remarks saved from the assistant's ready remark, or typed by it, carry
  `Justification.ready` and are neither read nor offered on a 9C line. Tables 6, 8, 10, 13 and 15 left blank read the shared
  remark (`gstr9c.sharedReasons`), on screen, in the working papers and in the portal JSON, in the characters the form takes.
- Workings locked before the 11 Dec 2026 rule keep the earlier reading.

## 56. A remark with a blank is not accepted (30 Dec 2026)

Kunal: suggested remarks "cant be used directly unless user fill up the blank details". A blank is anything in square
brackets ("[month]", "[ARN]") or a run of underscores (`src/lib/gstr9/remarkBlanks.ts`). The ready remark shows its blanks
marked, and every remark box names what is left to fill and keeps Save off. Whatever way one gets in (typed on a 9C reasons
table, pasted, restored), the line stays open with "Fill the blanks", it is never shared, and the GSTR-9C JSON stops on it (`BLANK`).
No saved remark held a blank on 30 Dec 2026, so no closed line opened.

## 57. An ITC remark is correct, or is corrected or answered before Mark prepared (Kunal, 30 Dec 2026)

Kunal: "make this kind of remarks should be compulsory to answer before submitting to senior", and "need proof remarks is not needed
but the effect should be correct & remarks should be correct". This replaces the three verdicts of §51 and its "warning only".

- **Two outcomes**: Correct, or To be corrected with what to correct. "Needs proof" is gone: nobody is asked to attach or name proof. A
  next-year GSTR-3B not pulled yet is a quiet line, never against a remark; one that was read and shows less is.
- **Wrong** is (`floorOf` in `src/lib/gstr9/itcCase.ts`): no reason or one the working does not accept; a reason on the wrong side; an
  amount in the remark that does not come to the difference; a blank in [brackets] or too few words; last year's ITC taken after
  30 November unless the remark says it was taken again; an effect that is not there, such as a DRC-03 not recorded on Payables.
- **The side comes from the app.** A split that no longer adds up to the difference says nothing about its side (a split left from an
  earlier difference had made "claims more than the books" of a return that claims less). The assistant's answer is refused when
  it states the opposite side (`sideProblem`) or asks for proof (`diffTable.ts`).
- **One matter, one answer**: the year's line of Duties & Taxes and 7J vs books are the same ITC, so the one that is answered on the
  other is not judged.
- **Before Mark prepared** each remark to be corrected is replaced, or kept with a reason of at least 10 characters
  (`selfcheck.remarkAnswers`, for that very remark, reason and difference; a change asks again). Both are done on ITC reco or in the
  Mark prepared window. A difference still open cannot be kept, only corrected. The assistant need not agree.
- **The AI once at that moment**, if something changed. Off, down or slower than 90 seconds: the app's own checks stand alone, the
  submission goes through and the senior is told.
- **The senior** reads the kept remarks and reasons in the Verify and Lock windows, on ITC reco and in working paper C2D. Verify, Lock and
  filing have no new stop, and workings already prepared, verified or locked are not asked.
- **Database** (`20261231120000`, `annual_return_selfcheck_problem`): Mark prepared is refused when `submitted.itcRemarks` is missing, holds
  a remark without an answer, or was made on other versions of the sheets (so the home's Mark prepared cannot pass it by).

Checks: `node scripts/verify-gstr9-itc-case.mjs`, `node scripts/verify-annual-ai-gate.mjs`, `supabase/tests/full_schema/test_94b_annual_itc_remarks.sql`.

## 58. Step 14, Help (Kunal, 30 Dec 2026)

Kunal: "i need help(14) tab ... it would show everything which is wrongly entered in any tab of gstr-9/9c and on clicking
recommended button as suggested by AI, it would change automatically in relevant section", and "this will not prevent in terms of
filing or locking any data. But suggestions would be displayed."

- **The list is the app's own** (`src/lib/gstr9/help.ts`), worked out again on every change, with no AI call: open and untied
  difference lines, remarks with blanks, whose figures do not tally, or whose effect is not in the table they mean, Table 17,
  Table 14, Table 15, a reversal taken twice, negative Tables 12 / 13, Payables not carried, and ledgers with the wrong rate,
  head, category or a double entry. Three levels: Open difference, Wrong entry, Please check.
- **A remark is never listed only because its proof is missing** (Kunal: "need proof remarks is not needed but the effect should
  be correct & remarks should be correct").
- **Kept out as ordinary** (found on real workings, read only): a ledger of both inter-state and within-State supplies, a mixed or
  rounded rate, less than ₹100 of tax, and the same figures month after month where the GSTR-3B agrees.
- **A correction is data** (`HelpFix`): which field gets which value, every amount from the working or the portal. It goes through
  the same save, duties and locks as typing, in the revision history under the presser. Undo while nobody has changed it since.
  One press makes it (§59).
- **Check with AI** is a button (§54, key `help`): one review of all steps, kept for everyone. It ranks the findings, says the
  cause, picks among the corrections the app itself found to hold, writes the GSTR-9 remark that goes in with it, and names what the
  checks do not see. Its own correction can only move a ledger to another category, nature, section or head. It gives no amount,
  hides no finding, and writes no GSTR-9C remark: those say "a person writes it".
- Each part of an answer stands while what it was said about is unchanged, so one correction does not make the rest stale.
- **Not a mistake** (with a reason, not on an open difference) sets a finding aside until its figures change. Kept in
  `annual_return_ai_tables`, key `help_marks`, no AI call.
- **It holds nothing up**: Mark prepared, Verify, Review & lock, the JSON and the open counts never read it. Staff only.

Checks: `node scripts/verify-gstr9-help.mjs`, `deno test supabase/functions/gst-assistant/test/helpReview.test.ts`.

## 59. Help corrects in one click (Kunal, 30 Dec 2026)

Kunal: "Help means on 1 click of AI recommendation, it can also change automatically & human need not to change anything to save
time. I dont need only remarks or what to do. I need complete actionable tab."

- **A complete answer for each item** (`src/lib/gstr9/helpAnswers.ts`): the reason, its split per tax head, the table figure it
  needs (Table 13, 8E, 8F) and the remark, written together. Each one is tried on the engine first and offered only when the line
  closes, its remark tallies, and no other GSTR-9 line opens. A GSTR-9C line it opens is named under the button.
- **One press saves it**, with the old and new value shown under the button before, and Undo after. A box asks first only when a
  ledger correction would open a new difference.
- **Which answer is first**: what the person's own remark says, what Tables 6A1, 12 and 13 hold, then what the figures allow.
  "Reported in another row" is offered only on the rows of Tables 4 and 5, where it is checked.
- **What only a person knows** is said under the button ("Press it only if this is so"): that a DRC-03 is due, that ITC was or was
  not claimed next year. The app never states it as settled by the figures.
- **Words**: the app's sentence is made of the working's figures. The person's remark is kept in front of it unless it says a
  different reason. The AI's words replace the app's on the correction it picks, when they have no blank and tally. On a GSTR-9 line closed by words alone
  the AI's remark is itself the one-click answer. All are marked
  as the app's (`ready`), so they never reach GSTR-9C.
- **Correct together**: one list, those settled by the figures already ticked, one save per sheet and one Undo. Each is worked out
  again on what the one before it left.
- **GSTR-9C**: no words are ever made. Offered are the person's own: kept for the new figure, the 9C line's or its table's, or theirs
  on the same amount. Otherwise a box in Help saves the line and its table together.
- **Payables** is one item. A DRC-03 of the year already read from the portal, with tax left on it, is set off in one click (undo
  takes it off the register); otherwise Help opens the same box as Payables for the ARN, date and copy.
- **Missing GSTR-3Bs and HSN** have a Pull button here (desktop only); months already pulled go in with one click.
- Months are no longer listed as a typing slip or a repeat when the year agrees.
- The corrections are worked out only while the Help step is open.

## 60. What a pull of the filed GSTR-9 may reopen (Kunal, 30 Dec 2026)

Kunal: "I have cleared all remarks but after pulling gstr-09, again difference is coming so why it is there?"

GSTR-9C 5Q, 7F, 9Q, 12B, 12C, 12E and 14S follow the filed GSTR-9 once it is pulled, so where the return was filed with figures
other than the working's, the lines they feed (5R, 7G, 9R, 12F, 14T) move. That is right, and a reason given for the older figure is
asked again, but only while a reason is needed:

- **A difference back within ₹10 asks nothing**, whatever was written for the older figure: not "Re-check", not open. The line reads
  "Within ₹10", no longer "Justified". A move of the tolerance or less never reopens a reason.
- **Table 7 with nothing reversed**: the portal then answers with totals only (`tab6o`, `net_itc_aval`), no rows 7A to 7H. Extensions
  before 0.21.15 kept Table 6 in its place (both have a row `other`), so 12E and 14S said "Table 7 did not come back" on every pull and
  the 9C JSON waited for ever. `src/lib/gstr9/filedTable7.ts` never takes Table 6 for Table 7 and reads the portal's own answer from the
  row's `_captures`, so returns already pulled need no new pull. The builder Rule 42 / 43 reader (`src/utils/gstr9Filed.ts`) uses it too.
- **The portal's own error is asked again** (extension 0.21.15): a failed Table 17 / 18 up to three times, a failed section once, two
  seconds apart.

Checks: `node scripts/verify-gstr9c-filed-pull.mjs`, `node extension/test/33-gstr9-filed-table7.test.mjs`.

## 61. Nothing is filed before the lock (Kunal, 30 Dec 2026)

Kunal: "make sure without lock, 9 or 9c should not be filed." From FY 2025-26 (`annual_lock_rule_applies`, `LOCK_RULE_FROM`).
Migration `20261231140000_annual_file_needs_lock.sql`; app `src/lib/gstr9/filingLock.ts`, `filingLockApi.ts`.

- **What GST Keeper itself makes for the portal** is the GSTR-9C JSON alone (there is no GSTR-9 upload). Both ways to it (GSTR-9C ›
  Portal JSON, Export menu) ask `filingHold` on the period the save has just read back; the text of the JSON is not shown before the
  lock either. The checks of the JSON show at every stage and hold up no sign-off.
- **Papers of an open working** (Excel, PDF, form PDF) carry "NOT LOCKED, not for filing" after their stage (`paperStatus`).
- **Seen and counted.** The filed status is pulled for open workings too. `annual_filed_lock_marks(fy)` marks a filed return
  *Filed without lock* (never locked on the day it was filed), *Open after filing* (locked then, open now) or *Filed by exception*.
  The portal gives the day, not the hour, so a day with any locked moment is not held against anyone. The home has a tile, a filter,
  the mark in the row and an Excel column; the phone register the same.
- **Alerts** (`admin_alerts`, kind `annual_lock`): a return pulled as filed without the lock (told once per return), a working
  unlocked after its return was filed, an exception given.
- **Exception**: duty `allow_annual_filing_unlocked` (ticked for the Firm Admin), Review › Sign-off & lock, a reason of 10 or more
  characters, 2 days, taken back at any time (`annual_filing_exceptions`).
- **The portal's own file button** is held by the Helper (`extension/annualguard.js`, 0.21.16) only on proof: the year on the page, the
  GSTIN the portal gives for the login, and `annual_filing_lock_state(gstin, fy)`; anything unclear or unanswered goes on with a note. Only
  `not_locked` holds the button (a client with no working, an unknown GSTIN or an earlier year never does). Policy
  `annual_file_needs_lock` (Settings › Controls): strict, warn (goes on with a reason) or off. A return filed in an ordinary browser
  cannot be stopped, only seen at the next pull.

Checks: `node extension/test/34-annual-guard.test.mjs`, `node --experimental-strip-types scripts/verify-annual-filing-lock.mjs`, `node --experimental-strip-types scripts/verify-annual-filed-status.mjs`,
`supabase/tests/full_schema/test_94c_annual_file_needs_lock.sql`.

## 62. Last year's excess tax, adjusted by paying less this year (Kunal, 31 Dec 2026)

Kunal: "Last year we have paid excess tax but we have already adjusted against current FY and we want to set off here." The reverse of
"Previous FY tax paid this year" (§35): the books show **more** tax than the GSTR-3B, and nothing is due, because last year paid it.
Reason `prev_excess`, "Previous FY excess tax adjusted"; `src/lib/gstr9/prevExcess.ts`. No SQL, no duty.

- **Where**: Duties & Taxes › Output (a month or the year), Annexure-1 payable vs paid, 4N vs Table 9. Never RCM or ITC lines.
- **What it must show** (an unexplained shortfall stays a hard stop, §35):
  - on that head the books are above the return; a head running the other way needs its own reason (split);
  - the remark says the money is the previous FY's ("FY 2024-25", "last year");
  - a GSTR-3B of this year really paid that much less than the books: the month the remark names, or, none named, the one month short by
    this very amount. A month explained by timing, a DRC-03 or another reason that holds is no evidence, nor is what the month's own
    `prev_excess` used;
  - that GSTR-3B was filed by 30 November of this FY (s.39(9); no filing date held: up to October's). Later, the tax is due for this
    year and the earlier excess is a refund claim (s.54).
- **Payables**: the clause 9 difference holds the money as payable, so the output side gets "Less: previous FY's excess tax already
  paid" (`prevExcess`, never more than clause 9 per head, counted once over month, year, Annexure-1 and 4N by `drc03TaxOnce`). Annexure-3
  (screen and export), GSTR-9C 9R and Table 11 follow. It never pays a DRC-03 line: that part stays to be set off.
- **Table 4**: where the GSTR-1 was filed net as well, the reduction goes on Outward reco › Previous FY supplies with a minus (§6 position
  49), so Table 4 shows this year's whole supply and the turnover lines tie. Where only the GSTR-3B paid less, Table 4N is above Table 9
  by the amount and the same reason closes that line.
- **For a person to confirm**: the previous FY's GSTR-9 should show the reduction in its Table 11. The app cannot check a year it does not
  hold, so the reason's hint and the Help step say so; it is not a stop.
- **Help (step 14)** offers it only where the person's own words speak of last year's excess, never as a general answer to tax paid short.

Check: `node scripts/verify-gstr9-prev-excess.mjs`.

## 63. Builder on the no-ITC scheme: ITC after reversal is nil on both sides (Kunal, 31 Dec 2026)

Kunal, on a no-ITC builder's Table 12: "I have not used any ITC and all ITC is reversed, so I don't understand how this difference is
coming here", and the difference had no remark and no red flag. Two causes, both in the app: RCM rows left on the default table (6C)
counted as ITC of the books, and every ITC line of such a client was "for information only", 12F and 14T included.
`src/lib/gstr9/noItcBuilder.ts`. No SQL, no duty, no saved figure changed.

- **RCM is a liability only**: every RCM row is read as "No ITC", whatever is stored; the RCM step shows it so and does not ask.
- **12A is nil**: the form's instruction to 12A is "ITC availed (after reversals) as per the audited Annual Financial Statement". Table 14
  keeps the expense values and shows no eligible ITC. Books ITC (7J vs books, Annexure-2, ITC reco) gets one line, "reversal in full,
  no-ITC scheme". A typed 12A stands.
- **6C** is the RCM the GSTR-3Bs claimed in 4A(2) / 4A(3) before reversing it, never more than 3.1(d); 6A is gross, so 6B carries the rest.
- **Never silent**: ITC left in 7J asks on 7J vs books and stops sign-off (§34); 12F and 14T need their reason in Tables 13 / 15 and hold
  the 9C JSON. Books-side lines (Purchases, Duties & Taxes, 8D) stay for information.
- **Locked before `NO_ITC_FROM`**: figures stay as reviewed, but an un-reconciled 12F / 14T with no reason now shows open and holds the
  JSON. Give the reason (open after sign-off, §53) or unlock, which brings the new figures in.
- Partial-ITC builders (§48) and every other client: unchanged.

Check: `node scripts/verify-gstr9-no-itc.mjs`.

## 64. Click any ITC figure, and remarks that are quick to read (Kunal, 31 Dec 2026)

On ITC reco › ITC of the year (desktop and phone):

1. **Every figure opens something.** `src/components/gstr9/reco/figureSources.ts` gives each row of the table (main rows, Table 7, months, Payables) either its one source (green, `FigTarget`) or its calculation (blue): the parts, each with its amount and its own source or calculation, adding up to the figure. What is taken off is in brackets. It reads the workings only and makes no figure; parts that do not add up show a line "Other items of the working", never hidden.
2. **Outcomes show their arithmetic**: the difference, less or plus the other outcomes and the rounding (a difference of 100.50 = 100.00 to pay + 0.50 rounding), with links to the reason, Table 12 / 13 or Payables.
3. **Amounts in sentences** (summary, still to do, logic, remarks) are pressed too, where the table holds that amount (`splitAmounts`). An amount the table does not hold stays plain, and a year, a rule or a table number is never taken for one.
4. **The remarks are a list** (`RemarkList.tsx`, also in the Mark prepared window): one line each with its period, side, reason picked and status, to be corrected first, filters with counts, and only the one in hand open: what it says, what is wrong, what to do. A remark kept with a reason reads "Kept with a reason", not "To be corrected".
5. A ready remark that says the same words as the saved one (a ₹ or a full stop apart) is not offered, and the button reads "Change the reason", as the reason picked is what is wrong.
6. Verdicts, what holds Mark prepared, and what is sent to the assistant are unchanged (§51, §57), so kept AI answers stay valid. On the phone a source inside the ITC reco grids is named, not opened.

A new row of the ITC table needs its source or calculation in `figureSources.ts`; run `node scripts/verify-gstr9-itc-figures.mjs`.

## 65. The export carries the whole working (Kunal, 31 Dec 2026)

Kunal: "export functionality should cover entire Workings of Annual Return (9/9c) tabs and nothing to be left", and the standing rule:
"whatever I am changing here in annual return 9/9c & in any tabs, report should be changed automatically without my approval."

- **Every step, 0 to 14**, goes into the Excel and the PDF, all together or one tab at a time. `STEP_PAPERS` (`export/model.ts`) says which
  papers a tab has; a one-tab file carries that tab's own difference lines (C5) and typed calculations (F2) too.
- **The firm's sheets keep their layout**, row ids and links (`export/papers.ts`). What a step shows beyond them is added under the sheet by
  `supplement()` (`export/papersExtra.ts`), on the sheet's own column widths, before the signature lines of A3.
- **New papers**: A4 progress, what holds the sign-off and filing status; A5 Help (staff only); B7 system GSTR-9 against GSTR-1 / 1A / 3B; C1A the
  adjustments behind the portal column; D1A support of the GSTR-9 tables (HSN, Tables 5, 9, 14, 15, 19); D2B the GSTR-9C JSON checks and typed
  cells (not when 9C is not enabled, §38); F2 every "=a+b" typed. C2A, C2B and C2C are printed when the working is off or empty, and say so.
- **Read beside the working** by `src/components/gstr9/export/loadExtras.ts` into `PaperExtras`: the bridge, last year's effects and RCM, the
  builder's years, Table 15's applications and orders, filing status, Help, the interest date. A read that fails never stops the file: its paper says it was
  not read. No export calls the AI.
- **Whose words**: a ready reason (`Justification.ready`) is marked "[Ready wording of the app / AI assistant]" wherever it is printed, and is not
  printed on GSTR-9C at all; Help's AI summary and write-off readings are headed AI.
- **Left out on purpose**: saved versions (F1 lists every change instead), buttons, filters and guides, the undo list of Help, and for a client login the sign-off
  notes, allotment, Help and the AI table.

Check: `node scripts/verify-gstr9-export-complete.mjs` (in `npm run typecheck`): a fictitious working with a figure or words of its own in every field of every
sheet; each must be on a paper. `--out <dir>` writes the sample Excel and PDF to look at.

## 66. The other side of a move is filled by itself (Kunal, 31 Dec 2026)

Kunal: "when there is 1 remarks reported in another row- the other row should be automatically updated and no need of human updatation. Find
similar kind of remarks in entire where this kind of linkage is there and do that automation changes."

A reason that says an amount sits elsewhere has two sides. Given on one, the other side reads it (`src/lib/gstr9/otherSide.ts`,
`DiffLine.shared.other`); nothing is stored, so a reason changed or taken off is changed or gone there too.

- **Tables 4 and 5, "Reported in another row"** (or that part of a split): the one row whose difference cancels with it on value and every tax head
  (within the tolerance; 4I, 5H and 5K read the other way round) closes with the same reason and says "the same amount sits in …".
- **Months of Duties & Taxes (output, input) and RCM, "Timing, evens out in the year"**: the month that cancels with it reads the remark. A month's
  reason stays optional (§36) and the year's total asks exactly as before.
- **Several on one**: lines a person marked, which together cancel with one blank line (three months paid in March), fill that line.
- **It asks instead** when two lines could be the other side, when a head or the value does not cancel, when the remark has a blank or the figures
  moved, or when the other side has words of its own, which always stand. Before saving, the box names the line it will fill.
- **A found pair is judged on itself**: its two sides leave nothing between the rows, so another row still open (a real difference in 4A) no longer
  holds it open. That other row, and the Table 4 total, still ask for their own tax.
- **Table 4 less the rows closed by a reason of their own** (4A paid by DRC-03): when what is left ties on value and every tax head, rows with no
  remark close by themselves as they do when the whole of Table 4 ties (19 Dec 2026), and the remark names the rows left out.
- **Linked before, unchanged**: one remark for the same difference (§55); Tables 12, 13 and 6A1 with the ITC lines; Duties & Taxes with 7J vs books
  (§41); DRC-03 with Payables. Portal cells typed over have no reason to pick, so an equal amount there is only offered.
- Never on GSTR-9C lines, and never on a working locked before `BVP_FROM`. Excel, PDF and the variance notes print the filled remark with its source.

Check: `node scripts/verify-gstr9-other-side.mjs`.

## 67. One difference is explained once, where it starts (Kunal, 31 Dec 2026)

Kunal: "when the user is entering any remarks against that difference, such kind of similar difference is not getting that remarks automatically &
asking from user to enter the remarks again which is wrong. I want intelligent system for the same wherein it can be automatically tracked."

§55 matched two lines of one comparison. A difference also flows on: a Table 4 row into the total, Annexure-1, Table 9 and GSTR-9C 5R; ITC against the
books into tax paid, 12F and 14T. `src/lib/gstr9/causeTrace.ts` holds that flow (`feeds`, with the direction of each line), and
`shareTraced` in `sharedRemarks.ts` uses it. Everything is read, never stored, so a reason changed or taken off changes everywhere.

- **What a line's difference is made of**: one line of the flow with the same amount; two or three added up, to the rupee; or one line for each tax
  head (IGST from one, CGST and SGST from another). One reason of a split counts by itself. Amounts agree within ₹2 or 2%, never above the tolerance.
- **Explained at its source: closed here**, with that remark and where it was entered. GSTR-9C Tables 6, 8, 10, 13 and 15 read it too.
- **Not explained yet: asked once, at its source.** A line that only shows other lines' differences again (Table 4 total, Annexure-1, 4N vs Table 9,
  typed Table 9, 5R, 7G, 9R, 12F, 14T) does not ask. It says "Asked once, at its source" with a link, is not counted as open, and closes when the source
  is answered. The source stays open, so Mark prepared, Verify, Lock and the 9C JSON are held exactly as before.
- **Explained in part**: the heads found are shown with their remark and only the rest is asked. A remark for the rest then closes the line.
- **Figures moved**: a GSTR-9 line whose own remark is out of date closes when the difference, as it is now, is explained at its source; its words stay.
- **Also one matter**: CGST and SGST of Table 9 by the same amount; the heads of one row typed over the portal's, or the same amount typed on two rows; ITC reversed in a GSTR-3B (Rules 38, 42, 43,
  s.17(5)) where 7J is below the books by it; a Table 5 value explained on the P&L lines or on the opposite Table 5 row, as value only.
- **Offered, not filled**: a remark about several amounts that names this one ("₹1,25,000 is …, the rest is …").

What still stops it, on purpose:

- **A cause is always asked.** Table 4 rows, the year's Duties & Taxes and RCM, and 7J vs books are never matched with one another, however equal the
  amounts, and never closed from a line further down unless their own rules accept that reason. Unexplained tax and ITC stay a hard stop.
- **GSTR-9C takes a person's words only.** The assistant's ready words are never carried there, through any number of lines. A remark a person typed on
  GSTR-9C is checked again by a person when the figures move.
- A person's own words are never replaced. A value under ₹100 alone is rounding, not a cause.
- Table 13's question (§34) and pay.balance are untouched, and a DRC-03 is counted only on the line it was picked on.

Check: `node scripts/verify-gstr9-cause-trace.mjs`.

## 68. Sales at 0% in Part A are pointed out (31 Dec 2026)

Kunal: "does this 0% in taxable supplies also attract Rule-42/43 reversal as per Law?" and "yes and amend if it is not proper".

Exempt supply includes a supply taxed at a nil rate or exempted by notification (s.2(47)), so credit used for it is reversed (s.17(2), Rules 42 and 43).
The app counts exempt sales from Sales › Part B only. A sale typed in Part A at 0% was counted as taxable: in Table 4 and GSTR-9C 7E, missing from Table 5D / 5E and
GSTR-9C 7B, and in F but not in E of Rule 42, so the reversal came out too low and nothing said so.

- **What is pointed out** (`src/lib/gstr9/zeroRate.ts`): a Part A row with a value of ₹1 or more, no tax on any head, and 0% or no rate. Not an advance (4F), and not a
  row with a rate whose tax is blank (the rate check has that one).
- **Where**: a banner on Sales › Part A with **Move to Part B** on each row, a count on the tab and the step, step 14 Help, the phone's Sales step, and the Sales
  paper of the Excel and PDF.
- **A person says what it is**: exempted, nil rated, non-GST / no supply, or not reportable. An export, SEZ or e-commerce row has one place. The app never moves a row by itself,
  and "Correct together" does not tick it. The amount and its formula go with the row; the books total and the tax do not change.
- **It stops nothing.** A 0% row that is right as it stands is marked "Not a mistake" in Help; the banner stays as information.
- **After the move** Tables 4 and 5 may differ from the portal, when the GSTR-1 reported the sale at 0% in B2B / B2C instead of the nil rated table. That is a real
  difference: "Reported in another row". Payables then carries the Rule 42 reversal with interest, on the credit tagged common; purchases used only for taxable sales are
  tagged T4 first, or the reversal comes out too high.
- **E and F by period** come from the GSTR-3B, which repeats the same mistake (3.1(a) in place of 3.1(c)): type them on ITC reco › Rule 42 where it does.

Check: `node scripts/verify-gstr9-help.mjs`.

## 69. ITC reversed on a full or partial BU, Partial ITC builders (31 Dec 2026)

Kunal: "this difference is due to BU reversal and done for the entire project so how would I clear this effect specifically for the builder cases whenever partial/full BU is received".

At completion the builder reverses the project's ITC from its start in one GSTR-3B. Books against GSTR-3B then differs by a sum most of which is ITC of earlier years,
and "Not claimed, lapsed" is the wrong reason for it. It is entered once, on **Duties & Taxes › Input › ITC reversed on BU** (`docs.duties_input.buReversals`,
`src/lib/gstr9/buReversal.ts`), and the month, the year, 7J vs books, Annexure-2 J and GSTR-9C 12F clear by themselves.

**The form (GSTN consolidated FAQ on GSTR-9 / 9C, 17 Dec 2025, Q27 to Q31).** Only this year's reversals go in Table 7. A reversal this year of ITC of an earlier year is
shown nowhere in this year's GSTR-9, and 7J may differ from the GSTR-3B for it.

| Reversed ITC | In the GSTR-3B's 4(B)(1) | Netted inside 4(A)(5) |
|---|---|---|
| Of earlier years | in no row of Table 7 | 6A stays as filed; 6A1 takes it out, as a minus |
| Of this year | 7C (Rule 42) | already out of 6B, so not in 7C again |

- **A row counts as soon as its money is known**: the month, where it is shown and the amount (§74). The project, BU date and number, and full or partial are not asked
  (kept where an earlier row has them); whose ITC, when not chosen, is taken as earlier years'. It is refused above the month's 4(B)(1), with no
  GSTR-3B for the month, or when an approved Builder › ITC Reversal working is posted in that GSTR-3B (the same credit is never counted twice).
- **It is no pass for ITC.** Beyond or short of the amount entered stays a difference and stops Mark prepared, Verify and Lock as before (§34). The GSTR-3B's own figure is shown beside
  the entry (4(B)(1) less the month's residential share; or 4(B)(1) ÷ E÷F less 4(A) when netted) and is taken only by a press.
- **Several BUs**: a row each. The next BU's working reverses only what is left.
- **It is offered** where a GSTR-3B holds 4(A) as a minus, or 4(B)(1) above the whole ITC of the month (`buHints`): an offer, never a figure.
- **7H1**: with a BU in the year and last year's ITC spread over months, the suspended ITC already out of Table 4A is looked for on the year (`insideA`), and still taken out only by a person.
- **Law**: the reversal belongs in 4(B)(1); netted in 4(A)(5) the net is the same but the row says so. Rule 42(3) needs the final working at completion, and the row says when none is approved.
- **Open**: whether the portal accepts 6A1 with a minus is not confirmed. An approved completion working (§6 position 42) still puts its whole reversal in 7C, earlier years included,
  which the FAQ does not support; not changed here.
- The Excel and PDF carry it on B4 (a column "Add: reversed on BU" and a block with every field), C2 and Annexure-2 (A6, H1). The phone shows it; it is entered on the desktop.

Check: `node scripts/verify-gstr9-bu-reversal.mjs`.

## 70. Rule 42 / 43: interest only while a reversal that was due stayed unreversed (31 Dec 2026)

Kunal: "Why interest on 42 Reversal is still counting when there is no ITC Reversal on Principal Basis". One month's GSTR-3B showed an exempt supply that Sales
does not have: provisional reversal for that month, final for the year nil. Payables said nothing was due and still ran interest on the month to the September return.

`src/lib/gstr9/lateReversal.ts` (Rule 42 and Rule 43, per head). Interest to the interest date runs only on what Payables still shows as due:

- **Final lower than the provisional (rule 42(2)(b))**: each period is short only of its share of the final, in proportion to its provisional figure. The rest is credit
  the client keeps; it is one line in the working with no interest, so a nil explains itself. POSITION: the rule gives interest on the excess of the final over the
  provisional (42(2)(a)) and is silent on a month left short that the final does not need; the firm charges none. A stricter reading would run s.50 on the month.
- **Reversed later in the year**: a period's excess settles earlier shorts, oldest first; interest stops the day that GSTR-3B was filed (its due date when not known).
- **Reversed ahead**: an earlier excess covers later periods, and the true-up, with no interest.
- **Final higher**: unchanged, from 1 April after the year (42(2)(a)), on what the year's GSTR-3Bs have not already reversed.
- When only such interest is left, the Payables line says "reversed in the year but late".
- **Exempt in a GSTR-3B, none on Sales**: a warning on the Rule 42 card and paper C2A, because the nil final rests on Sales being complete.
- Table 7, the principal and the carpet-area working (its own rule, position 45) do not change. A locked working follows the rule too. Only one locked
  before 31 Dec 2026 13:00 UTC (`LATE_REVERSAL_FROM`) that also had an input set-off recorded by then keeps its interest, because it was paid on it.

Check: `node scripts/verify-gstr9-rule42.mjs` (case 23).

## 71. One line of messages on every step (31 Dec 2026)

Kunal: "so many irrelevant remarks is coming and some are duplicates- try some other intelligent way for showcasing such kind of remarks". Payables alone stacked five
banners, three of them the same amount, one with a button to the page already open.

Every message of a step is now a chip on one line under the step's title; a click opens its full text, with its buttons, under the line. Nothing to say, no line.
`src/components/gstr9/notices/StepNotices.tsx`: a component says `<StepNotice id level short lead action>` wherever it lives, `<StepNoticeBar>` draws them.

- **Levels**, in this order: `stop` (red: tax still to pay, a difference with no reason, HSN unlike the filed return, the payable changed since the lock), `todo` (amber: asks for
  a look or an action), `info` (the state of the working, e.g. read-only), `note` (background, folded behind "n notes"). A stop or a todo is never folded.
- **Said once**: two components that say the same thing use one `id`. What a step already shows in its own figures is not repeated on its line: on Payables the red tile "Client still
  has to pay" is the alert, beside Record a set-off; on Overview and Review it is the red chip. No button leads to the page already open.
- **Only what matters there**: `src/lib/gstr9/bridgeRelevance.ts` leaves out a portal pointer (§18) whose figures agree or for which nothing is payable. "GSTR-1 tax and 3B tax differ"
  shows on Payables only when output tax is payable; Portal data lists every pointer, always. Paper B7 prints what the steps show.
- A **firm position** under a table is one quiet link, "How this is worked: firm position", until opened.
- **Not changed**: what stops Mark prepared, Verify and Lock, the open differences and where each is asked (§67), the record of changes since the sign-off, the lock rules.
- **Still banners**: a save that failed, a pull running or failed, the ITC reco summary card (§49), the Help step.
- The phone's working screen uses the same line.

A new message on a step is a `StepNotice`, never a banner. Check: `node scripts/verify-gstr9-step-notices.mjs`.

## 72. The year's final Rule 42 / 43 reversal typed over the computed one (31 Dec 2026)

Kunal: "give firm admin rights to override rule-42/43 ITC reversal figure from system computed".

ITC reco › 7C / 7D · Rule 42/43 opens with "Final reversal for the year": per rule the computed figure, the typed one, what the GSTR-3Bs reversed and what is still to
reverse. Override types the final per tax head with a reason (10 characters at least); "Use the computed figure" takes it off. The computed figure, who typed, when and why stay
beside it, and the step says when the computed one has changed since. The phone has the same. `src/lib/gstr9/reversalOverride.ts`, stored in `gstr9.r42.over42` / `over43`.

- **Duty** `override_annual_rule4243` ("Override Rule 42 / 43 reversal", Firm Admin on day one, given to anyone in Roles & Responsibilities). The database holds it, with the reason
  and no minus figure (`annual_return_docs_role_lock`, `20261231190000`). Under review, verified or locked, who may edit is as before (§22, §25, §53).
- **One figure everywhere**: 7C / 7D, Table 7 and 4B(1), 7J vs books, Payables, interest, GSTR-9C (its reason no longer says the ratio gave the figure), paper C2A. It replaces typing over
  7C / 7D on Table 7, which never reached Payables or interest. It counts with the Rule 42 switch or the turnover method off, and on the carpet area working; the builder's
  completion reversal is added on top as before. A no-ITC builder has nothing to type over.
- **Interest u/s 50 (POSITION)** runs only on what the typed figure leaves unreversed. Rule 42: each short month's share from its GSTR-3B due date (§70), and what is above the months'
  provisional total from 1 April after the year. Rule 43 and the carpet area: each month's share, in proportion to its computed figure (evenly on a head with none), from its due date.
  Typed nil means nothing due and no interest.
- **Lower than computed (POSITION)**: the firm's own position, which the department may question; the form, the step and the paper say so. A figure below what the GSTR-3Bs already
  reversed takes nothing back by itself: Table 7 against 4B(1) asks about it.

Check: `node scripts/verify-gstr9-rule42.mjs` (case 24), `supabase/tests/full_schema/test_94e_rule4243_override.sql`.

## 73. Table 14 payable is worked out as the portal does, minus included (31 Dec 2026)

Kunal: "its in portal & but not coming in our software". A credit note in Table 11, nothing in Table 10: the portal showed a minus in Table 14 Payable and Difference, our
form nil. Payable was a typed cell, and the check read a minus as nil, so nobody was told.

- **Payable** of IGST, CGST, SGST and Cess = Table 10 less Table 11, per head, never typed and never floored (`src/lib/gstr9/table14.ts`); the portal greys the same cells. A
  payable typed before stays in the doc unread. Interest payable, and all of Paid, are typed. **Difference** = Payable less Paid, on the screen, the phone and paper D1.
- **Paid where payable is a minus: the same minus, by itself.** POSITION, corrected the same evening (it was nil). Both returns the firm has filed with a minus in Table 14 hold it in Paid
  as well as Payable when pulled back from the portal, and the GSTR-9C of one was accepted with 9Q reduced by it. Whether the portal fills Paid itself on saving or it was typed is not known: the
  open form shows Paid at 0.00, and GSTN's FAQ and manual say nothing on a minus. So staff type the same minus on the portal. A return filed with Paid at 0.00 needs nothing: 9Q comes from the
  pull. A Paid typed in the app against a minus is not read; a plus is still typed and paid in full.
- **Why it matters.** 9Q is Table 9 payable + Table 14 paid. With Paid at nil, 9R before the pull held the whole credit note tax, a reason was written for it, and the pull of the filed GSTR-9
  took that difference away and left the reason wrong: "differences come back after the pull". Now 9R is the same before and after.
- **Nothing else moves**: a minus is no refund, does not reach Payables and is never set against another head. GSTR-9C 9Q takes Table 14 Paid, so the minus
  reduces it; the credit note's tax is explained on its Table 4 row (Table 11, §67) and is not in 9R.
- 4N vs Table 9 (§35) looks at what Table 14 shows **paid**, now that payable is always there.
- Locked workings show it too: it is the portal's own arithmetic on figures already locked, not an edit.

Check: `node scripts/verify-gstr9-table14.mjs`.

## 74. A BU reversal explained once is never asked again, and Help corrects it in one press (31 Dec 2026)

Kunal: "i have explained in duties & taxes but software is not understanding ... Why such kind of unnecessary remarks are coming? Ask 14 help to fix such kind of things".
The entry on Duties & Taxes was saved but not counted, because details that change no figure were blank, and every later step asked again.

- **Counted on the money alone** (`buReversal.ts`, `todo`): the month, 4(B)(1) or 4(A)(5), and the amount. Project, BU date and number, and full or partial were taken off the card
  (Kunal: "no need to enter this basic info"); a row that has them still prints them. Whose ITC is offered on the card and in Help, and holds nothing. POSITION: whose ITC it is, when not chosen, is read as **earlier years** (no row of Table 7). This year's ITC must be chosen, as it goes in 7C.
- **GSTR-9C 12F and 14T** write what the working knows by itself in Tables 13 **and 15** (`t14.autoReason`, `t15Reasons`): the residential-area reversal, this year's ITC reversed on BU, and,
  with a BU entry, the ITC a person has answered on 7J vs books as not claimed and given up (`reasonGivenUp`, a fixed sentence, never AI's words). A person's own words still carry as before (§55).
  Where 7J vs books is itself open, 12F and 14T wait for it and ask nothing.
- **Part explained**: the line gives the amounts still to explain, never "say why the rest differs".
- **Step 14 Help, "Complete the BU correction"** (`bu.fix` in `help.ts`, `buFix` in `helpAnswers.ts`): one item in place of several. It enters the reversal the GSTR-3B points to (or completes
  the entry begun), takes the suspended ITC out of 7H1 where it is taken off twice, and puts the figures of an earlier "Not claimed" reason right for what is left. It says what the person confirms.
  Where no such answer was given, what is left is asked on 7J vs books, once.
- **No looser on ITC**: anything beyond the entry is still a difference and still stops the sign-off.
- Workings locked before 31 Dec 2026, 7:20 PM IST keep Tables 13 and 15 as reviewed (`c9KnownLegacy`).

Check: `node scripts/verify-gstr9-bu-reversal.mjs`.

## 75. Lapsed ITC goes to Table 8E or 8F by itself (31 Dec 2026)

Kunal: "why ITC lapsed not linked to 8E?" The reason "Not claimed, lapsed" stayed on ITC reco, and 8E / 8F had to be typed.

**The form**: Table 8 compares GSTR-2B (8A) with the return, not the books. 8E is ITC in 8A not availed in GSTR-3B, 8F the part not availed because it was ineligible; "ideally, if 8D is positive,
the sum of 8E and 8F shall be equal to 8D", and 8D may be negative. `src/lib/gstr9/table8Lapsed.ts`:

- **Per tax head**, the lapsed ITC of ITC reco fills 8E as far as 8D (8A less 8B less 8C) still holds it, and 8K follows. **8F** instead when the reason's words say it is ineligible, blocked or s.17(5).
- **POSITION**: 8D is the test of "in 8A and not claimed"; bills are not matched one by one. A lapse 8D has no room for is not in GSTR-2B, or was claimed and reversed, so it is in 8B and
  Table 7 already and 8E would count it twice. It stays out and the row says so in one line. If another bill claimed outside 8A hides it, the figure is typed.
- **A typed figure stays**, a typed nil too (`gstr9.t8Typed`); "Use the lapsed ITC in 8E" on ITC reco › Tables 8, 12 & 13 takes it off. A row left at nil before this counts as not typed.
- **Not asked again**: 8D reads the reason of ITC reco (§67).
- **Locked or verified before** `T8_LAPSED_FROM`: 8E and 8F stay as checked, and the row says what would come once the working is reopened.
- **8D below nil because of last year's ITC**: when the reason on 8D says so and Table 6A1 is nil, that ITC is still in 6(B) and so in 8B. The step points it out with a link to the last year effect
  (Duties & Taxes › Input), which closes 8D. A pointer, never a stop, and nothing is entered by itself.
- Paper C2 shows the lapsed ITC, the part in 8E / 8F and the same words; the form tables carry the figures. The phone uses the same rows.

Check: `node scripts/verify-gstr9-table8-lapsed.mjs`.

## 76. Import of goods never sits in Table 8C (Kunal, 31 Dec 2026)

Kunal, on a filed GSTR-9: "this should have been not reported here. pertains to import". 8C not typed was the whole of Table 13, and the exception for imports was only a note beside it.

**The form** (N/N 13/2025-CT): Table 13 is all the ITC of the year availed in the next one, imports included. 8C is that ITC "other than imports and inward supplies liable to reverse charge", services from SEZ
included. Import IGST availed next year is 8H1, and "out of 8G". `src/lib/gstr9/table8Imports.ts`:

- **8C not typed = Table 13 less 8H1**, on IGST and cess, never pushed below nil by it. 8G not typed stays 8H + 8H1. Table 13 stays whole, so GSTR-9C 12C does not move. RCM paid next year is in neither (§33).
- **Asked, never guessed**: when Table 13 holds IGST or cess and the working shows import of goods (a ledger under Imported goods, a customs / import / bill of entry ledger with IGST, or a remark that says so), ITC reco ›
  Tables 8, 12 & 13 asks how much of it is import: all, none, or a part. Until then the line `itc.t13import` is open; no remark closes it, and it stops Mark prepared, Verify and Lock like the other ITC lines (§34).
- **None** is kept with the IGST and cess it was said for (`gstr9.t8NoImport`), so it is asked again when Table 13 moves. With no sign of imports nothing is asked, but the card is there.
- **8C typed** stays. If 8C and 8H1 together are more than Table 13, or 8H1 alone is, the line opens: the same ITC is counted twice.
- **Verified or locked before** `T8_IMPORT_FROM`: not held; the step and GSTR-9 Table 8 point it out, to be corrected first if GSTR-9 is not filed. A filed GSTR-9 cannot be revised.
- Step 14 Help offers "all" and "none", never picking one by itself. Paper C2, the Table 8 working and the form tables carry it; the phone asks the same.

Check: `node scripts/verify-gstr9-8c-imports.mjs`.

## 77. Every amount in the row its wording asks for (31 Dec 2026)

The rows of Tables 5, 6 and 7 were checked against the FY 2025-26 form and GSTN's FAQ of 17 Dec 2025, not against the firm's sheet. The
sheet, and the app after it, used rows whose wording excludes the amount. `src/lib/gstr9/rightRows.ts` is the one place; it moves
amounts between rows only, so 6(I), 6(O), 7(I), 7(J) and every tax payable are the same before and after.

| Row | Rule | What the app does |
|---|---|---|
| 7A | ITC reversed as the supplier was not paid in 180 days, Rule 37 (FAQ 7) | The 180-day column of Duties & Taxes goes to 7A by itself, the rest to 7H1. What the GSTR-3B had already left out of 4A comes off 7H1 first. A figure typed in 7A adds to it. |
| 6E | Import of goods claimed in 4(A)(1) of the year's GSTR-3Bs; claimed next year it is 8H1 (FAQ 19) | 6E is never above 4(A)(1) once every GSTR-3B with ITC is read, else the tagged ledgers less 8H1. The rest falls in 6B by the balance. 4(A)(1) above the tags is pointed out, never filled. 8H follows 6E. |
| 6F | Import of services, 4(A)(2) | IGST and cess of 4(A)(2) that no expense is set to come out of 6C (then 6D) into 6F. |
| 6D | RCM on registered suppliers' bills | GSTR-2B lists only those (`itcavl.revsup`): what 6D does not hold is pointed out. A person sets the expense. |
| 6H | Same-year reclaims, and Rule 37 / 37A ones of any year; other earlier-year reversals are 6A1 (FAQ 8, 9) | Reclaims above what the books had reversed by that month are pointed out on Duties & Taxes. |
| 5A, 5B | Exports and SEZ without tax | A Part B ledger under Non-GST whose name says export or SEZ is pointed out with one press to set it. |

- GSTR-2B reverse charge above all the RCM paid in 3.1(d) is pointed out on the RCM step (`rows.unpaid`): possible unpaid tax. It stops nothing.
- A working locked before `ROWS_FROM` and filed keeps the rows it was filed with (`ctx.rowsLegacy`): a filed GSTR-9 cannot be revised.
  One locked before and not filed yet is corrected too (the firm's decision, 31 Dec 2026, `LOCKED_KEEPS_ROWS` = false); while its filing is not read it stays as it was.
- One wording for steps, phone and papers: `rowMessages`. Sources read by `rightRowsLoad.ts` (JSON paths only), again on every pull.
- The carried-over position "180-day reversals in 7H, as the sheet" is replaced by this section.
- **Table 17's tax** (31 Dec 2026): the check of §15 ties the taxable value only, so a row whose tax was left out passed. `hsnTaxGaps` (`hsnCheck.ts`)
  compares each head with 4N less 4G and 4G1, plus Table 10 less Table 11, and says the difference on the GSTR-9 step, the phone, Help and paper D1A. A warning,
  never a stop: an amendment of tax alone has no HSN row. Help offers the portal's rows only where they match on value and tax. Run `node --experimental-strip-types scripts/verify-gstr9-hsn-check.mjs`.
- Run `node scripts/verify-gstr9-right-rows.mjs`.

## 78. RCM whose ITC was never claimed is not in Table 6, and a remark's background total is not added (31 Dec 2026)

- **6C / 6D** hold ITC availed. §39 reads the ITC on RCM from what 3.1(d) paid, which is right for the books, but a GSTR-3B can pay RCM and
  claim none of it. 6C then held ITC never availed and 6B, the balancing row, went below nil by the same amount, and 8B and 8D with it.
  `rcmNotClaimed` (`rightRows.ts`) takes it out of 6C / 6D only on plain evidence: every GSTR-3B with ITC was read, 4(A)(3) holds less than
  the RCM, and the RCM alone is more than all the ITC availed in the year, so it cannot sit in 4(A)(5) either.
  6O, 7J and the books comparison do not move: the ITC still shows as less claimed on ITC reco. Said once on the RCM step (`rows.6Cnever`). `ctx.rowsLegacy` keeps the old rows.
- **Remark tally** (§37): "Total ITC was A. Out of the above, B was reversed" came to A + B. The figures before "out of the above", "of which"
  and the like are the whole the next ones are part of (`figuresIn`): never added, still matched when the whole is the difference.
- Run `node scripts/verify-gstr9-right-rows.mjs` and `node scripts/verify-gstr9-remark-tally.mjs`.

## 79. The Rule 42 / 43 reversal by turnover asks no reason by itself (Kunal, 31 Dec 2026)

Once a Rule 42 reversal reached 7C, 7J fell below the books by it, and 7J vs books, GSTR-9C 12F and 14T asked what had happened. No reason on
the list said "reversed in GSTR-9 Table 7", so the only one that closed was "Not claimed, lapsed", which was wrong. §48 (carpet area) and §69 (BU) had the same gap closed already.

- **`w.itc.r42InBooks`** = 7C + 7D of the turnover method (computed or typed by the firm, §72). It comes off the books' ITC before 7J is compared
  (ITC reco, Annexure-2 A7, plain view, papers, phone). A builder's own reversals are not in it.
- Only what is left is asked. ITC claimed above the books now shows even where the reversal used to hide it.
- **GSTR-9C 12A stays before the reversal**, so 12F and 14T show it by the form's design and the working writes that part of Tables 13 and 15 (`reasonRule42Books`), as it does for
  12B, the carpet area and a BU. A person's own remark answers the rest. With 12A typed over nothing is written: the typed figure may already be after the reversal.
- What is still to pay stays in Payables, with interest. A typed final below the computed one is still pointed out (§72).
- **RCM of one month never claimed** (§78 extended): where 6B input services is below nil and the rest of 4(A) is no more than the purchases' own ITC in the books, the whole
  unclaimed part of the RCM leaves 6C / 6D on every head this holds for. 6O and 7J do not move.
- No working was locked or verified with such a reversal when this came in, so there is no older rule to keep.

Check: `node scripts/verify-gstr9-r42-books.mjs` and `node scripts/verify-gstr9-right-rows.mjs`.

## 80. Last year's ITC given back is not last year's ITC claimed (31 Dec 2026)

- Table 6A1 and Last Year Effect hold both sides. A plus is ITC of last year claimed in this year's GSTR-3Bs. A minus is last year's excess ITC
  **given back** through a minus in 4(A)(5). The ITC summary, Help's ready words, the facts and rules the AI table and the remark reader get, the
  phone and the papers named both "claimed", so a reversal could be remarked as ITC taken.
- `lastYearItc.ts` is the one wording (`lastYearLabel`, `lastYearWords`), head by head; the reason `prev6a1` is now "Previous FY ITC claimed or
  given back (6A1)". Words only: no figure, check or gate moved, and saved remarks stay as they are.
- Whether the portal accepts a minus in 6A1 is not confirmed. GSTN's FAQ 30 says a preceding year's reversal is not deducted from 6A1; it does
  not speak of one netted in 4(A)(5).
- Run `node scripts/verify-gstr9-itc-plain.mjs`.

## 81. Interest u/s 50 the working finds by itself, and who may leave it out (Kunal, 1 Jan 2027)

Until now only Rules 42 / 43 / 86B, the carpet area and write-offs carried interest. Now Payables works it on every line the law charges, from the
filed GSTR-3Bs and both electronic ledgers as pulled (`interestLoad.ts`; engine `autoInterest.ts`, `gstr3bDue.ts`, `ledgerBalance.ts`).

| Line | What it runs on | Ledger balance | Law |
|---|---|---|---|
| `late3bInterest` GSTR-3B filed late | the tax paid **in cash**, due date to filing, less Table 5.1 interest paid in the GSTR-3Bs (oldest first) | what lay in the **cash** ledger from the due date to the filing comes off, at its lowest | s.50(1) proviso, rule 88B(1) |
| `outInterest` output tax or RCM left out of its month's GSTR-3B, paid in a later one or still payable | the **whole** tax | none | rule 88B(2) |
| `cg186Interest` s.18(6) shortfall | the whole amount, from the month of sale | none | s.50(1) |
| `itcInterest` excess ITC | only what was **used**, from the day it was used | from the day IGST + CGST + SGST of the **credit** ledger fell below it (cess left out) | s.50(3), rule 88B(3), Circular 192/04/2023 |

Positions:

- **Kunal asked that both ledgers' balances be counted. The law counts them only as in the table**: no relief for tax a return left out, none for RCM (always cash), and the
  credit ledger only for wrong ITC. The Rule 42 / 43 and carpet months get the same credit ledger test; the Rule 42 year-end true-up runs from 1 April by rule 42(2) itself and does not.
- **A balance not pulled is never assumed.** No cash ledger: the interest is on the whole cash tax, said to be the most it can be. The next GSTR-3B (where the portal collects the interest)
  not pulled: the line waits, since it may have been paid. The credit ledger not pulled, or with a gap in its running balance: interest on excess ITC waits, shown at its most.
  One button on Payables pulls what is missing (never on a phone).
- Due dates carry the extensions of December 2024, September 2025 and March 2026 (`gstr3bDue.ts`). The older Rule 42 / 43 / 86B and carpet lines still use 20 / 22 / 24.
- Default end date 31 December after the year; the date entered on Payables rules (§27). A set-off stops the interest on what it paid, on its own date. A difference of ₹5 or less with
  what the returns paid is the portal's rounding.
- A month's tax is never more than Payables still carries; what no month explains is dated from the March return. RCM closed twice (its own lines and Annexure-1's income line)
  carries interest once. Interest, late fee or penalty typed in Annexure-3 row 4 carries none.
- Quarterly filers: interest on a monthly PMT-06 paid late is not worked.
- GSTR-9C 11H is the unpaid output side interest while nothing is typed there; 16E as before. A DRC-03 is set off for its interest as well as its tax (one figure for all heads).
- **Locked before `INTEREST_AUTO_FROM`**: the payable keeps its figure, the interest is shown beside it.
- **Left out or amended**: duties `exclude_annual_interest` and `amend_annual_interest` (Firm Admin and GST Manager on day one), with a reason, on any interest line, a waiting one included.
  Kept in `annual_return_interest_overrides` (`20270101120000`), outside the sheets: it stands through every recalculation and pull and after the lock, until a person with the duty
  takes it off. The amount worked out stays beside it. Papers print who and why; a client's copy only why.
- Unpaid interest is a payable like any other: it holds the GSTR-9C JSON until paid, left out or amended.

Check: `node scripts/verify-gstr9-auto-interest.mjs`, database test `test_94f_interest_overrides.sql`.

## 82. The client's books read from Tally (Kunal, 1 Jan 2027; phase 1 of preparing 9/9C from Tally and papers)

Portal data › **Books (Tally)** reads a client's ledgers, entries and narrations for the year from Tally on the same PC. Phase 1 reads and checks only: **no figure of a
working comes from it**.

- **Route.** The GST Keeper Helper (`helper/src/main/tally.ts`, `tallyDesk.ts`) asks Tally at `127.0.0.1:9000` (then 9001, 9002, 9999); the page (`src/lib/gstr9/books/tallyClient.ts`)
  saves each batch under the person's own sign-in and answers "saved" before the next. Tally needs "TallyPrime acts as: Both". Never on a phone (`gst_require_not_phone`).
- **Read only.** The same port accepts entries, so the Helper holds a fixed list of export requests, a page can never pass Tally XML, and `assertReadOnly` refuses anything that is not
  an export. Never add an Import or Execute request.
- **The right client.** `tally_company_match` takes a company holding the client's GSTIN; where Tally holds none, the client's PAN; where it holds neither, the company
  name (Kunal, 1 Jan 2027, `20270102130000`). The same name (`tally_name_key`: Pvt / Private, & / and, M/s, a year or "(from ...)" at the end do not count) needs nothing more; a
  different name, or one two clients share, needs a written reason. Another GSTIN or PAN is always refused. What may be read comes from
  the database by a ticket the paired PC answers (`annual_books_ticket`), never from the page, every line of Tally's answer must carry that company's name, and the open company of that name must still have the matched GUID (`confirmCompany`; two open companies of one name are refused). The name is a field on the record's own line: a real Tally silently leaves a second part of the report out of its answer (1 Jan 2027), which had made every read stop.
- **Whole or not at all.** `annual_books_read_finish` decides: every month in, every entry balancing, and each ledger's opening plus its entries equal to Tally's closing (5 paise).
  Stock-in-Hand and Profit & Loss A/c are left out, as Tally works them out itself. Otherwise the read is "Does not tie" and says which ledger or entry. Only a read that ties may
  feed a draft.
- Cancelled, optional, order, goods-note and memorandum entries change no ledger: left out and counted. A difference in opening balances is the client's own, a note only.
- **Several GSTINs in one company**: the tie is of the whole company; only the client's GSTIN's entries are kept. A sales, purchase, note or journal entry naming none stops it.
- A month Tally cannot answer in time is asked in halves, down to a day. A stopped read goes on within a day from the months it holds. The last two finished reads are kept.
- Duties `match_tally_company` and `read_tally_books` (Firm Admin and GST Manager on day one); client allotment applies. Tables in `20270102100000_annual_books_tally.sql`.
- Paper B8 prints the read, its checks and the trial balance: income, expense, fixed asset and tax ledgers one by one, other groups in total, so no debtor or creditor is named.
- Run against a real TallyPrime on 1 Jan 2027 (366 ledgers, 12 months, every entry balancing, every ledger tying). Tally gives its own Profit & Loss A/c a nil closing balance even when
  entries were posted to it; paper B8 shows what its entries make it (`booksForPaper`), so the total closes at nil.

Check: `node helper/test/tally.test.mjs`, database test `test_94g_annual_books.sql`.

## 83. Supporting papers (Kunal, 1 Jan 2027; phase 2 of preparing 9/9C from Tally and papers)

Portal data › **Papers** (and the same step on the phone, a photo too) keeps any file of the client for the year and says of each: **Read**, **Read in part** (with what was missed)
or **Not read** (with the reason and what to do). **No figure of a working comes from it** yet.

- **Reading** is in the browser (`src/lib/gstr9/papers/readPaper.ts`), with no AI: Excel, CSV, Tally's Excel and XML exports, portal JSON, typed PDF, Word (.docx), text; a ZIP is opened and
  each file listed by itself. Every sheet, page, cell or file left out is named, never skipped silently. Limits: 50 MB a file, 20,000 rows a sheet, 300 pages a PDF.
- **Scans and photos** are kept as Not read, their pages listed. A scan that carries a text layer from a scanner's own text recognition reads as typed: its figures are not proven.
- A password, an old .doc, a damaged file or a raw Tally backup is Not read, with what to do.
- **What it is** is guessed from the paper's first lines, then its name; a person may change it, and says it where nothing was found. A return or challan of another GSTIN is pointed out.
- **Storage** `annual-return-papers` is private: a file opens only through its short link (`doc-open`), which checks the person and the client. Files that could run in a browser are
  stored as plain downloads. The same file twice is refused. Removing takes a paper off the list (by who added it, or the duty `read_tally_books`); the file and the name stay.
- The DRC-03 / GSTR-3B copies (`annual-return-evidence`) were in public storage; they are private since `20270102110000_annual_papers.sql`.
- Paper B9 lists the papers, what each is and what was not read.

Check: `node scripts/verify-annual-papers.mjs`, database test `test_94h_annual_papers.sql`.

## 84. What a GSTR-9C remark may and may not say (Kunal, 1 Jan 2027)

Kunal: "CY ITC claimed in next FY shall never be part of 9C remarks since it is already indicated in 9 & 9c separately in
specific tab. We have to keep restrictions in remarks section also what to enter & what not to enter." One rule behind all of
it: what the form holds in a row of its own is not explained again in the reasons. `src/lib/gstr9/remarkRules.ts`
decides (`checkRemark`, `remarkStop`); every door reads it, and any draft that writes remarks must ask it first.

**Table 15 is the exception** (Kunal, the same day: "tab 14 of 9c remarks can contain remarks of CY ITC claimed in next FY & PY
ITC claimed in CY"). Table 14 has no row for either, so its remark may name this FY's ITC claimed or reversed next FY and last
year's ITC claimed this FY. It may, it need not: see "What the working does instead".

**Not accepted** (Save is off, the line stays open as "Not for a 9C remark", so Mark prepared is refused, and the portal JSON has an error):
- this FY's ITC claimed in the next FY, in Tables 6, 8, 10 and 13: GSTR-9 8C and 13, GSTR-9C 12C;
- this FY's ITC reversed in the next FY's GSTR-3B: GSTR-9 Table 12, netted in 12C. Not when it was paid by DRC-03 or is a Rule 42 / 43 reversal.

**Pointed out only** (a person decides): last year's ITC claimed this year in 13 (12B, whose reason the working writes);
supplies or credit notes declared next FY in 6, 8 or 10 (GSTR-9 Tables 10 / 11); unbilled revenue, foreign exchange, trade
discounts and deemed supplies in 6 or 8 (their own rows); RCM not paid in 13 or 15 (Table 10); ITC in 6 or 8.

"What to write in Table n, and what not to" opens under each box (`REMARK_GUIDE`).

**What the working does instead.** 14T compares GSTR-9 with the books by expense head and has no row for 12C, so ITC claimed next
FY shows there by the form's own design. The part of 14T that is 12C (`reportedIn14`, per head, never more than 12C) is not asked for and
only the rest is; a remark on it may still be written (`explained.mayWrite`), is filed in Table 15 as typed, tallies with it, and stays
until 14T itself is nil. 12F likewise for ITC suspended this year and claimed next year, which is in 12C but never was in 12A
(`reportedIn12F`; it replaces the earlier pointer that asked for it as a Table 13 reason). The line says "Reported in 12C"; the
words are on the screen and in the working papers, never in Table 13 or 15. So Table 15 may be blank while 14T is not nil: the
government's utility does not stop on that, and the JSON tab says it is on purpose.

**Doors.** The Table boxes, the difference line, Help, a shared remark and its offers, a twin line (the same words on a GSTR-9 line
stay there and do not go to GSTR-9C), the exports (a remark that may not stand is marked) and the phone. GSTR-9's own lines are not
restricted: "claimed next FY, Table 13" is the right answer there.

**Which workings.** One locked before `C9_REMARK_FROM` is not opened again, but its JSON waits until the remark is corrected (the
duty to edit reasons after the sign-off).

Words are read by rules, no AI: a time in the next FY tied to the nearest verb, negation respected ("not claimed"). "Claimed in
April" with no year is not stopped, since it may be this FY's April. Checks: `node scripts/verify-gstr9c-remark-rules.mjs`.

## 85. Prepare 9/9C from Tally (Kunal, 1 Jan 2027; phase 3)

Portal data › **Prepare 9/9C** (and the same step on the phone) works the year's Tally entries (§82) into Sales, Purchases, Duties & Taxes and RCM. The engine computes the rest, as for typed
figures. A person still answers, reviews, marks prepared, verifies and locks; **no GSTR-9C remark is written**, and nothing is filed.

- **Switch** `annual_draft_from_tally` (Settings › Controls, can be set for one client), **test** by default: the draft is only compared with the working, ledger by ledger and month by month,
  and the database refuses to write it. Staff get it only after the firm accepts the test on finished clients.
- **Blanks only** (`src/lib/gstr9/books/apply.ts`). A typed figure stays and Tally's is listed beside it. A list already typed by totals, or under names Tally has no ledger for, takes no row: the
  same money would be counted twice. A run changes only what an earlier run wrote and nobody touched; a row a person took out stays out. **Undo** takes out the draft and leaves people's figures.
- **Arithmetic by rule** (`draft.ts`, `split.ts`): a ledger's rate comes from entries whose tax proves it, or from its name; an entry of several ledgers is split only where the tax settles which
  bore what. Payments, set-offs, late fees and interest are not output tax or ITC.
- **What Tally does not settle is asked** ("Needs you"), never guessed: the nature of income without GST, ITC that section 17(5) may block, the GSTR-9C expense head, an expense reverse charge may
  fall on, reverse charge booked without a rate, GST booked with no bill beside it, the audited total. A suggestion is shown as one and counts only when a person takes it. Answers are kept
  per client (`annual_ledger_choices`) for the next years.
- **AI only on the button, only a suggestion** (`draftAi.ts`, `gst-assistant` modes `books_case`, `paper_total`, through the gate of §54): pressing Prepare asks it about the questions no rule has a
  suggestion for, with up to five entries of each ledger. It may name one of a question's own answers with its reason, never an amount. Only for a client whose consent to AI is recorded
  (`ai_consent_at`); others get the rules alone. Filling in answers does not ask again, and an unchanged question gets the kept answer.
- **The audited total** is offered from a typed audit report or profit and loss account under Papers by rule (`auditedPaper.ts`); a scan is read by AI only when a person presses it. Either way a
  person takes the figure.
- **Written together or not at all** (`annual_draft_apply`, duty `read_tally_books`) through `save_annual_return_doc`, so versions, the freeze after Mark prepared, the lock and the change log
  hold. It needs the latest read, and one that ties. The read a draft stands on is never pruned.
- **Kept or deleted** (`annual_books_retention`, pg_cron daily): 90 days after GSTR-9 and GSTR-9C are both filed (no 9C filed: not before 90 days after 31 December), every Tally entry that touches
  no ledger of the draft is deleted. The trial balance and the entries behind figures stay.
- **Builders** are compared only: advances, unbilled revenue and the BU working are phase 4.
- Paper B10 shows what was filled, the answers, and the figures kept as typed with Tally's beside them.

Check: `node scripts/verify-annual-draft.mjs`, database test `test_94i_annual_draft.sql`.

## 86. One layout for every difference, and reasons that follow the money (Kunal, 1 Jan 2027)

"There are so many things to read, cant we be more clear about each section of entire 9/9c module? … software to be intelligent enough to understand … which comment or remarks can trigger the same comment
or remarks elsewhere." The checks of §37, §55 to §57, §67, §80 and §84 had each put a box of their own under a remark. Their rules stand; they are now read in one place.

**What a person sees** (the remark pop-up, the GSTR-9C reasons tables, the lists, the phone): `src/lib/gstr9/remarkView.ts`, drawn by `src/components/gstr9/remarks/DifferencePanel.tsx`.
- **How much and why**: the difference, a row for each thing that explains it with its amount (a row of the form, a remark on another line, a part of this line's reason), and what is left. CGST and
  SGST are one column while equal. The rows always add up to the difference. ITC lines read "higher" or "lower" than the books, never a minus (§45).
- **One verdict on the remark**, the gravest: not accepted (§84), a blank (§56), nothing written, the difference changed since, a reason that runs the other way (new: "lapsed" on ITC claimed in excess, "DRC-03" on ITC
  claimed short, on 12F and 14T; a stop since §87), figures that do not tally (§37), a rule's note, tallies. The rest opens on a click. Never more than one.
- **Everything else** (how the year's total works, what goes in the table, what is filed) is under "More about this". A section's own description is one line.
A new check on a remark is added to `remarkVerdict`, never as another box.

**Reasons carried through netting** (`carryNetted` in `sharedRemarks.ts`). GSTR-9C 12F is 7J against the books after 12B and 12C, so its amount is rarely that of the line where the reason was given, and §67 could not match it.
Where the reason on ITC reco (7J vs books) or on the year's Duties & Taxes, input, is split into parts, 12F takes the parts the form has no row for (given up, paid back by DRC-03) and leaves out Table 12, Table 13 and last
year's ITC, which 12B / 12C report. 14T, which has no 12C row, may take the whole reason (§84 allows it in Table 15).
- Only when the parts come to the line's own amount on every head within the tolerance, and run the way the words say. Else the line asks.
- The words are made from the reason and amounts a person chose, by rule, no AI, as §74 does; a person's own words are used where they may stand in that table. Words of the assistant are never carried (§52).
- Read, never stored, and never over a person's own words. Where those are stopped, blank or out of date, the reason at the source is offered: "Use this instead".
- Stops are unchanged: an unexplained difference still holds the working.
- A minus in 12B is worded as excess ITC of earlier years given back (§80). A working locked before the rules of §84 keeps the words it was signed with.

**Papers**: D2 shows the same rows under each reasons table, and the list of differences has the column "What explains it".

Check: `node scripts/verify-gstr9-remark-view.mjs`.

## 87. One ITC reason everywhere, and a remark that contradicts it is stopped as it is typed (Kunal, 1 Jan 2027)

"See the remarks of ITC of each section of GSTR-9 & 9C and its working. Everywhere it is different. … it must be prevented while writing this only. … Check all logics of ITC thoroughly again." On the case
he sent, the remark told three matters (claimed in excess and payable, not claimed and lapsed, claimed next FY) but the reason picked held one; the amount payable never reached Payables, and 12F and 14T each
told a version of their own. Nothing compared a remark with its reason.

**Where the reason is given**: ITC as per the working vs books (`itc.books`) and the year's Duties & Taxes, input (`dti.year`). 12F and 14T only show it again.

**What the words say** (`src/lib/gstr9/itcClaims.ts`): each part of a remark that places ITC (lapsed or not claimed, claimed next FY, claimed in excess, paid by DRC-03, last year's) with its heads and
amount. By rule, no AI. Words that place nothing ("Checked with the client") and RCM paid by DRC-03 say nothing here, so they are never questioned.

**What is stopped, in the one verdict of §86** (`itcWordsProblem`, `remarkVerdict`, `wordsWhy`):
- An amount the remark names that the reason does not hold, or holds under another head or the other way. Save stays off while it is typed, and the message says which amount is missing.
- Where the remark tells the whole difference, its own split is offered: "Split it so". Help offers the same in one press (§59) and, for that line, nothing that would drop the amount.
- On 12F and 14T, a remark that gives another reason than the one at the source, or runs the wrong way (lapsed on ITC claimed in excess, DRC-03 on ITC claimed short). "Use this instead" brings the reason already
  given, also where the words are only different and not wrong. The person's words are never replaced by themselves.
- A DRC-03 part whose remark does not name the DRC-03 cannot be saved on these lines either.
- From `ITC_WORDS_FROM`; a working locked before it keeps its remarks as signed (`ctx.itcWordsLegacy`).

**Logic put right with it**
- ITC lapsed and ITC claimed in excess on the same head can be entered together. The check against Table 13 read only the net of the head, so it refused the lapse and staff left the DRC-03 part out (`notClaimed` in
  `bvpRule.ts`).
- **The "Effect on GSTR-9" box** (§10) shows only where Table 10 to 13 does not hold the amount yet, never against the reason picked, and never on a GSTR-9C line, which cannot change GSTR-9. An applied effect still shows,
  with its Undo (`effectToDo`).
- **The next year's working** reads what this year put in Table 10 to 13 from the reason picked too, not only from a pressed effect box (`carriedEffects`); once per amount.
- A figure typed with a point for a comma ("11.222.50") is read as 11,222.50.

No figure of a return is changed by any of this. The papers list these lines under "Reasons still to be written or corrected by a person".

Check: `node scripts/verify-gstr9-itc-words.mjs`, `node scripts/verify-remark-effects.mjs`.

## 88. One portal pull for GSTR-9 / 9C (Kunal, 1 Jan 2027)

Portal data › **Pull everything for 9/9C** replaces the separate pulls: one login brings all that the workings read, in the order of `PULL_ORDER` (`src/lib/gstr9/annualPull.ts`). Every other
pull button of the 9 / 9C steps opens the same window with its item ticked (`AnnualPullButton`). The refund and demand sync in the Table 15 window stays: it is the Notices module's own.

| Item | Periods |
|---|---|
| GSTR-9 system computed with HSN; filed status | This FY; the status of last FY too |
| Last year's filed GSTR-9 (figures, PDF) and GSTR-9C (PDF) | Last FY |
| This year's filed GSTR-9 and PDFs | Only once the working is reviewed and locked (§61) |
| GSTR-3B, cash ledger, credit ledger | March before the FY to now, at most September after the next FY (the span interest needs, §81) |
| GSTR-2B; Table 8A documents | This FY and next April to November; this FY |
| DRC-03, refunds, ITC reversal and re-claim statement, RCM statement | As the portal gives them |
| GSTR-1; GSTR-1A | This FY and next April to November; this FY |

- **It asks once**: what is held, when it was pulled, what it will fetch; then what is missing, everything, or chosen items. "Missing" includes what was not whole, a ledger month read before it
  ended, and data the portal goes on changing (`STALE_DAYS`).
- **Nothing that is not there stops it.** Results: Saved, Skipped: not filed, Skipped: not generated, Not applicable, Failed. **A failure is never called "not filed"**: a period with no word from
  the portal by the end is a failure. A failed item is tried once more after the others (extension 0.21.17, `retry`), then Fetch what is left takes only those. Last year is read *filed only*,
  so an unfiled year is never opened with Prepare Online.
- **Figures go in by themselves** where the cell is blank or holds an earlier portal figure (GSTR-9 tables, GSTR-3B months, Tables 17 / 18, Table 15). A typed figure is kept and listed once. A
  locked, verified or otherwise closed working is not touched: the data is only saved to Reports.
- **Each run is recorded** (`annual_pull_runs`, written only by `annual_pull_run_save`, `20270103100000`): who, when, every item and period, figures filled and kept. The phone shows the last run;
  a pull never starts there.
- Last year's filed PDF is saved where that year was not worked here; a year being worked still waits for its lock (`annual_filed_pull_refusal`).

Checks: `node scripts/verify-annual-pull.mjs`, `extension/test/27-pull-queue.test.mjs`, database test `test_94j_annual_one_pull.sql`. Not yet confirmed on the live portal: last year's
return pages, and how long a whole pull takes.


## 89. Ledger balances on Payables, and two reports (Kunal, 1 Jan 2027)

Payables shows **what lay in the electronic ledgers** that the interest of §81 was worked on:

- For each GSTR-3B filed late: due date, filing date, tax paid in cash, the lowest cash ledger balance from the due date, and how much of the tax therefore carries no interest.
- Where wrong credit was tested: the lowest IGST, CGST and SGST credit balance over those days.
- Both ledgers month by month, March before the FY to now: opening, in, out, closing, when pulled.

`src/lib/gstr9/ledgerMonths.ts` is the one reading of a month, and the law is unchanged: the cash balance relieves only a late GSTR-3B, the credit balance matters only for wrong ITC, and tax left
out of a return and reverse charge get no relief.

| State | Meaning |
|---|---|
| Held | The month's entries follow each other; its closing balance is proved |
| No entries | The month was pulled and nothing moved; the balance stands |
| Entries do not follow | A running balance does not follow from the entry or month before: pull again |
| Not pulled, Pull failed | No figure, and no balance assumed |

- Months pulled whole with no entry after the last one now extend the credit ledger to their end; before, such a client read as "pulled only up to" its last entry.
- **Cash Ledger and Credit Ledger reports** carry the same table as the sheet "Month-wise balance" (preview, Excel, PDF). The working paper E1 carries it too.
- **GSTR-9 as Filed** (`src/lib/gstr9/filedG9Tables.ts`): Tables 4 to 14 of the filed return with the form's row numbers. A row that did not come says "Not read"; an amount under a name not known
  is listed by that name. Table 8 comes from extension 0.21.18; its key names are the offline tool's and not yet seen live.
- **9/9C Data Pull Status**: every item and period of the one pull (§88), its last pull, the pulls made, and the typed figures kept.

Neither new report has its own Pull: Pull everything for 9/9C is the one way. Check: `node scripts/verify-annual-ledgers.mjs`.


## 90. Figures brought from last year, and their freeze (Kunal, 1 Jan 2027)

What last year's GSTR-9 / 9C settles goes into this year's working by itself and is frozen. Portal data › **Last year** lists every figure; rules in `src/lib/gstr9/lastYear.ts` (`lastYearView`), reads in
`lastYearLoad.ts`.

| This year | Last year's return |
|---|---|
| GSTR-9C 5B, opening unbilled revenue | 9C 5H |
| GSTR-9C 5I, opening unadjusted advances | 9C 5C |
| Annexure-4 clauses 8, 10, 11, 12, 13 | GSTR-9 8C, 10, 11, 12, 13 |
| Last Year Effect (6A1, so 9C 12B) | GSTR-9 Table 13 |
| Notice format, Table 14 row | GSTR-9 Table 14, paid |
| Builder's opening advance and unbilled revenue | 9C 5C, 5H: only the first year of the chain |

- **Source**: the return **filed on the portal**. Our own working of last year stands in only when it is locked, and is marked so; the filed figure replaces it once pulled. Where the filed 9C and our locked
  working differ by more than ₹1, nothing is filled: both are shown.
- **The filed 9C has no figures on the portal**, only its PDF. `filed9cPdf.ts` reads the PDF's text in the browser, without AI, and a figure of Table 5 or 12 is used only when the table adds up to the
  form's own total. Another client's or year's PDF, and a draft, are refused.
- **States**: filled and frozen; typed here differs (kept, both shown); to be decided; nil last year; not available, with the reason (not pulled, not filed, exempt). A blank cell, or one within ₹1, is filled.
- **6A1 is filled only if** this FY's GSTR-3Bs of April to November claimed that much (s.16(4)). Otherwise it is asked, and a month not pulled is said. ITC re-claimed under Rule 37 / 37A belongs in 6H and is
  only mentioned. A no-ITC builder gets none.
- **5C and 5H nil with an amount in 5O** is asked: the adjustments were probably clubbed there.
- **Only these figures are frozen**, never the tab. The trigger `annual_return_docs_last_year_freeze` refuses any other value; `annual_return_last_year` is written only by `annual_last_year_fill` and
  `annual_last_year_change` (`20270104100000`). Typing over one needs the duty **Edit figures brought from last year** (`edit_annual_last_year_figures`, ticked for the Firm Admin) and a reason, and is logged.
  Nothing is filled into a working that is marked prepared, verified or locked.
- **Pointers, never filled**: last year's Tables 10 / 11 against Previous FY supplies, 12C against this year's 12B, 5E credit notes, Tables 11 / 16 with no DRC-03 found, and turnover above ₹5 crore (HSN digits).
- **Papers**: B11 Brought from last year, B12 Portal data pulled. **Report**: GSTR-9C as Filed (Tables 5 to 16 and the reasons, from the PDF; it says so where a total is not proved).

Checks: `node scripts/verify-annual-last-year.mjs`, database test `test_94k_annual_last_year.sql`. The reader was checked on two real filed PDFs; the rest are protected by the total check and the ₹1 comparison.
