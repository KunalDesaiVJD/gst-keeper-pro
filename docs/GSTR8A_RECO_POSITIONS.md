# GSTR-8A reports: positions

Three Reports Hub reports, category GSTR-2A / 2B, built per client and
**financial year** (`periodScope: 'fy'`):

| Report id | What it shows |
|---|---|
| `gstr2a-vs-gstr8a-reco` | The year's GSTR-2A against its GSTR-9 Table 8A, document by document, with a reason and an action for every difference |
| `gstr2b-vs-gstr8a-reco` | The year's GSTR-2B against its Table 8A, the same way |
| `gstr8a-vs-gstr2a-vs-gstr2b-reco` | All three side by side, every document's verdict, and the **final ITC available for the FY** |

Code: `src/lib/itcReco/eightA.ts` (reading the 8A file), `fy8a.ts` (the year,
its window and the rebuilt 8A), `reasons8A.ts` (the two pair reports' reasons),
`threeWay.ts` (the three-way verdicts and the judgment), `fyView.ts` (the pair
reports' view), `src/utils/gstr8aReports.ts` (loading, Pull, Upload), view
`src/components/reports/views/ItcThreeWayView.tsx`. Checks:
`node scripts/verify-gstr8a-reco.mjs` (fictional FY, 106 checks) and
`node scripts/verify-itc-reco.mjs`.

**Every position below is engineering judgement, not a firm sign-off.** Treat
them as reversible defaults until the firm confirms them (§7).

## 1. What "GSTR-8A" is here

Table 8A of GSTR-9: the ITC of the year as auto-drafted from suppliers'
GSTR-1 / IFF / GSTR-5 / GSTR-1A. On the portal it is "Table 8A document
details" (Annual Return → GSTR-9 → Download Table 8A document details). It
holds B2B invoices, debit and credit notes and their amendments, ITC
available, not reverse charge. Imports (Table 6E) and ISD (6G) are never in it.
Supplies through an e-commerce operator (ECO) belong to Table 6B, not 6G (elected, 26 Dec 2026).

## 2. Where the 8A comes from

1. **Upload** (the report's *Upload 8A* button): the portal's Excel
   (`.xlsx`/`.xls`) or JSON. The Excel is read with the GSTR-2B reader's
   header-driven column matching (`parseItcWorkbook`, loose mode), sheets
   B2B, B2BA, B2B-CDNR, B2B-CDNRA (and CDNR / CDNRA / CDN / CDNA); JSON with
   the 2B / 2A readers. A file of another GSTIN, or whose documents are dated
   in another FY, is refused. Saved in `gst_filed_returns` as
   `return_type 'GSTR9_8A'`, period `03/<FY end year>`, summary
   `format 'gstk-8a-docs-v1'`, status `Uploaded`. A new upload replaces the
   earlier one. **No migration**: the table and its open RLS already exist.
2. **Pulled** (extension 0.18.0, mode `gstr9_8a_pull`, the report's Pull,
   Meet's decision of 24 Oct 2026 to automate it): a job of its own beside the
   GSTR-9 pull, which it leaves unchanged. It opens the year's GSTR-9 on the
   Annual Return page the way the GSTR-9 pull does (FY, SEARCH,
   PREPARE-ONLINE or VIEW, the NIL question answered No + NEXT), presses
   "Download Table 8A document details" on the GSTR-9 dashboard and saves
   what the portal hands back, as it came (the file from the page's Blob or
   the browser's download, an Excel or a ZIP of them; any JSON with documents
   the page loads), as `GSTR9_8A`, summary `format 'gstk-8a-pull-v1'`, status
   `Pulled`. The app reads it on every build with the Upload reader
   (`src/lib/itcReco/eightAPull.ts`; a ZIP's parts put together, a document
   in two parts once; a file of another GSTIN refused). The portal
   prepares the file in the background (seen live 25 Oct 2026): from 0.18.1
   the job stays on that client and year, waits, and opens the GSTR-9 and
   presses the button again every minute (0.18.2; every 4 minutes in 0.18.1) until the file comes, for up to
   an hour. Seen live the same day, the press hands the portal's ZIP
   (`<GSTIN>_R9_8A_1.zip`) straight to the browser: from 0.18.3 the
   extension records that download and, once Chrome has saved it, reads it
   back from the disk (an offscreen page; "Allow access to file URLs" must be
   on), waiting for it rather than pressing again. When the portal answers in words instead, the status says so:
   `REQUESTED: …` (still not ready after an hour, Pull again), `NO DATA: …` (saved as an empty 8A), `PULL FAILED: …`
   (with what the page showed); a failed pull writes the status only, so an
   8A saved earlier still counts. A pull replaces an upload of the same year,
   and an upload replaces a pull.
3. **Rebuilt** while nothing is uploaded or pulled: from the year's 2B (FY 2023-24 on)
   or 2A (earlier): B2B, B2BA, CDNR, CDNRA, ITC available, not reverse charge,
   documents dated in the FY, in the statements of the window (§3). Always
   labelled "the 8A rebuilt from the year's 2B", never as the portal's 8A.
4. The GSTR-9 system total of 8A (`GSTR9_CALC`, pulled by `gstr9_pull`) is
   shown next to the document 8A when it is there, as a check, with the date
   it was pulled. The portal keeps updating Table 8A until the October after
   the year, so a total pulled before the 8A now saved is marked as older,
   and Pull fetches it again (seen live 25 Oct 2026: a total of 22 Oct fell
   short of the 8A file of 25 Oct by ₹2.9 lakh a head).

**The portal's 8A Excel as seen live (25 Oct 2026, `R9_8A_<GSTIN>_1.xlsx`
inside `<GSTIN>_R9_8A_1.zip`):** sheets Notes, Read me, B2B, B2BA, B2B-CDNR,
B2B-CDNRA, ECO, ECOA; a title band of four rows, then two header rows
("Tax amount" and, after the 2B period and ITC availability, "Actual ITC
amount considered for 8A Summary computation"). Its sheets keep their
template's dimension (`A1:V6`) however many rows they hold, so the reader sets
each sheet's range from the cells it really has (`fitRange` in `eightA.ts`);
read without that, every document was dropped. Tax is read from "Tax amount".

**Unverified:** the portal's 8A Excel layout and the way the dashboard's
button hands the file over (straight away, a ZIP, or prepared later) have not
been confirmed live; the reader matches columns by their headers and reports
what it could not read, and the pull records what the page showed.

## 3. The year and its window

- Documents count for the FY they are **dated** in. A document of an earlier
  year that turns up in this year's statements is left out and noted.
- Window: the 2A / 2B of April of the FY to **October** after it (s.16(4),
  the 30 November cut-off; October's 2B is the last one before it). The load
  reads to December to see documents that came too late.
- A 2B is "due" on the 14th of the next month, a 2A on the 12th. A month not
  due yet is "year still open", not "not pulled".
- Amendments replace the original they amend (`collapseDocs`).

## 4. The pair reports' reasons

Built on the 2A vs 2B engine (`matchSources`, `reconcile`), reason catalogue
in `reasons.ts` (the 8A codes), rules in `reasons8A.ts`. For a document only in
2A or 2B the reason says why 8A does not hold it: reverse charge, rejected in
IMS, ITC not available, a Rule 37A reversal, first in a 2B after the window,
not in any 2B, a 2B not pulled, a section the 8A does not read. For one only in
8A: a statement not pulled, or dated before the year, else "no reason found".

## 5. The three-way verdict and the final ITC

Each document is matched across 2B, 8A and 2A (in that order) and given one
verdict, the first that applies:

1. Rule 37A reversal entry in a 2B → **Reverse** (counts, negative)
2. Reverse charge → not counted (ITC once the tax is paid, Table 6C / 6D)
3. Rejected in IMS → not available
4. 2B says ITC not available → not available (time-barred if that is the reason)
5. First in a 2B after October after the year → time-barred
6. Import or ISD in a 2B with ITC → **Eligible outside 8A** (counts)
7. In a 2B of the window with ITC → **Eligible** (counts), at the 2B's figures
8. Only in 8A → to confirm (find it in a 2B)
9. Only in 2A, supplier saved but did not file → not available
10. Only in 2A with a 2B not pulled or not out → to confirm
11. Only in 2A otherwise → not available, not in any 2B

**Final ITC for the FY = A + B + C**: A eligible B2B (8A basis), B imports and
ISD, C less Rule 37A reversals. The 2B is the deciding statement (s.16(2)(aa)),
not the 8A: a document in 8A but in no 2B is never counted until a 2B shows it.
The sheet also prints the totals of each statement, the lines left out, and
"A minus GSTR-8A", whose difference is each document listed as only in 2B or
only in 8A. The judgment is as the statements stand; it is not a reading of
the client's books.

### 5a. The 8A file over GSTR-9's own Table 8A (25 Oct 2026)

The portal's two 8A products can disagree. For TAMNNA-GJ FY 2025-26 the 8A
file (document details) held CGST and SGST ₹22,14,937.94 each, while GSTR-9's
system-computed Table 8A (the GSTR-9 pull, and the Annual Return module) held
₹19,15,164.63. The gap of ₹2,99,773.31 a head was, to the paisa, the 16
documents of the 2B of Oct 2025, each of which the file marks "considered for
8A Summary computation". The firm (Meet, 25 Oct 2026) takes **the 8A file** as
correct. (PR #215 briefly followed GSTR-9's figure; that was reversed.)

So the final ITC follows the 8A file. When a GSTR-9 calculation newer than the
file is pulled and the file is above it by exactly the 8A documents of the
fewest whole 2B months (head by head, within ₹1, one such set only;
`gstr9GapMonths`), those documents are flagged under Also note and the notes
name the months (`nameGstr9Gap` in `threeWay.ts`); no verdict changes. The
Final ITC sheet shows "A minus GSTR-9's Table 8A". A gap no whole month
explains is only stated. A calculation older than the file is shown, its gap
never named.

### 5b. Proof of the final ITC (30 Nov 2026)

Kunal (30 Nov 2026, PBW Bearings FY 2025-26): the table was "not reconciled
properly and even not logically proved". Rebuilt so that every figure is a sum
of the judged documents and is walked to the final ITC (`proofOf`, the
**Proof** sheet, the Proof tab on screen, a "Proof" KPI):

- **Proof 0**: every document of 2A, 2B and 8A is in the comparison once (the
  count read per statement against the count compared) and the verdict lines
  add up to all documents compared.
- **Proof 1**: GSTR-2A total, less each verdict not counted (by name), add or
  less the figure differences (2B figure taken over the 2A), add what is
  counted but not in 2A (2B only, imports and ISD, reversal entries) = final ITC.
- **Proof 2**: every 2B document of the year read, less rejected, ITC not
  available, first in a 2B after October, reversal entries = "2B (ITC
  available)", the KPI figure (checked); less reverse charge, less C2, add C1 =
  final ITC.
- **Proof 3**: GSTR-8A, less what is in 8A but not eligible, figure
  differences, add eligible not in 8A = A.
- **Proof 4**: A + B + C1 + C2 = final ITC.
- **Proof 5** (when GSTR-9 is pulled): GSTR-9's Table 8A less the 8A read = the
  gap, less the documents that explain it (the 8A file's whole 2B months, §5a;
  with a rebuilt 8A, the 2A's B2B documents whose 2B is not read), and what
  remains is named "Not explained by the documents read", never hidden.

Each of Proofs 1 to 4 ends with "Difference (must be nil)", head by head and
in the document count, against the end figure summed independently from the
documents. A walk that does not tie turns the KPI red.

### 5c. Rule 37A on the supplier's GSTR-3B (30 Nov 2026)

C is now two lines. **C1**: the 2B's ITC reversal entries (as before). **C2**:
a document eligible in 2B whose 2A, pulled after 30 September after the year,
shows the supplier's GSTR-3B not filed (`cfs3b = N`): verdict "Reverse (Rule
37A): supplier's GSTR-3B not filed", kept in A and taken off as C2, so A stays
the 8A basis. A 2A pulled before 30 September only flags it (a memo line
under Not in the final ITC, and Also note). Final ITC = A + B − C1 − C2.

### 5d. Sources and last pulls (30 Nov 2026)

The report heads with the last pull date and time (IST) of 2A, 2B, 8A (or why
it is rebuilt, with the last failed attempt) and GSTR-9, and the **Sources and
pulls** sheet lists every month: each statement's state, when it was pulled,
its documents and tax of the year (adding to the statement totals), and for
2B the ITC its documents give against **the 2B's own summary**
(`itcsumm.itcavl`, Part A less `othersup`; `portalItcOf`, `twoBSummaryChecks`).
A month whose documents fall short of its own summary is red, and a KPI "2B
read vs 2B summary" says how many months and how much.

### 5e. A large 2B saved as its summary only (30 Nov 2026)

Seen live (PBW Bearings): the 2B of Jun 2025, Dec 2025, Jan 2026 and Mar 2026
held `fc` (a file count) and no `docdata`: the portal gives a large 2B's
documents in parts. They were read as empty months, so about 5.2 crore of 2A
documents looked unexplained. Now such a month is `summaryOnly` (the file
count): not usable, so counted missing (its 2A documents are To confirm, never
refused), shown as "Summary only: documents not read", asked again by Pull,
and extension 0.19.8 reads each part (`fetch2bParts`; the parameter is not
confirmed live, see the extension changelog). An older extension gets a note
to update.

## 6. Pull

With extension 0.18.0 or later, for a year that has ended (the firm, 25 Oct
2026: "fetch the 8A straight from GSTR-9"):

1. No 8A saved: the 8A document details (`gstr9_8a_pull`) first, then the
   window's 2A and 2B that are missing (`gstr2a2b_pull`), then GSTR-9's
   system figures (`gstr9_pull`).
2. The 8A saved: the missing 2A and 2B, then the system figures when they are
   not pulled or were pulled before the 8A.
3. Nothing missing: the 8A again (the portal updates it until the October
   after the year). The last six months of 2A and 2B are not pulled again.

The 2A and 2B stay in the plan because the reports compare them with the 8A;
the window runs to the October after the year, so a Pull for FY 2025-26 may
fetch 2A / 2B of April to October 2026. One job runs per click.

An older extension, or a year not yet ended, keeps the earlier plan: the
missing 2A and 2B (one type per job before 0.13.0), then the system figures,
then the last six months again, with a note to update or upload.

## 7. Open questions for the firm

1. Is the 2B the deciding statement for the final ITC, or should 8A or the
   books decide when they differ?
2. Should a document in 8A but in no pulled 2B be counted?
3. Is the October cut-off right for every year (the s.16(4) date has moved
   in the past)?
4. (Answered 24 Oct 2026: yes, extension 0.18.0 pulls it.)
