// Late fee on late GSTR-1 and GSTR-3B (s.47, issue LATE_FEE_47): ₹25 / ₹10 a
// day under each Act, capped by s.47 and, from June 2021, by the preceding
// year's turnover; every notified waiver of the period and filing date
// applied (src/lib/reply/law/gstr3bRelief.ts, the lowest figure counting); the
// GSTR-3B due dates as notified for Jul 2017 – Mar 2021. What was paid is read
// from Table 5.1 of the GSTR-3B AFTER each late return — the portal levies a
// late return's fee (GSTR-1 or GSTR-3B) in the next GSTR-3B, never in the
// late return itself. QRMP: the quarter's GSTR-3B and GSTR-1; IFF has no fee.
import type { AnnexureRow, Head, HeadAmounts, PortalData, RecipeContext, RecipeResult, FiledType } from '../types';
import { addHeads, isZeroHeads, mapHeads, subHeads, zeroHeads } from '../portal';
import { daysBetween, dateLabel, fyOfPeriod, periodFromIndex, periodIndex, periodLabel, periodsLabel, sortPeriods, PERIOD_SOURCE_WORDS } from '../periods';
import { isIffMonth, isQuarterly, quarterMonthsOf, returnMonthOf } from '../qrmp';
import { lateFeeFor, TO_CONFIRM, type Citation } from '../law/gstr3bRelief';
import { dueOf, previousFy, taxpayerFor } from './dueDates';
import {
  buildHeads, cellState, fetchPlan, fmtHeadsWords, FILED_LABEL, headCells, headColumns, inputsOf, line, lookup, missingWords,
  monthSource, noticeFigures, RECIPE_VERSION, refOf, rupees, statusOf, toPayOf,
} from './common';
import { filingRow } from './interest';
import { needsPeriod } from './documentsOnly';

const FEE_HEADS: Head[] = ['cgst', 'sgst'];

/** The GSTR-3B month after p's return (a QRMP quarter's next quarter), where the portal levies p's late fee. */
export const nextGstr3bMonth = (ctx: RecipeContext, type: FiledType, p: string): string => {
  const own = returnMonthOf(ctx.client, type === 'GSTR1' ? 'GSTR1' : 'GSTR3B', p);
  return returnMonthOf(ctx.client, 'GSTR3B', periodFromIndex(periodIndex(own) + 1));
};

export function lateFee(ctx: RecipeContext, data: PortalData): RecipeResult {
  const title = 'Late fee on late returns (s.47)';
  if (!ctx.period.periods.length) return needsPeriod(ctx, title);
  const l = lookup(data);
  const months = ctx.period.periods;
  let computed = zeroHeads();
  let onTime = 0, assumed = false, checked = 0, expected = 0;
  const missing: string[] = [];
  const rows: AnnexureRow[] = [];
  const notes = new Set<string>();
  const cites = new Map<string, Citation>();
  // Late fee is levied in the next GSTR-3B after the late return (the portal
  // posts it in Table 5.1 there, for a late GSTR-1 as for a late GSTR-3B), so
  // what is paid is read from the GSTR-3B that follows each late return.
  const payIn = new Set<string>();
  const quarterly = months.some((p) => isQuarterly(ctx.client, p));
  const monthLabel = (p: string, type: FiledType) => (type === 'GSTR3B' && isQuarterly(ctx.client, p) ? `${periodsLabel(quarterMonthsOf(p))} (quarter)` : periodLabel(p));
  const units: [FiledType, string][] = [];
  for (const type of ['GSTR3B', 'GSTR1'] as FiledType[]) {
    for (const p of sortPeriods(months.map((m) => returnMonthOf(ctx.client, type, m)))) {
      // IFF (QRMP months 1 – 2) is optional and carries no late fee.
      if (type === 'GSTR1' && isIffMonth(ctx.client, p)) continue;
      units.push([type, p]);
    }
  }
  for (const [type, p] of units) {
    const fs = filingRow(data, type === 'GSTR3B' ? ['GSTR-3B', 'GSTR-3B (Q)'] : ['GSTR-1', 'GSTR-1 (IFF)'], p);
    const d = dueOf(ctx, data, type as 'GSTR3B' | 'GSTR1', p, fs);
    const due = d.date;
    d.cite.forEach((c) => cites.set(c.id, c));
    if (d.assumed) notes.add(`${FILED_LABEL[type]} ${periodLabel(p)}: ${d.assumed}.`);
    const s = cellState(l, type, p, ctx);
    const row = l.filed(type, p);
    const refs = [...refOf(row), ...(fs ? [{ table: 'filing_status', period: p, label: 'Filing Status (tracker)', arn: fs.arn, pulled_at: fs.updatedAt, row_id: fs.id }] : [])];
    const base = { ret: FILED_LABEL[type], month: monthLabel(p, type), due: dateLabel(due) };
    if (s.state !== 'ready') {
      if (s.state === 'not_due') continue;
      missing.push(`${FILED_LABEL[type]} ${periodLabel(p)}: ${missingWords(type, s.state, s.why)}`);
      rows.push({ kind: 'missing', cells: { ...base, filed: '—', days: null, tier: missingWords(type, s.state, s.why) }, _source: refs });
      continue;
    }
    const filed = row?.filedDate ?? (fs?.status === 'Filed' ? fs.filedDate : null);
    if (!filed) {
      missing.push(`${FILED_LABEL[type]} ${periodLabel(p)}: filed date not on record`);
      rows.push({ kind: 'missing', cells: { ...base, filed: '—', days: null, tier: 'Filed date not on record' }, _source: refs });
      continue;
    }
    checked += 1;
    const days = Math.max(0, daysBetween(due, filed));
    if (!days) { onTime += 1; continue; }
    let isNil = false;
    if (type === 'GSTR3B') { const g = l.g3b(p)!; isNil = isZeroHeads(addHeads(g.t31a, g.t31b, g.t31d)); }
    else { const g = l.g1(p)!; isNil = g.empty || (isZeroHeads(g.liability) && Math.abs(g.value) < 0.005); }
    const tp = taxpayerFor(ctx, data, p);
    const fee = lateFeeFor(type as 'GSTR3B' | 'GSTR1', p, due, filed, isNil, tp);
    fee.cite.forEach((c) => cites.set(c.id, c));
    if (fee.assumed) assumed = true;
    const v: HeadAmounts = { igst: 0, cgst: fee.perHead, sgst: fee.perHead, cess: 0 };
    computed = addHeads(computed, v);
    if (fee.perHead > 0) { payIn.add(nextGstr3bMonth(ctx, type, p)); expected += 1; }
    rows.push({
      kind: 'data',
      cells: { ...base, filed: dateLabel(filed), days, tier: `${isNil ? 'Nil return. ' : ''}${fee.words}`, ...headCells('f', FEE_HEADS, v), f_total: fee.perHead * 2 },
      _source: refs,
    });
  }
  // What the following GSTR-3B(s) show paid in Table 5.1.
  let paid = zeroHeads();
  const paidRows: AnnexureRow[] = [];
  for (const q of sortPeriods([...payIn])) {
    const s = cellState(l, 'GSTR3B', q, ctx);
    if (s.state === 'ready') {
      const fee = l.g3b(q)!.lateFee;
      paid = addHeads(paid, fee);
      paidRows.push({ kind: 'data', cells: { month: monthLabel(q, 'GSTR3B'), ...headCells('p', FEE_HEADS, fee) }, _source: refOf(l.filed('GSTR3B', q)) });
    } else if (s.state !== 'not_due') {
      missing.push(`GSTR-3B ${periodLabel(q)} (where the late fee is paid): ${missingWords('GSTR3B', s.state, s.why)}`);
      paidRows.push({ kind: 'missing', cells: { month: monthLabel(q, 'GSTR3B'), note: missingWords('GSTR3B', s.state, s.why) }, _source: refOf(l.filed('GSTR3B', q)) });
    } else {
      paidRows.push({ kind: 'missing', cells: { month: monthLabel(q, 'GSTR3B'), note: 'Not due yet: the late fee will be posted there' }, _source: [] });
    }
  }
  rows.push({ kind: 'total', cells: { ret: 'Total', ...headCells('f', FEE_HEADS, computed), f_total: computed.cgst + computed.sgst }, _source: [] });
  const toPay = toPayOf(mapHeads(subHeads(computed, paid), (v) => Math.max(0, v)));
  const fig = noticeFigures(ctx, 'fee');
  const hl = buildHeads(FEE_HEADS, fig, computed, toPay);
  const sources = [monthSource(l, ctx, { key: 'GSTR3B', months: [...months, ...payIn] }), monthSource(l, ctx, { key: 'GSTR1', months: months.filter((p) => !isIffMonth(ctx.client, p)) })];
  const late = rows.filter((r) => r.kind === 'data').length;
  const status = statusOf(checked, units.length, missing.length > 0);
  const turnoverRows = (data.turnover ?? []).filter((t) => months.some((p) => previousFy(fyOfPeriod(p)) === t.financialYear));
  const headline = checked
    ? late
      ? `${late} return(s) of ${ctx.period.label} were filed late; late fee of ${rupees(hl.computedTotal)} works out after the notified waivers${hl.toPayTotal ? `, ${rupees(hl.toPayTotal)} more than Table 5.1 of the following GSTR-3B shows paid (${fmtHeadsWords(toPay, FEE_HEADS)})` : hl.computedTotal ? ', covered by Table 5.1 of the following GSTR-3B' : ''}.`
      : `Every return of ${ctx.period.label} that could be read was filed on time.`
    : `Nothing could be checked for ${ctx.period.label} yet.`;
  return {
    recipe: 'late_fee', status, title, periods: months, financialYear: ctx.period.financialYear,
    summary: {
      headline,
      computed_label: 'Late fee under s.47 for the days late',
      heads: hl.lines,
      lines: [
        line('Late fee worked out', computed),
        line('Late fee paid in Table 5.1 of the GSTR-3B after each late return', paid, 'reconciling'),
        line('Late fee left to pay', toPay, 'result'),
      ],
      notice_total: fig.total, notice_basis: fig.basis,
      computed_total: hl.computedTotal, to_pay_total: hl.toPayTotal, explained_total: hl.explainedTotal,
      notes: [
        `${onTime} return(s) filed on time are not listed.`,
        'Late fee is ₹25 a day under each Act (₹10 for a nil return; N/N 4/2018-CT for GSTR-1, 76/2018-CT for GSTR-3B), up to ₹5,000 under each Act (s.47) until May 2021 and the caps of N/N 19/2021-CT / 20/2021-CT by the preceding year’s turnover from June 2021; every waiver notified for the period and the filing date is applied, the lowest figure counting.',
        'The portal levies a late return’s fee in the next GSTR-3B: what is paid is read from Table 5.1 of the GSTR-3B after each late return (the table "Where the late fee was paid"), not from the late return itself.',
        ...(quarterly ? ['Quarterly (QRMP): GSTR-3B and GSTR-1 are the quarter’s; IFF (months 1 – 2) is optional and has no late fee.'] : []),
        ...(assumed ? ['The preceding year’s aggregate turnover is not typed in the app: the ₹2,500 cap (₹1.5 – 5 crore) is assumed for June 2021 onwards.'] : []),
        ...[...notes],
        'A nil return here means GSTR-3B with no outward or reverse-charge tax, or a GSTR-1 with nothing in it — an approximation of the portal’s own test.',
        ...(cites.size ? [`Notifications: ${[...cites.values()].map((c) => c.title).join('; ')}.`] : []),
        ...TO_CONFIRM.filter((t) => /District|31\/2018|GSTR-1 late fee/.test(t)),
      ],
      missing,
    },
    tables: [{
      key: 'late_fee_returns',
      title: 'Returns filed late',
      columns: [
        { key: 'ret', label: 'Return', kind: 'text' }, { key: 'month', label: 'Month', kind: 'text' },
        { key: 'due', label: 'Due on', kind: 'text' }, { key: 'filed', label: 'Filed on', kind: 'text' },
        { key: 'days', label: 'Days late', kind: 'int' }, { key: 'tier', label: 'Slab', kind: 'text' },
        ...headColumns('f', 'Late fee', FEE_HEADS), { key: 'f_total', label: 'Total', kind: 'money', group: 'Late fee' },
      ],
      rows,
    }, {
      key: 'late_fee_paid',
      title: 'Where the late fee was paid (Table 5.1 of the following GSTR-3B)',
      note: 'The portal posts a late return’s fee in the next GSTR-3B; a month listed here may also carry the fee of a return outside the notice period.',
      columns: [{ key: 'month', label: 'GSTR-3B of', kind: 'text' }, ...headColumns('p', 'Late fee paid in 5.1', FEE_HEADS), { key: 'note', label: 'Note', kind: 'text' }],
      rows: paidRows,
    }],
    readiness: { period: ctx.period, sources, plan: fetchPlan(sources), notes: [`Period ${PERIOD_SOURCE_WORDS[ctx.period.source]}.`] },
    explained: hl.explainedTotal, toPay: hl.toPayTotal,
    inputs: {
      v: RECIPE_VERSION, periods: months, notice: [fig.perHead, fig.total, fig.basis], due: [ctx.client.dueDay1, ctx.client.dueDay2],
      filed: [...inputsOf(l, ['GSTR3B'], [...units.filter(([t]) => t === 'GSTR3B').map(([, p]) => p), ...payIn]), ...inputsOf(l, ['GSTR1'], units.filter(([t]) => t === 'GSTR1').map(([, p]) => p))],
      taxpayer: months.map((p) => taxpayerFor(ctx, data, p)),
      turnover: turnoverRows.map((t) => [t.id, t.updatedAt, t.aggregate]),
      tracker: (data.filingStatus ?? []).filter((r) => months.includes(r.period)).map((r) => [r.id, r.updatedAt, r.filedDate, r.targetDate]),
    },
  };
}
