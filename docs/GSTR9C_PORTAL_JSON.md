# GSTR-9C portal JSON (offline utility v2.9, FY 2025-26)

The Annual Return's GSTR-9C step has a **Portal JSON** tab (and the Export
menu a *GSTR-9C JSON — portal upload* item) that writes the same file the
government's `GSTR_9C_Offline_Utility.xlsm` writes with "Generate JSON File to
upload", with the same checks. Code: `src/lib/gstr9/gstr9cJson.ts`; screen:
`src/components/gstr9/gstr9c/PortalJsonPart.tsx`; checks:
`node scripts/verify-gstr9c-json.mjs`.

Everything below was read from the utility's VBA (Export_JSON_Module,
Validate_Functions, Variable_Initialize, Common_Module, Sheet3) and its sheets
(Home, PT II (5) … PT V, Master, Read Me FY 25-26 onwards) on 23 Nov 2026. The
utility was opened as data only; none of its macros were run.

## 1. What v2.9 changed

Release notes: FY 2025-26 added to the dropdown, and "computation logic for
Table 7F modified". 7F is a typed cell in the utility; its help text now reads
*Table (4N − 4G − 4G1 + (10 − 11)) of GSTR-9*, which is what the engine's 7F
default already is (`t7Default.F`). The FY 2025-26 sheets differ from FY
2024-25 only in labels (Table 14 head names, Part V "Other (Pl. specify)").
The JSON is the same for FY 2024-25 and FY 2025-26.

## 2. The JSON

```
{"gstr9cdata":{"audited_data":{
  gstin, fp ("0320" + last two digits of the FY, e.g. 032026), act_name,
  table5 {turnovr … unrec_turnovr}, table6? {rsn:[{number:"RSN1",desc}]},
  table7 {annul_turn_adj, othr_turnovr, zero_sup, rev_sup, rev_sup_ecom? (only when 7D1 is not nil), tax_turn_adj, tax_turn_annul, unrec_tax_turn}, table8?,
  table9 {rate?[{tax_val,cgst,sgst,igst,cess,desc}], oth_ecom?, inter?, late_fee?, pen?, oth?, tot_amt_payable (9P), tot_amt_paid (9Q), unrec_amt (9R)}, table10?,
  table11 {rate[10 rows], oth_ecom, inter, late_fee, pen, oth}  (always, zero-filled),
  table12 {itc_avail, itc_book_earl, itc_book_curr, itc_avail_audited, itc_claim, unrec_itc}  (one amount per row: the heads summed),
  table13?, table14 {items?[{val,itc_amt,itc_avail,desc}], tot_elig_itc, itc_claim, unrec_itc}  (always, nil included), table15?,
  table16 {cgst, sgst, igst, cess, inter, pen},
  add_liab {tax_pay?[{val,igst,cgst,sgst,cess,desc}]}
}}}
```

For FY 2020-21 onwards (`PARTB_RESTRICTED_FY`) there is no `isauditor`, no
`certificate` and no `audited_sign`: the statement is self-certified, and Part V's
place / signatory / address are not in the JSON (the Verification tab still keeps
them for the papers). Codes (`desc`) are the Master sheet's: Table 9 uses
`"0.10"`, Tables 11 and Part V `"0.1"`; 9K2 / 11G2 are `oth_ecom` objects (tax
only); Part V G2 is a `tax_pay` row with code `oth_ecom` and value 0 (its value
cell is closed). Table 14: our A2 (purchases net of suspended ITC) is 14A
`PURCHS`; our P (RCM) and Q (any other expense 2, with the balancing figure) are
the utility's "Any other expense 1 / 2" (`ANEXP1`, `ANEXP2`).

A row is written as the utility writes it: Table 9 rate rows, its L–O lines,
Table 14 items, Part V rows and 7D1 (`rev_sup_ecom`) only when they hold a figure;
Tables 5, 7, 11, 12, 14 (its three totals), 16 always; a reasons table only with a reason.

## 3. Checks (errors stop the file, as in the utility)

| Rule | Where | Check |
|---|---|---|
| EM2 / EM3 | Home | GSTIN present and matching `GSTIN_REGEX_HOME` |
| EM12 / FY | Home | FY in the utility's list; FY before 2024-25 is left to the utility (older layout) |
| EM18 | Home | Name of Act at most 30 characters (`ANAME_REGEX`) |
| AMT13 | every amount | at most 13 digits before the point; negatives allowed everywhere (`Negative_Amt`) |
| EM12 | 5G | turnover April–June 2017 must be nil from FY 2020-21 (the cell is closed) |
| EM1 | 6, 8, 10, 13, 15 | each reason one line, at most 1,000 characters in the utility (the app writes rows of at most 100, see §4); at most 10 rows per table |
| HASH | 6, 8, 10, 13, 15 | `HASH_REGEX` `^[a-zA-Z0-9(),'.+-_&/ ]*$` (note `+-_` is a range, so `: ; = ? @ [ ]` pass and `₹ % " –` don't). *Fix characters in reasons* rewrites them (₹ → "Rs.", % → "percent", dashes and quotes plain) |
| SCHEMA | JSON | the built JSON is checked again, key by key, by a separately written checker (`validateGstr9cPortalJson`): exact keys, numbers with ≤2 decimals, Master codes, RSN numbering, and the formula rows |
| SIZE | JSON | at most 5 MB and 19,000 items (Readme) |

Warnings (the file is still written):

- **ADDLIAB** (warning, ours): Part V differs from Tables 11 and 16, which the working fills from Payables
  (`docs/GSTR9_9C_WORKINGS.md` §30).
- **EM13 / EM14**: tax with a nil taxable value (Tables 9, 11, Part V) or ITC with a
  nil value (Table 14). The utility stops only on a *blank* cell and accepts 0; a
  figure in this app is never blank.
- **TIE**: a total the utility computes by formula (5P, 5R, 7E, 7G, 9P, 9R, 12D, 12F,
  14R, 14T), worked out again from the rounded rows, differs from the working's own
  figure by more than ₹0.05. This is how "the JSON ties up with our 9C forms" is
  checked on every build.
- **REASON**: 5R / 7G / 9R / 12F / 14T above the working's tolerance with no reason in
  the matching table (the utility does not check this; the form asks for reasons).

Amounts are rounded to paise (half away from zero) before they are written, and the
formula rows are computed from the rounded rows, so the JSON is always internally
consistent the way the utility's formulas are.

## 4. Positions

1. **14T is S − R** (the form, and the utility's `H25 = H24 − H23`). The engine's
   `gstr9c.t14.T` and the difference line `gstr9c.14T` were R − S until 23 Nov 2026;
   they now read S − R. A justification recorded against the old sign still stands
   (`legacyFlip` in the engine's difference lines). The firm's own "GSTR 9C" sheet
   replica (`workings.c14.T`, paper C3) keeps R − S, as the workbook does.
2. **Table 14 "Amount of Total ITC"** is the eligible ITC: the working keeps ITC
   availed by expense head only, so `itc_amt` = `itc_avail`.
3. **Table 12** is written as one amount per row, the four heads summed, as the
   utility has a single amount column.
4. **Reasons**: each non-blank line of a reasons box is one reason (RSN1, RSN2 …),
   repeated spaces made one, of up to 1,000 characters (the utility's `char_REGEX`), as typed.
   A longer line is written over several rows split only between sentences (after `.`, `?` or
   `;`; rule REASONSPLIT, a warning); one sentence over 1,000 characters stops the file (EM1),
   never cut mid-phrase. From 30 Nov to 2 Dec 2026 rows were cut at 100 characters between
   words, on the guess that the portal had refused a longer row; §6 shows the refusal had another
   cause, and the cut showed one reason as two on the portal (8A / 8B), so it is undone. More than
   ten rows stops the file (EM1).

## 5. When the utility changes

Download the new utility, extract it into an empty folder, read (do not run) the
macros with `olevba`, and compare `Export_JSON_Module` (keys, which rows are
written), `Validate_Functions` (checks), `Variable_Initialize` (regexes, row ranges,
`PARTB_RESTRICTED_FY`) and the `Master` sheet (codes) with `gstr9cJson.ts`. Then run
`node scripts/verify-gstr9c-json.mjs`.

## Checks against the GSTR-9 (27 Nov 2026)

The portal compares the 9C with the GSTR-9 on upload; the offline utility does not. The app now
refuses the file (rule `G9TIE`) when 5Q differs from the GSTR-9's 5N + 10 − 11, or 9Q, head by
head, from GSTR-9 Table 9 tax payable plus Table 14 differential tax paid (Table 9 paid until 26 Dec
2026; §6 item 8 of `GSTR9_9C_WORKINGS.md`). 5R / 9R are
always Q − P, so they follow. Since 28 Nov 2026 the GSTR-9 here is the one **as filed**, confirmed in
the 5Q / 9Q cells (or "Same as filed"); until both are confirmed the file is refused (`G9FILED`).
Since 10 Dec 2026 5Q, 7F, 9Q, 12E and 14S are read only from the filed GSTR-9 pulled from the
portal (never typed; extension 0.21.2): `annul_turn_decl`, `tax_turn_annul`, `tot_amt_paid`,
`itc_claim` (Table 12) and Table 14's `itc_claim` carry the pulled figures, and the file is refused
(`G9FILED`) until they are pulled. See item 8 of §6 in `GSTR9_9C_WORKINGS.md`.

## 6. Uploaded straight to the portal (2 Dec 2026)

On 30 Nov 2026 the portal refused our file for Elenza Arista (FY 2025-26) with RT-SCVU101
("JSON is not valid"). Kunal imported the same file into the offline utility v2.9, generated it
again and uploaded that: the portal took it, and its PDF matched ours. The two files carry the same
figures to the paisa, the same reasons (rows split at 100 characters) and the same codes; they
differ in two places only:

1. **`table7.rev_sup_ecom`**: ours wrote `0`; the utility leaves the key out at nil. It is now
   written only when 7D1 holds a figure, and that build warns (rule `D1`) that no file with 7D1 has
   been seen on the portal yet: if the portal refuses it, take the file through the utility.
2. **`table14`**: ours left it out when Table 14 had no figure; the utility writes
   `tot_elig_itc`, `itc_claim` and `unrec_itc` at 0 even with no expense row. It is now always
   written, and the schema check requires it.

Whitespace does not matter (the utility writes indented JSON with CRLF, ours is compact; neither has
a byte-order mark). There is no hash, checksum or wrapper: the portal's "Prepare offline → Upload"
takes the same `{"gstr9cdata":{"audited_data":…}}` file the utility writes. The utility's accepted
file is kept in `scripts/verify-gstr9c-json.mjs` (section 9, GSTIN replaced) and must keep passing
`validateGstr9cPortalJson`, with the builder writing its keys in its order.

Read again in the utility's macros (2 Dec 2026): `Write_Table14` always writes the three totals
(they are formula cells), and the JSON library (`JsonConverter`, VBA-JSON) leaves out any key whose
cell is blank. `Import_JSON_Module` fills 7D1 only `If rev_sup_ecom Then`, so a nil 7D1 stays blank
and its key is not written; a 7D1 with a figure is written. The accepted file also carries paise in
5Q, 7B, 7E and 7G (`.34` / `.66`), so paise were not the cause either.

So the cause of RT-SCVU101 was one or both of these two keys. The 100-character reason split was
not needed, and as it showed one reason as two rows on the portal it was undone on 2 Dec 2026 (§4).
