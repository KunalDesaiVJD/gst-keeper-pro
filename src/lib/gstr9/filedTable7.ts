// Table 7 of the filed GSTR-9, out of what the extension saved (gst_filed_returns, GSTR9_FILED).
//
// A return filed with no ITC reversed comes back from the portal with Table 7 as totals only
// ({tab6o, net_itc_aval}, none of the rows 7A to 7H). Extensions before 0.21.15 did not know that answer for
// Table 7 and kept Table 6 under `table7` instead (both carry a row named `other`), so GSTR-9C 12E / 14S read
// "Table 7 did not come back" however often it was pulled (seen live 30 Dec 2026). The portal's own answer is
// still in the row's `_captures`: it is read from there, so nothing has to be pulled again. Pure; no I/O.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const T6_ROWS = ['supp_non_rchrg', 'supp_rchrg_unreg', 'supp_rchrg_reg', 'iog', 'ios', 'isd', 'itc_clmd'];
const T7_ROWS = ['rule37', 'rule37A', 'rule38', 'rule39', 'rule42', 'rule43', 'sec17', 'revsl_tran1', 'revsl_trans1', 'other'];
const HEADS = ['iamt', 'camt', 'samt', 'csamt'];

/** Table 6's rows, whatever name they were saved under. */
export const isTable6 = (o: unknown): boolean => isObj(o) && T6_ROWS.some((k) => k in o);

/** Table 7 with at least one of its rows 7A to 7H. */
const hasRows = (o: Obj): boolean => T7_ROWS.some((k) => k in o);

/** Table 7 as totals only, 6O and 7J the same: nothing was reversed, so its rows are nil, not unread. */
export const isNilTable7 = (o: unknown): boolean => isObj(o) && !isTable6(o) && !hasRows(o) && isObj(o.tab6o) && isObj(o.net_itc_aval)
  && HEADS.every((h) => Math.abs((Number((o.tab6o as Obj)[h]) || 0) - (Number((o.net_itc_aval as Obj)[h]) || 0)) < 0.005);

const isTable7 = (o: unknown): o is Obj => isObj(o) && !isTable6(o) && (hasRows(o) || isObj(o.net_itc_aval));

function inAnswer(o: unknown, depth = 0): Obj | null {
  if (depth > 6 || !isObj(o)) return null;
  if (isTable7(o)) return o;
  for (const v of Object.values(o)) {
    const hit = inAnswer(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** The filed Table 7, or null when it was not read. `saved` is what stands under `table7`. */
export function filedTable7(summary: unknown, saved: unknown = isObj(summary) ? summary.table7 : null): Obj | null {
  if (isObj(saved) && !isTable6(saved)) return saved;
  if (!isObj(summary) || !Array.isArray(summary._captures)) return null;
  const fp = typeof summary.fp === 'string' ? summary.fp : '';
  for (const c of [...summary._captures].reverse()) {
    if (!isObj(c)) continue;
    // An answer that names another period is another year's return.
    const period = /(?:ret_period|rtn_prd)=(\d{6})/.exec(String(c.url ?? ''))?.[1];
    if (fp && period && period !== fp) continue;
    const hit = inAnswer(c.body);
    if (hit) return hit;
  }
  return null;
}
