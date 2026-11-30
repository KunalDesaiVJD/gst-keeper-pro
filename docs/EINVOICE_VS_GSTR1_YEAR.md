# E-invoices vs filed GSTR-1, full year: positions

The Reports Hub report compares every e-invoice (IRN) of one client and one
FY with the GSTR-1 the client filed, month by month for the whole year. The
engine is `src/lib/einvoiceYear/reco.ts` (pure, no Supabase). Run
`node scripts/verify-einvoice-year.mjs` after any change to it.

**These are engineering positions, written on 30 Nov 2026. The firm has not
signed them off.** Read `docs/GSTR1_EINVOICE_POSITIONS.md` §1 to §3 first:
this report uses the same identity rules and the same tolerance.

## 1. Sources

- **E-invoice side.** Rows of `einvoice_docs` with `source = 'einvoice_excel'`:
  the portal's "Download details from e-invoices (Excel)", one file per GSTR-1
  period. A month counts as imported when an `einvoice_excel` import exists
  for it, or when it holds any record. The records pulled from the GSTR-1
  draft (`portal_gstr1`) are not used here: they show only what is on a
  draft, not every IRN generated.
- **GSTR-1 side.** `gst_filed_returns.full_json` with `return_type = 'GSTR1'`
  for each month: the portal's offline file, or extension 0.19.1's section by
  section read (sections at the top of the JSON, the pull's own record under
  `_gstk`). Both shapes are read by `extractDocs` from
  `src/lib/einvoice/einvoice.ts`. A JSON kept as a string, or wrapped in a
  portal answer's `data`, is read too. A month with no `full_json` counts as
  not pulled.

## 2. Identity and tolerance

- A document is paired only by its exact identity, `exactKey`:
  section, buyer GSTIN, document type (invoice, credit note, debit note) and
  the document number, upper-cased with whitespace collapsed. Separators are
  kept.
- Pairing runs across the whole year. An e-invoice is looked for first in
  its own month's GSTR-1, then in any other month of the year.
- `normDocKey` (number without separators or case) is used only among
  documents left unpaired, to spot "number differs". It never makes a match.
- Figures differ when the gap is more than ₹1 (`EINV_TOLERANCE`). ₹1.00 is
  rounding; ₹1.01 is a difference. Figures compared: taxable value, IGST,
  CGST, SGST, cess and document value.
- Details compared, each only when both sides give a value: document date,
  place of supply, reverse charge, invoice type (export type for exports,
  read as WPAY or WOPAY whatever the wording) and e-commerce GSTIN.

## 3. Statuses

| Status | When | Reason given | Action given |
|---|---|---|---|
| Matched | Same month, figures within ₹1, details the same. | Reported in the same month with the e-invoice's figures. | Nothing to do (or check a later amendment, when one is found). |
| Value differs | Paired, and a figure differs by more than ₹1, in any month. A different month is listed in the differences too. | GSTR-1 holds other figures than the e-invoice. | Find which is right; correct short tax through Table 9A / 9C and GSTR-3B with interest; a wrong e-invoice is corrected by a note. |
| Details differ | Same month, figures agree, but date, place of supply, reverse charge, type or e-commerce GSTIN differ. | Reported with details unlike the e-invoice. | Amend where the detail changes tax or the buyer's credit; note the rest on file. |
| Reported in another month | Paired with the same figures, but in another month's GSTR-1. | The month it was reported in; interest under section 50 when reported late. | Check interest and the buyer's credit month. |
| Number differs | No exact pair, but the number matches an unpaired document of the same section, buyer and type except for separators or case. The two are shown as one row. | The portal treats them as two documents, so the IRN is not linked. | Use the e-invoice's exact number; amend where the buyer cannot match the credit. |
| Amended in GSTR-1 | No pair in any month's original tables, but the document is in an amendment table (B2BA, CDNRA, CDNURA, EXPA, B2CLA) of the year, by its revised or its original number. | Only in an amendment of the named month. | Find where it was first reported; check the amended figures. |
| Not in GSTR-1 | An e-invoice with no counterpart anywhere in the year's pulled returns. | The outward supply may not have been reported; the tax is at risk. | Confirm with the client; report and pay with interest, or issue a credit note if the supply did not happen. |
| Auto-population failed | As above, and the Excel says auto-population failed. | The portal's error, and the tax at risk. | Report it by hand and pay, unless the IRN was cancelled. |
| In GSTR-1, no e-invoice | A filed B2B, CDNR, export, or export CDNUR document with no e-invoice in the year. When the filed record itself carries an IRN, the reason says the filed record shows an IRN but the e-invoice details lack it. | Without an IRN the invoice is not valid where e-invoicing applies (rule 48(5)). | Check whether e-invoicing applied; generate the IRN or note why not. |
| E-invoice details not imported | A filed document of a month whose e-invoice Excel was not imported. | Not compared. | Import that month's e-invoice details. |
| GSTR-1 not pulled | An e-invoice with no counterpart, of a month whose filed GSTR-1 was not pulled. | Not compared. | Pull that month's GSTR-1. |
| IRN cancelled, still in GSTR-1 | An IRN cancelled on the IRP whose document (same exact identity, its own month first) is in the year's filed GSTR-1. The filed document is used once, so it is never also "no e-invoice". | Outward tax paid on a cancelled document, or a supply with no valid IRN. | If the supply was cancelled, take it off by a credit note or Table 9A / 9C; if it happened, issue a fresh invoice with a new number and IRN. |
| IRN cancelled, not in GSTR-1 | An IRN cancelled on the IRP whose document is not in the filed GSTR-1. | Left out, as it should be (or: that month's GSTR-1 is not pulled). | None. Listed so nothing is hidden. |

Rows are sorted problems first (`EY_STATUS_ORDER`), then by month, then by
document number. A row is counted under its e-invoice's month, else under
its GSTR-1 month.

## 4. Totals

- Credit notes count negative in every total, and in the row's difference
  (e-invoice minus GSTR-1, signed). A row missing a side has a difference of
  zero.
- The GSTR-1 totals and document count take the e-invoiceable sections only
  (B2B, CDNR, exports, export CDNUR), plus any other filed document an
  e-invoice was paired with. Amendment records are not added to the totals.

## 5. What is not compared

- **B2CS and B2CL.** B2C supplies need no IRN, so a filed B2CS or B2CL
  document never gets a row of its own. A non-export CDNUR note likewise.
- **Cancelled IRNs** (since 30 Nov 2026) are stored with `irn_status`
  'cancelled' (the GSTR-1 page, the Pull and the upload alike; a valid IRN of
  the same document wins over a cancelled one) and get the two statuses
  above, on their own sheet "Cancelled IRNs" and a KPI. They never count in
  the e-invoice totals, the status summary's e-invoice figures or the month's
  e-invoice count; the GSTR-1 page's e-invoice records leave them out
  (`loadEinvoiceRecords`). Months imported before then hold none: re-pull
  them (Pull → Re-pull every month).
- **The filed month's e-invoice Excel.** The "Download details from
  e-invoices (Excel)" button on a GSTR-1 that is already filed has not been
  confirmed working on the live portal. A month whose file cannot be had
  stays "E-invoice details not imported".
- **More than 500 e-invoices in a month.** The portal then prepares a ZIP
  under "E-invoice download history" instead of the Excel. That ZIP must be
  downloaded and uploaded by hand on the report; the Pull does not fetch it.
- Shipping bill details and HSN lines are not compared.
