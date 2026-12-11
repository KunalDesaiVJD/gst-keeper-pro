// The notified relief that changes interest (s.50) and late fee (s.47) on a
// late GSTR-3B / GSTR-1 for FY 2017-18 to FY 2021-22: due-date extensions of
// GSTR-3B (state-wise where they were), the COVID reduced / nil interest rates,
// and the late fee waivers and caps. One typed table, every row citing its
// notification; pure (dates are YYYY-MM-DD strings).
//
// Sources (fetched and read on 10–11 Dec 2026; the GST Council's copies of the
// CBIC notifications, gstcouncil.gov.in/sites/default/files/2024-05/…):
//  - GSTR-3B due dates Jul 2017 – Mar 2021: the West Bengal Commercial Taxes
//    Directorate's compilation of every extension notification,
//    https://comtax.wb.gov.in/GST/GST_PPU/Dt_Ext_Notifications_of_GSTR_3B_20220228.pdf
//    (21/2017, 23/2017, 24/2017, 35/2017, 56/2017, 02/2018, 16/2018, 23/2018,
//    34/2018, 35/2018, 55/2018, 62/2018, 09/2019, 13/2019, 19/2019, 24/2019,
//    29/2019, 37/2019, 44/2019, 73/2019, 77/2019, 07/2020, 25/2020, 26/2020,
//    29/2020, 36/2020, 42/2020, 54/2020, 76/2020 – Central Tax).
//  - Interest: N/N 13/2017-CT as amended by 31/2020-CT (3 Apr 2020) and
//    51/2020-CT (24 Jun 2020, Feb – Jul 2020), 08/2021-CT (1 May 2021) and
//    18/2021-CT (1 Jun 2021, Mar – May 2021).
//  - Late fee: 28/2017-CT (Jul 2017), 50/2017-CT (Aug – Sep 2017), 4/2018-CT
//    (GSTR-1 ₹25 / ₹10 a day), 75/2018-CT (GSTR-1 Jul 2017 – Sep 2018 window),
//    76/2018-CT (GSTR-3B ₹25 / ₹10 a day; Jul 2017 – Sep 2018 window),
//    52/2020-CT (24 Jun 2020), 57/2020-CT (30 Jun 2020), 19/2021-CT and
//    20/2021-CT (1 Jun 2021), 33/2021-CT (29 Aug 2021, window to 30 Nov 2021).
// What could not be confirmed is listed in TO_CONFIRM and never applied.

/** A notification a figure rests on. */
export interface Citation { id: string; title: string; url?: string }

const GC = 'https://gstcouncil.gov.in/sites/default/files/2024-05/';
export const CITE = {
  WB_3B_DUE: { id: 'WB-3B-DUE', title: 'GSTR-3B due-date notifications, Jul 2017 – Mar 2021 (compiled by the West Bengal Commercial Taxes Directorate, 28 Feb 2022)', url: 'https://comtax.wb.gov.in/GST/GST_PPU/Dt_Ext_Notifications_of_GSTR_3B_20220228.pdf' },
  N31_2020: { id: '31/2020-CT', title: 'N/N 31/2020-Central Tax, 3 Apr 2020 (reduced interest, Feb – Apr 2020)', url: `${GC}notfctn-31-central-tax-english-2020.pdf` },
  N51_2020: { id: '51/2020-CT', title: 'N/N 51/2020-Central Tax, 24 Jun 2020 (reduced interest, Feb – Jul 2020)', url: `${GC}notfctn-51-central-tax-english-2020.pdf` },
  N08_2021: { id: '08/2021-CT', title: 'N/N 08/2021-Central Tax, 1 May 2021 (reduced interest, Mar – Apr 2021; replaced by 18/2021)' },
  N18_2021: { id: '18/2021-CT', title: 'N/N 18/2021-Central Tax, 1 Jun 2021 (reduced interest, Mar – May 2021)', url: `${GC}notfctn-18-central-tax-english-2021.pdf` },
  N28_2017: { id: '28/2017-CT', title: 'N/N 28/2017-Central Tax, 1 Sep 2017 (late fee waived, GSTR-3B Jul 2017)', url: 'https://gstcouncil.gov.in/sites/default/files/2024-04/ntfn_28_2017e.pdf' },
  N50_2017: { id: '50/2017-CT', title: 'N/N 50/2017-Central Tax, 24 Oct 2017 (late fee waived, GSTR-3B Aug – Sep 2017)', url: 'https://gstcouncil.gov.in/sites/default/files/2024-04/notifctn-ct-50.pdf' },
  N04_2018: { id: '4/2018-CT', title: 'N/N 4/2018-Central Tax, 23 Jan 2018 (GSTR-1 late fee ₹25 / ₹10 a day)', url: `${GC}notification-4-2018-central_tax-english.pdf` },
  N75_2018: { id: '75/2018-CT', title: 'N/N 75/2018-Central Tax, 31 Dec 2018 (GSTR-1 late fee waived, Jul 2017 – Sep 2018 filed 22 Dec 2018 – 31 Mar 2019)', url: `${GC}notfctn-75-central-tax-english-2018.pdf` },
  N76_2018: { id: '76/2018-CT', title: 'N/N 76/2018-Central Tax, 31 Dec 2018 (GSTR-3B late fee ₹25 / ₹10 a day; waived for Jul 2017 – Sep 2018 filed 22 Dec 2018 – 31 Mar 2019)', url: `${GC}notfctn-76-central-tax-english-2018.pdf` },
  N52_2020: { id: '52/2020-CT', title: 'N/N 52/2020-Central Tax, 24 Jun 2020 (GSTR-3B late fee: ₹250 cap for Jul 2017 – Jan 2020 filed 1 Jul – 30 Sep 2020; waived for Feb – Jul 2020 filed by the dates)', url: `${GC}notfctn-52-central-tax-english-2020.pdf` },
  N57_2020: { id: '57/2020-CT', title: 'N/N 57/2020-Central Tax, 30 Jun 2020 (GSTR-3B late fee ₹250 cap for Feb – Jul 2020 filed by 30 Sep 2020)', url: `${GC}notfctn-57-central-tax-english-2020.pdf` },
  N19_2021: { id: '19/2021-CT', title: 'N/N 19/2021-Central Tax, 1 Jun 2021 (GSTR-3B late fee: amnesty for Jul 2017 – Apr 2021; waiver for Mar – May 2021; caps from Jun 2021)', url: `${GC}notfctn-19-central-tax-english-2021.pdf` },
  N20_2021: { id: '20/2021-CT', title: 'N/N 20/2021-Central Tax, 1 Jun 2021 (GSTR-1 late fee caps from Jun 2021)', url: `${GC}notfctn-20-central-tax-english-2021.pdf` },
  N33_2021: { id: '33/2021-CT', title: 'N/N 33/2021-Central Tax, 29 Aug 2021 (GSTR-3B amnesty window extended to 30 Nov 2021)', url: `${GC}notfctn-33-central-tax-english-2021.pdf` },
  S47: { id: 's.47', title: 'CGST Act s.47(1): late fee up to ₹5,000 under each Act' },
} satisfies Record<string, Citation>;

/** Relief that could not be confirmed from the notification text: shown as a note, never applied. */
export const TO_CONFIRM: string[] = [
  'District-wise GSTR-3B extensions (Kodagu and Mahe Jul – Aug 2018, Srikakulam Sep – Oct 2018, 11 Tamil Nadu districts Oct 2018, 14 Odisha districts Apr 2019, the districts of N/N 37/2019 for Jul 2019): the app does not hold the client’s district, so they are not applied — check them for a client there.',
  'The extension for taxpayers registered under N/N 31/2018-CT (migration, returns Jul 2017 – Feb 2019 by 31 Mar 2019) is not applied.',
  'GSTR-1 late fee waivers of 2020 (COVID) and 2021 (other than the Jun 2021 caps of N/N 20/2021-CT) are not applied: to confirm.',
  'Interest on QRMP monthly payments (PMT-06, Apr – May 2021, serial 6 of N/N 18/2021-CT) is outside a GSTR-3B working.',
  'For returns filed between 20 Apr and 17 May 2021, N/N 08/2021-CT (≤ ₹5 crore: 9% for days 16 – 30 only) may govern rather than N/N 18/2021-CT (effective 18 May 2021): to confirm.',
];

// ── Dates ───────────────────────────────────────────────────────────────────
const DAY = 86_400_000;
const utc = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const addDays = (iso: string, n: number): string => new Date(utc(iso) + n * DAY).toISOString().slice(0, 10);
export const dayDiff = (a: string, b: string): number => Math.round((utc(b) - utc(a)) / DAY);

// ── Who the relief is for ───────────────────────────────────────────────────
/**
 * The ₹5 crore groups of the 2020 – 21 notifications (taxpayers with aggregate
 * turnover up to ₹5 crore, by principal place of business), by GSTIN state code.
 * Group A (22nd): Chhattisgarh, MP, Gujarat, Daman & Diu, DNH, Maharashtra,
 * Andhra Pradesh, Karnataka, Goa, Lakshadweep, Kerala, Tamil Nadu, Puducherry,
 * A&N Islands, Telangana. Group B (24th): the rest of the states and UTs.
 */
const GROUP_A = new Set(['22', '23', '24', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37']);
const GROUP_B = new Set(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '38']);
export type StateGroup = 'A' | 'B';
export const stateGroupOf = (stateCode: string | null): StateGroup | null =>
  !stateCode ? null : GROUP_A.has(stateCode) ? 'A' : GROUP_B.has(stateCode) ? 'B' : null;
export const stateCodeOf = (gstin: string | null | undefined): string | null =>
  gstin && /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : null;

/** Turnover class: aggregate turnover of the preceding FY above ₹5 crore, up to it, or not known. */
export type TurnoverClass = 'over5' | 'upto5' | 'unknown';
export const turnoverClassOf = (aggregate: number | null | undefined): TurnoverClass =>
  aggregate === null || aggregate === undefined ? 'unknown' : aggregate > 5e7 ? 'over5' : 'upto5';

export interface Taxpayer {
  stateCode: string | null;
  /** Preceding FY aggregate turnover class (the notifications' test). */
  turnover: TurnoverClass;
  /** Preceding FY aggregate turnover, for the Jun 2021 late fee tiers. */
  aggregate: number | null;
  /** QRMP for the period (a quarter's GSTR-3B). */
  quarterly: boolean;
}

// ── GSTR-3B due dates ───────────────────────────────────────────────────────
interface DueRow {
  /** All taxpayers (or "general": above ₹5 crore and those in no group). */
  general: string;
  /** ≤ ₹5 crore, by state group (2020 – 21). */
  groupA?: string;
  groupB?: string;
  /** Above ₹5 crore only (May 2020). */
  over5?: string;
  /** Whole states / UTs, by GSTIN state code. */
  states?: { codes: string[]; date: string; why: string }[];
  cite: string;
}

const JK = ['01'];
const JK_LADAKH = ['01', '38'];
/** GSTR-3B due dates, Jul 2017 – Mar 2021 (WB compilation; notifications in `cite`). */
export const GSTR3B_DUE: Record<string, DueRow> = {
  '07/2017': { general: '2017-08-25', cite: '21/2017-CT as amended by 23/2017 and 24/2017' },
  '08/2017': { general: '2017-09-20', cite: '35/2017-CT' },
  '09/2017': { general: '2017-10-20', cite: '35/2017-CT' },
  '10/2017': { general: '2017-11-20', cite: '35/2017-CT' },
  '11/2017': { general: '2017-12-20', cite: '35/2017-CT' },
  '12/2017': { general: '2018-01-22', cite: '35/2017-CT as amended by 02/2018' },
  '01/2018': { general: '2018-02-20', cite: '56/2017-CT' },
  '02/2018': { general: '2018-03-20', cite: '56/2017-CT' },
  '03/2018': { general: '2018-04-20', cite: '56/2017-CT' },
  '04/2018': { general: '2018-05-22', cite: '16/2018-CT as amended by 23/2018' },
  '05/2018': { general: '2018-06-20', cite: '16/2018-CT' },
  '06/2018': { general: '2018-07-20', cite: '16/2018-CT' },
  '07/2018': { general: '2018-08-24', states: [{ codes: ['32'], date: '2018-10-05', why: 'Kerala (floods)' }], cite: '34/2018-CT as amended by 35/2018' },
  '08/2018': { general: '2018-09-20', states: [{ codes: ['32'], date: '2018-10-05', why: 'Kerala (floods)' }], cite: '34/2018-CT' },
  '09/2018': { general: '2018-10-25', cite: '34/2018-CT with 55/2018' },
  '10/2018': { general: '2018-11-20', cite: '34/2018-CT' },
  '11/2018': { general: '2018-12-20', cite: '34/2018-CT' },
  '12/2018': { general: '2019-01-20', cite: '34/2018-CT' },
  '01/2019': { general: '2019-02-22', states: [{ codes: JK, date: '2019-02-28', why: 'Jammu and Kashmir' }], cite: '34/2018-CT with 09/2019' },
  '02/2019': { general: '2019-03-20', cite: '34/2018-CT' },
  '03/2019': { general: '2019-04-23', cite: '34/2018-CT with 19/2019' },
  '04/2019': { general: '2019-05-20', cite: '13/2019-CT as amended by 24/2019' },
  '05/2019': { general: '2019-06-20', cite: '13/2019-CT' },
  '06/2019': { general: '2019-07-20', cite: '13/2019-CT' },
  '07/2019': { general: '2019-08-22', states: [{ codes: JK_LADAKH, date: '2020-03-24', why: 'erstwhile Jammu and Kashmir' }], cite: '29/2019-CT as amended by 37/2019 and 26/2020' },
  '08/2019': { general: '2019-09-20', states: [{ codes: JK_LADAKH, date: '2020-03-24', why: 'erstwhile Jammu and Kashmir' }], cite: '29/2019-CT as amended' },
  '09/2019': { general: '2019-10-20', states: [{ codes: JK_LADAKH, date: '2020-03-24', why: 'erstwhile Jammu and Kashmir' }], cite: '29/2019-CT as amended' },
  '10/2019': { general: '2019-11-20', states: [{ codes: JK_LADAKH, date: '2020-03-24', why: 'erstwhile Jammu and Kashmir' }], cite: '44/2019-CT as amended by 25/2020' },
  '11/2019': {
    general: '2019-12-23',
    states: [
      { codes: ['18', '14', '17', '16'], date: '2019-12-31', why: 'Assam, Manipur, Meghalaya, Tripura' },
      { codes: JK_LADAKH, date: '2020-03-24', why: 'Jammu and Kashmir, Ladakh' },
    ],
    cite: '44/2019-CT with 73/2019, 77/2019 and 42/2020',
  },
  '12/2019': { general: '2020-01-20', states: [{ codes: JK_LADAKH, date: '2020-03-24', why: 'Jammu and Kashmir, Ladakh' }], cite: '44/2019-CT with 42/2020' },
  '01/2020': {
    general: '2020-02-20', groupA: '2020-02-22', groupB: '2020-02-24',
    states: [{ codes: ['38'], date: '2020-05-20', why: 'Ladakh' }, { codes: JK, date: '2020-03-24', why: 'Jammu and Kashmir' }],
    cite: '44/2019-CT with 07/2020 and 42/2020',
  },
  '02/2020': {
    general: '2020-03-20', groupA: '2020-03-22', groupB: '2020-03-24',
    states: [{ codes: ['38'], date: '2020-05-20', why: 'Ladakh' }, { codes: JK, date: '2020-03-24', why: 'Jammu and Kashmir' }],
    cite: '44/2019-CT with 07/2020 and 42/2020',
  },
  '03/2020': { general: '2020-04-20', groupA: '2020-04-22', groupB: '2020-04-24', states: [{ codes: ['38'], date: '2020-05-20', why: 'Ladakh' }], cite: '44/2019-CT with 07/2020 and 42/2020' },
  '04/2020': { general: '2020-05-20', groupA: '2020-05-22', groupB: '2020-05-24', cite: '29/2020-CT as amended by 36/2020 and 54/2020' },
  '05/2020': { general: '2020-06-27', over5: '2020-06-27', groupA: '2020-07-12', groupB: '2020-07-14', cite: '29/2020-CT and 36/2020-CT' },
  '06/2020': { general: '2020-07-20', groupA: '2020-07-22', groupB: '2020-07-24', cite: '29/2020-CT' },
  '07/2020': { general: '2020-08-20', groupA: '2020-08-22', groupB: '2020-08-24', cite: '29/2020-CT' },
  '08/2020': { general: '2020-09-20', groupA: '2020-10-01', groupB: '2020-10-03', cite: '29/2020-CT and 54/2020-CT' },
  '09/2020': { general: '2020-10-20', groupA: '2020-10-22', groupB: '2020-10-24', cite: '29/2020-CT' },
  '10/2020': { general: '2020-11-20', groupA: '2020-11-22', groupB: '2020-11-24', cite: '76/2020-CT' },
  '11/2020': { general: '2020-12-20', groupA: '2020-12-22', groupB: '2020-12-24', cite: '76/2020-CT' },
  '12/2020': { general: '2021-01-20', groupA: '2021-01-22', groupB: '2021-01-24', cite: '76/2020-CT' },
  '01/2021': { general: '2021-02-20', groupA: '2021-02-22', groupB: '2021-02-24', cite: '76/2020-CT' },
  '02/2021': { general: '2021-03-20', groupA: '2021-03-22', groupB: '2021-03-24', cite: '76/2020-CT' },
  '03/2021': { general: '2021-04-20', groupA: '2021-04-22', groupB: '2021-04-24', cite: '76/2020-CT' },
};

export interface DueAnswer { date: string; words: string; cite: Citation[]; assumed: string | null }

/**
 * The statutory GSTR-3B due date for a month (a QRMP quarter: its last month),
 * Jul 2017 – Mar 2021; null outside the table (the caller keeps its own rule).
 * A ≤ ₹5 crore group date needs the turnover; when it is not known the general
 * (earliest) date is taken, which is the stricter reading, and `assumed` says so.
 */
export function gstr3bDueDate(period: string, t: Taxpayer): DueAnswer | null {
  const row = GSTR3B_DUE[period];
  if (!row) return null;
  const cite = [{ ...CITE.WB_3B_DUE, title: `${row.cite} — ${CITE.WB_3B_DUE.title}` }];
  const st = row.states?.find((s) => t.stateCode && s.codes.includes(t.stateCode));
  let date = row.general, words = 'Due date as notified', assumed: string | null = null;
  const group = stateGroupOf(t.stateCode);
  if (row.over5 && t.turnover === 'over5') { date = row.over5; words = 'Due date for turnover above ₹5 crore'; }
  else if ((row.groupA || row.groupB) && t.turnover === 'upto5' && group) {
    const g = group === 'A' ? row.groupA : row.groupB;
    if (g) { date = g; words = `Due date for turnover up to ₹5 crore, state group ${group}`; }
  } else if ((row.groupA || row.groupB) && t.turnover === 'unknown') {
    assumed = 'preceding year’s turnover not typed: the general (earliest) due date is taken; type it for the up-to-₹5-crore date';
  }
  if (st && st.date > date) { date = st.date; words = `Due date extended for ${st.why}`; }
  return { date, words, cite, assumed };
}

// ── Interest rates ──────────────────────────────────────────────────────────
/** A stretch of days late at one rate. */
export interface RateSegment { from: string; to: string; days: number; rate: number }

interface RateStep { untilDay?: number; untilDate?: string; rate: number }
interface InterestRelief { steps: RateStep[]; cite: Citation; words: string }

const FEB_APR_2020 = ['02/2020', '03/2020', '04/2020'];
const NIL_UNTIL_2020: Record<StateGroup, Record<string, string>> = {
  // N/N 51/2020-CT, ≤ ₹5 crore: nil interest till these dates, 9% thereafter till 30 Sep 2020.
  A: { '02/2020': '2020-06-30', '03/2020': '2020-07-03', '04/2020': '2020-07-06', '05/2020': '2020-09-12', '06/2020': '2020-09-23', '07/2020': '2020-09-27' },
  B: { '02/2020': '2020-06-30', '03/2020': '2020-07-05', '04/2020': '2020-07-09', '05/2020': '2020-09-15', '06/2020': '2020-09-25', '07/2020': '2020-09-29' },
};
const NEXT_9PCT_2021: Record<string, number> = { '03/2021': 45, '04/2021': 30, '05/2021': 15 };

/** The notified rates for a month's GSTR-3B (null: 18% throughout). */
export function interestRelief(period: string, t: Taxpayer): { relief: InterestRelief | null; note: string | null } {
  // Feb – Jul 2020 (N/N 51/2020-CT, replacing the proviso of 31/2020-CT).
  if (t.turnover === 'over5' && FEB_APR_2020.includes(period)) {
    return { relief: { steps: [{ untilDay: 15, rate: 0 }, { untilDate: '2020-06-24', rate: 9 }], cite: CITE.N51_2020, words: 'Nil for the first 15 days from the due date, 9% thereafter till 24 Jun 2020, 18% after (N/N 51/2020-CT)' }, note: null };
  }
  const g = stateGroupOf(t.stateCode);
  if (t.turnover === 'upto5' && NIL_UNTIL_2020.A[period]) {
    if (!g) return { relief: null, note: `${period}: the ≤ ₹5 crore relief of N/N 51/2020-CT depends on the state group, which the GSTIN does not give: 18% applied, to confirm.` };
    const nil = NIL_UNTIL_2020[g][period];
    return { relief: { steps: [{ untilDate: nil, rate: 0 }, { untilDate: '2020-09-30', rate: 9 }], cite: CITE.N51_2020, words: `Nil till ${nil}, 9% thereafter till 30 Sep 2020, 18% after (N/N 51/2020-CT, state group ${g})` }, note: null };
  }
  if (t.turnover === 'unknown' && (FEB_APR_2020.includes(period) || NIL_UNTIL_2020.A[period])) {
    return { relief: null, note: `${period}: reduced interest of N/N 51/2020-CT depends on the preceding year’s turnover, which is not typed: 18% applied (type the turnover to apply it).` };
  }
  // Mar – May 2021 (N/N 18/2021-CT, replacing 08/2021-CT).
  if (NEXT_9PCT_2021[period]) {
    if (t.turnover === 'over5') return { relief: { steps: [{ untilDay: 15, rate: 9 }], cite: CITE.N18_2021, words: '9% for the first 15 days from the due date, 18% after (N/N 18/2021-CT)' }, note: null };
    if (t.turnover === 'upto5') {
      // A QRMP client's GSTR-3B is quarterly: only the quarter ending Mar 2021 is a GSTR-3B month here.
      if (t.quarterly && period !== '03/2021') return { relief: null, note: null };
      const next = NEXT_9PCT_2021[period];
      return { relief: { steps: [{ untilDay: 15, rate: 0 }, { untilDay: 15 + next, rate: 9 }], cite: CITE.N18_2021, words: `Nil for the first 15 days from the due date, 9% for the next ${next} days, 18% after (N/N 18/2021-CT)` }, note: null };
    }
    return { relief: null, note: `${period}: reduced interest of N/N 18/2021-CT depends on the preceding year’s turnover, which is not typed: 18% applied.` };
  }
  return { relief: null, note: null };
}

/** Days late split by rate: from the day after the due date to the filing date. */
export function interestSegments(period: string, due: string, filed: string, t: Taxpayer): { segments: RateSegment[]; relief: InterestRelief | null; note: string | null } {
  const days = Math.max(0, dayDiff(due, filed));
  const { relief, note } = interestRelief(period, t);
  const rateOn = (k: number): number => {
    if (!relief) return 18;
    const date = addDays(due, k);
    for (const s of relief.steps) {
      if (s.untilDay !== undefined && k <= s.untilDay) return s.rate;
      if (s.untilDate !== undefined && date <= s.untilDate) return s.rate;
    }
    return 18;
  };
  const segments: RateSegment[] = [];
  for (let k = 1; k <= days; k++) {
    const rate = rateOn(k);
    const last = segments[segments.length - 1];
    const d = addDays(due, k);
    if (last && last.rate === rate) { last.to = d; last.days += 1; } else segments.push({ from: d, to: d, days: 1, rate });
  }
  return { segments, relief, note };
}

/** Rate-days: Σ rate × days, for interest = cash × rateDays ÷ 100 ÷ 365. */
export const rateDays = (segs: RateSegment[]): number => segs.reduce((s, x) => s + x.rate * x.days, 0);

// ── Late fee ────────────────────────────────────────────────────────────────
export interface LateFeeAnswer {
  /** Late fee under each Act (CGST; SGST the same). */
  perHead: number;
  /** Days the fee runs after any waived days. */
  daysCharged: number;
  words: string;
  cite: Citation[];
}

const inWindow = (d: string, a: string, b: string) => d >= a && d <= b;
const pi = (p: string) => Number(p.slice(3)) * 12 + Number(p.slice(0, 2)) - 1;
const between = (p: string, a: string, b: string) => pi(p) >= pi(a) && pi(p) <= pi(b);

/** Cap under each Act from June 2021 (19/2021 for GSTR-3B, 20/2021 for GSTR-1), by preceding FY turnover. */
function cap2021(isNil: boolean, aggregate: number | null): { cap: number; words: string; assumed: boolean } {
  if (isNil) return { cap: 250, words: 'nil return: ₹250 cap', assumed: false };
  if (aggregate === null) return { cap: 2500, words: 'turnover not typed: ₹2,500 cap (₹1.5 – 5 crore) assumed', assumed: true };
  if (aggregate <= 1.5e7) return { cap: 1000, words: 'turnover up to ₹1.5 crore: ₹1,000 cap', assumed: false };
  if (aggregate <= 5e7) return { cap: 2500, words: 'turnover ₹1.5 – 5 crore: ₹2,500 cap', assumed: false };
  return { cap: 5000, words: 'turnover above ₹5 crore: ₹5,000 cap (s.47)', assumed: false };
}

/**
 * Late fee under each Act for a return filed `days` late, with every waiver
 * that applies to its period and filing date; the lowest figure wins (each
 * notification waives the fee "in excess of" its amount).
 */
export function lateFeeFor(type: 'GSTR3B' | 'GSTR1', period: string, due: string, filed: string, isNil: boolean, t: Taxpayer): LateFeeAnswer & { assumed: boolean } {
  const days = Math.max(0, dayDiff(due, filed));
  const perDay = isNil ? 10 : 25;
  const rateCite = type === 'GSTR3B' ? CITE.N76_2018 : CITE.N04_2018;
  const from2021 = pi(period) >= pi('06/2021');
  const c = from2021 ? cap2021(isNil, t.aggregate) : { cap: 5000, words: 's.47 maximum ₹5,000', assumed: false };
  let waivedDays = 0, waiveWords = '';
  const extra: Citation[] = [];
  // Mar – May 2021 (19/2021 table): the first N days are waived.
  if (type === 'GSTR3B' && between(period, '03/2021', '05/2021')) {
    if (t.turnover === 'over5') waivedDays = 15;
    else if (t.turnover === 'upto5') waivedDays = t.quarterly ? (period === '03/2021' ? 60 : 0) : ({ '03/2021': 60, '04/2021': 45, '05/2021': 30 } as Record<string, number>)[period];
    if (waivedDays) { waiveWords = `first ${waivedDays} days waived (N/N 19/2021-CT)`; extra.push(CITE.N19_2021); }
  }
  const charged = Math.max(0, days - waivedDays);
  let best: LateFeeAnswer = {
    perHead: Math.min(perDay * charged, c.cap), daysCharged: charged,
    words: `₹${perDay} a day under each Act${waiveWords ? `, ${waiveWords}` : ''}; ${c.words}`,
    cite: [rateCite, from2021 ? (type === 'GSTR3B' ? CITE.N19_2021 : CITE.N20_2021) : CITE.S47, ...extra],
  };
  let waived = false;
  const consider = (perHead: number, words: string, cite: Citation[]) => {
    if (perHead < best.perHead) { best = { perHead, daysCharged: best.daysCharged, words, cite }; waived = true; }
  };
  if (type === 'GSTR3B') {
    if (period === '07/2017') consider(0, 'Late fee waived for July 2017 (N/N 28/2017-CT)', [CITE.N28_2017]);
    if (period === '08/2017' || period === '09/2017') consider(0, 'Late fee waived for Aug – Sep 2017 (N/N 50/2017-CT)', [CITE.N50_2017]);
    if (between(period, '07/2017', '09/2018') && inWindow(filed, '2018-12-22', '2019-03-31')) consider(0, 'Waived: filed 22 Dec 2018 – 31 Mar 2019 (N/N 76/2018-CT)', [CITE.N76_2018]);
    if (between(period, '07/2017', '01/2020') && inWindow(filed, '2020-07-01', '2020-09-30')) consider(isNil ? 0 : Math.min(best.perHead, 250), `Capped at ₹250 under each Act${isNil ? ' (nil tax: waived)' : ''}: filed 1 Jul – 30 Sep 2020 (N/N 52/2020-CT)`, [CITE.N52_2020]);
    if (between(period, '02/2020', '07/2020')) {
      const g = stateGroupOf(t.stateCode);
      let by: string | null = null;
      if (t.turnover === 'over5' && between(period, '02/2020', '04/2020')) by = '2020-06-24';
      if (t.turnover === 'upto5' && g) by = NIL_UNTIL_2020[g][period];
      if (by && filed <= by) consider(0, `Waived: filed by ${by} (N/N 52/2020-CT)`, [CITE.N52_2020]);
      // 57/2020: the table's classes, and above ₹5 crore for May – Jul 2020, filed by 30 Sep 2020.
      // Every turnover class is in one of them (row 1 / proviso 2 above ₹5 crore; rows 2 – 3 up to it, every state in a group).
      if (filed <= '2020-09-30') consider(isNil ? 0 : Math.min(best.perHead, 250), `Capped at ₹250 under each Act${isNil ? ' (nil tax: waived)' : ''}: filed by 30 Sep 2020 (N/N 57/2020-CT)`, [CITE.N57_2020]);
    }
    if (between(period, '07/2017', '04/2021') && inWindow(filed, '2021-06-01', '2021-11-30')) {
      consider(Math.min(best.perHead, isNil ? 250 : 500), `Amnesty: capped at ₹${isNil ? 250 : 500} under each Act, filed 1 Jun – 30 Nov 2021 (N/N 19/2021-CT, 33/2021-CT)`, [CITE.N19_2021, CITE.N33_2021]);
    }
  } else if (between(period, '07/2017', '09/2018') && inWindow(filed, '2018-12-22', '2019-03-31')) {
    consider(0, 'Waived: filed 22 Dec 2018 – 31 Mar 2019 (N/N 75/2018-CT)', [CITE.N75_2018]);
  }
  return { ...best, assumed: c.assumed && !waived && best.perHead > 0 };
}
