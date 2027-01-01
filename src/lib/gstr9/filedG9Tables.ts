// The filed GSTR-9 as the portal gave it (gst_filed_returns, GSTR9_FILED), row by row with the form's own row numbers
// (docs/GSTR9_9C_WORKINGS.md §89). Nothing is worked out: a table or row the pull did not bring says "Not read", a
// table the portal answered "no records" for is nil, and an amount under a name not known here is listed by that
// name. Key names of Tables 4 to 7, 9, 10 and 14 were read from live pulls; Table 8's are the offline tool's. Pure.
import { filedTable7, isNilTable7 } from './filedTable7';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const n = (v: unknown): number => { const x = Number(typeof v === 'string' ? v.replace(/,/g, '') : v); return Number.isFinite(x) ? x : 0; };

export type G9Cell = number | 'Not read' | '';
export interface G9Line { no: string; label: string; value: G9Cell; igst: G9Cell; cgst: G9Cell; sgst: G9Cell; cess: G9Cell; kind?: 'total' }
export interface G9Section { table: string; title: string; state: 'read' | 'nil' | 'not_read'; lines: G9Line[] }
export interface G9PaidLine { table: string; head: string; payable: G9Cell; cash: G9Cell; itcIgst: G9Cell; itcCgst: G9Cell; itcSgst: G9Cell; itcCess: G9Cell; paid: G9Cell }

/** [row number, words, names the portal uses, total row] */
type Row = [string, string, string[], ('total' | 'optional')?];
const T4: Row[] = [
  ['4A', 'Supplies to unregistered persons (B2C)', ['b2c']], ['4B', 'Supplies to registered persons (B2B)', ['b2b']],
  ['4C', 'Zero rated supply (export) on payment of tax', ['exp']], ['4D', 'Supply to SEZ on payment of tax', ['sez']],
  ['4E', 'Deemed exports', ['deemed']], ['4F', 'Advances on which tax is paid, invoice not issued', ['at']],
  ['4G', 'Inward supplies on which tax is paid on reverse charge', ['rchrg']], ['4G1', 'Supplies under section 9(5), e-commerce operator', ['ecom', 'ecom_9_5']],
  ['4H', 'Sub total (A to G1)', ['sub_totalAG1'], 'total'],
  ['4I', 'Credit notes', ['cr_nt']], ['4J', 'Debit notes', ['dr_nt', 'db_nt']], ['4K', 'Supplies declared through amendments (+)', ['amd_pos']],
  ['4L', 'Supplies reduced through amendments (-)', ['amd_neg']], ['4M', 'Sub total (I to L)', ['sub_totalIL'], 'total'],
  ['4N', 'Supplies and advances on which tax is to be paid (H + M)', ['sup_adv'], 'total'],
];
const T5: Row[] = [
  ['5A', 'Zero rated supply (export) without payment of tax', ['zero_rtd']], ['5B', 'Supply to SEZ without payment of tax', ['sez']],
  ['5C', 'Supplies on which the recipient pays tax on reverse charge', ['rchrg']], ['5C1', 'Supplies on which the e-commerce operator pays tax', ['ecom_14']],
  ['5D', 'Exempted', ['exmt']], ['5E', 'Nil rated', ['nil']], ['5F', 'Non-GST supply', ['non_gst']], ['5G', 'Sub total (A to F)', ['sub_totalAF'], 'total'],
  ['5H', 'Credit notes', ['cr_nt']], ['5I', 'Debit notes', ['dr_nt', 'db_nt']], ['5J', 'Supplies declared through amendments (+)', ['amd_pos']],
  ['5K', 'Supplies reduced through amendments (-)', ['amd_neg']], ['5L', 'Sub total (H to K)', ['sub_totalHK'], 'total'],
  ['5M', 'Turnover on which tax is not to be paid (G + L)', ['tover_tax_np'], 'total'], ['5N', 'Total turnover (4N + 5M - 4G - 4G1)', ['total_tover'], 'total'],
];
const T6: Row[] = [
  ['6A', 'ITC availed through GSTR-3B (Table 4A)', ['itc_3b']], ['6A1', 'ITC of the preceding year availed this year', ['itc_otr']], ['6A2', 'Net ITC of this year (A - A1)', ['itc_net'], 'total'],
  ['6B', 'Inward supplies other than imports and reverse charge', ['supp_non_rchrg']], ['6C', 'Reverse charge, from unregistered persons', ['supp_rchrg_unreg']],
  ['6D', 'Reverse charge, from registered persons', ['supp_rchrg_reg']], ['6E', 'Import of goods (including SEZ)', ['iog']], ['6F', 'Import of services', ['ios']],
  ['6G', 'ITC received from ISD', ['isd']], ['6H', 'ITC re-claimed', ['itc_clmd']], ['6I', 'Sub total (B to H)', ['sub_totalBH'], 'total'], ['6J', 'Difference (I - A2)', ['difference'], 'total'],
  ['6K', 'Transition credit, TRAN-1', ['tran1']], ['6L', 'Transition credit, TRAN-2', ['tran2']], ['6M', 'Any other ITC availed', ['other']],
  ['6N', 'Sub total (K to M)', ['sub_totalKM'], 'total'], ['6O', 'Total ITC availed (I + N)', ['total_itc_availed'], 'total'],
];
const T7: Row[] = [
  ['7A', 'Rule 37', ['rule37']], ['7A1', 'Rule 37A', ['rule37A'], 'optional'], ['7A2', 'Rule 38', ['rule38'], 'optional'], ['7B', 'Rule 39', ['rule39']], ['7C', 'Rule 42', ['rule42']],
  ['7D', 'Rule 43', ['rule43']], ['7E', 'Section 17(5)', ['sec17']], ['7F', 'Reversal of TRAN-1 credit', ['revsl_tran1']], ['7G', 'Reversal of TRAN-2 credit', ['revsl_tran2']],
  ['7H', 'Other reversals', ['other']], ['7I', 'Total ITC reversed (A to H)', ['tot_itc_revd'], 'total'], ['7J', 'Net ITC available for utilisation (6O - 7I)', ['net_itc_aval'], 'total'],
];
const T8: Row[] = [
  ['8A', 'ITC as per GSTR-2B (GSTR-2A before FY 2023-24)', ['itc_2b', 'itc_2a']], ['8B', 'ITC as per 6B', ['itc_tot']], ['8C', 'ITC of this year availed next year', ['itc_inwd_supp']],
  ['8D', 'Difference (A - B - C)', ['differenceABC'], 'total'], ['8E', 'ITC available but not availed', ['itc_nt_availd']], ['8F', 'ITC available but ineligible', ['itc_nt_eleg']],
  ['8G', 'IGST paid on import of goods', ['iog_taxpaid']], ['8H', 'IGST credit availed on import of goods', ['iog_itc_availd']], ['8I', 'Difference (G - H)', ['differenceGH', 'difference'], 'total'],
  ['8J', 'ITC available on import but not availed', ['iog_itc_ntaviled']], ['8K', 'Total ITC to lapse (E + F + J)', ['tot_itc_lapsed'], 'total'],
];
const T10: Row[] = [
  ['10', 'Supplies and tax added by amendments, next year', ['dbn_amd', 'amd_pos']], ['11', 'Supplies and tax reduced by amendments, next year', ['cdn_amd', 'amd_neg']],
  ['12', 'ITC of this year reversed next year', ['itc_rvsl']], ['13', 'ITC of this year availed next year', ['itc_availd']], ['', 'Total turnover (5N + 10 - 11)', ['total_turnover'], 'total'],
];
/** What is not an amount of the table, or another table's figure repeated on it. */
const SKIP = new Set(['chksum', 'status', 'editable', 'ref_Id', 'flag', 'tab4n', 'tab4g', 'tab4g1', 'tab5m', 'tab6o', 'tab6b']);
const TYPE: Record<string, string> = { ip: 'inputs', cg: 'capital goods', is: 'input services' };
const AMOUNTS = ['txval', 'iamt', 'camt', 'samt', 'csamt'];
const hasAmount = (o: unknown): o is Obj => isObj(o) && AMOUNTS.some((k) => k in o);

const line = (no: string, label: string, o: Obj | null, withValue: boolean, total: boolean, miss: G9Cell = 'Not read'): G9Line => ({
  no, label, value: !withValue ? '' : o ? ('txval' in o ? n(o.txval) : '') : miss,
  igst: o ? n(o.iamt) : miss, cgst: o ? n(o.camt) : miss, sgst: o ? n(o.samt) : miss, cess: o ? n(o.csamt) : miss, ...(total ? { kind: 'total' as const } : {}),
});

function readRows(t: Obj | null, rows: Row[], withValue: boolean, miss: G9Cell): G9Line[] {
  const used = new Set<string>();
  const out = rows.flatMap(([no, label, names, kind]): G9Line[] => {
    const key = names.find((k) => t && k in t);
    if (key) used.add(key);
    const v = key ? t![key] : undefined;
    if (Array.isArray(v)) {
      const parts = v.filter(hasAmount);
      if (!parts.length) return [line(no, label, {}, withValue, false)];
      return parts.map((p) => {
        const what = TYPE[String(p.itc_typ ?? p.typ ?? '').toLowerCase()] ?? (typeof p.desc === 'string' ? p.desc.trim() : '');
        return line(no, what ? `${label}: ${what}` : label, p, withValue, false);
      });
    }
    if (hasAmount(v)) return [line(no, label, v, withValue, kind === 'total')];
    // A row an earlier year's form did not have is left out, not called unread.
    return kind === 'optional' && t ? [] : [line(no, label, null, withValue, kind === 'total', miss)];
  });
  Object.entries(t ?? {}).forEach(([k, v]) => {
    if (used.has(k) || SKIP.has(k)) return;
    (Array.isArray(v) ? v : [v]).filter(hasAmount).forEach((o) => out.push(line('', `As the portal names it: ${k}`, o, withValue, false)));
  });
  return out;
}

/** Tables 4 to 8 and 10 to 13 as filed. */
export function filedG9Sections(summary: unknown): G9Section[] {
  const s = isObj(summary) ? summary : {};
  const secs = isObj(s.g9cSections) ? s.g9cSections : {};
  const read = isObj(secs._read) ? secs._read : {};
  const sec = (key: string): { t: Obj | null; nil: boolean } => {
    const r = isObj(read[key]) ? (read[key] as Obj) : null;
    if (isObj(secs[key])) return { t: secs[key] as Obj, nil: false };
    return { t: null, nil: r?.state === 'none' };
  };
  const make = (table: string, title: string, rows: Row[], withValue: boolean, got: { t: Obj | null; nil: boolean }): G9Section => {
    const known = !!got.t && rows.some(([, , names]) => names.some((k) => k in got.t!));
    const state = got.nil ? 'nil' : known ? 'read' : 'not_read';
    return { table, title, state, lines: state === 'nil' ? readRows(null, rows, withValue, 0) : state === 'read' ? readRows(got.t, rows, withValue, 'Not read') : [] };
  };
  const t7 = filedTable7(s);
  const t7Nil = isNilTable7(t7);
  const seven = make('7', 'ITC reversed and ineligible ITC', T7, false, { t: t7, nil: false });
  // Nothing reversed: the portal gives Table 7 as totals alone, so its rows are nil, not unread.
  if (t7Nil) seven.lines = seven.lines.map((l) => (l.igst === 'Not read' ? { ...l, igst: 0, cgst: 0, sgst: 0, cess: 0 } : l));
  return [
    make('4', 'Outward supplies and advances on which tax is payable', T4, true, sec('table4')),
    make('5', 'Outward supplies on which tax is not payable', T5, true, sec('table5')),
    make('6', 'ITC availed', T6, false, { t: isObj(s.table6) ? s.table6 : null, nil: false }),
    seven,
    make('8', 'Other ITC related information', T8, false, sec('table8')),
    make('10 to 13', 'Transactions of this year reported next year', T10, true, sec('table10')),
  ];
}

const HEADS: Array<[string, string]> = [['iamt', 'IGST'], ['camt', 'CGST'], ['samt', 'SGST / UTGST'], ['csamt', 'Cess'], ['intr', 'Interest'], ['fee', 'Late fee'], ['pen', 'Penalty'], ['other', 'Other']];

/** Tables 9 and 14 as filed: payable and how it was paid. */
export function filedG9Paid(summary: unknown): { lines: G9PaidLine[]; unread: string[] } {
  const secs = isObj(summary) && isObj(summary.g9cSections) ? summary.g9cSections : {};
  const read = isObj(secs._read) ? secs._read : {};
  const unread: string[] = [];
  const of = (key: 'table9' | 'table14', table: string): G9PaidLine[] => {
    const t = isObj(secs[key]) ? (secs[key] as Obj) : null;
    if (!t) { if (!(isObj(read[key]) && (read[key] as Obj).state === 'none')) unread.push(`Table ${table}`); return []; }
    return HEADS.flatMap(([k, head]): G9PaidLine[] => {
      const r = t[k];
      if (!isObj(r)) return [];
      const at = (name: string): G9Cell => (name in r ? n(r[name]) : '');
      return [{ table, head, payable: at('txpyble'), cash: at('txpaid_cash'), itcIgst: at('tax_paid_itc_iamt'), itcCgst: at('tax_paid_itc_camt'), itcSgst: at('tax_paid_itc_samt'),
        itcCess: at('tax_paid_itc_csamt'), paid: 'total_tax_paid' in r ? n(r.total_tax_paid) : at('txpaid') }];
    });
  };
  return { lines: [...of('table9', '9'), ...of('table14', '14')], unread };
}
