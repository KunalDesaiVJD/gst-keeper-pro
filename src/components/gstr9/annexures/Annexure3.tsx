import React from 'react';
import { totalTax, tin } from '@/lib/gstr9/engine';
import { newId, zIn } from '@/lib/gstr9/defaults';
import type { AnnexureOtherPayment } from '@/lib/gstr9/types';
import { PAYABLE_EPS } from '@/lib/gstr9/payables';
import { useWorkspace } from '../WorkspaceContext';
import { Wallet } from 'lucide-react';
import { KpiStrip, NextStepCard } from '@/components/page';
import { Note, SectionCard } from '../ui';
import { SheetGrid, type GridColumn } from '../grid/SheetGrid';
import { displayCol, taxFooter, taxInCols } from '../grid/columns';
import { FixedTaxGrid, type FixedTaxRow } from './FixedTaxGrid';
import { StepLink, useStepHref } from './StepLink';
import { ANNEX_TAB_PARAM, rupees } from './taxRows';
import { ann1PaidDiff, itcNextYear, payablesRegister, salesCg } from '../figure/targetsFinish';
import { itcWorkingRow } from '../figure/targetsReco';

const Annexure3: React.FC = () => {
  const { docs, workings, update, readOnly, canEditSource } = useWorkspace();
  const payablesHref = useStepHref('payables');
  const w = workings.ann3;
  const A = docs.annexures;
  const tol = workings.tolerance;

  // ------------------------------------------------------------ Rows 1–3
  const topRows: FixedTaxRow[] = [
    {
      id: 'r1', no: '1', kind: 'computed', value: w.clause9,
      label: 'Clause 9 difference of GSTR-9',
      hint: 'Annexure-1 paid & payable: payable (books) − paid (Table 9)',
      link: (h) => ann1PaidDiff(h),
    },
    {
      id: 'r2', no: '2', kind: 'override', value: w.rcmToPay, stored: A.a3RcmToPay,
      label: 'RCM to be paid (as per RCM sheet)',
      hint: totalTax(w.rcmGap) > tol
        ? `Nil unless typed. RCM in the books not paid on the portal (${rupees(totalTax(w.rcmGap))}) already sits in row 1, since the Annexure-1 payable includes the books' RCM — type here only RCM that is outside the books.`
        : 'Nil unless typed — only RCM that is outside the books (unpaid RCM in the books already reaches row 1).',
      defaultChip: 'Nil', resetLabel: 'Back to nil', defaultValue: w.rcmToPaySuggested,
      onChange: (v) => update('annexures', (d) => ({ ...d, a3RcmToPay: v })),
    },
    {
      id: 'r3', no: '3', kind: 'override', value: w.excessItc, stored: A.a3ExcessItc,
      label: 'Excess ITC claimed as per reco',
      hint: workings.itc.t12Legacy
        ? 'Suggested: GSTR-9 Table 12 (old rule: this working was locked before 7 Dec 2026)'
        : 'Suggested: ITC claimed above the books (7J − books) less what the next FY’s GSTR-3B reversed (Table 12). Pay it by DRC-03 with interest u/s 50(3) if utilised; nil if the gap is a books error.',
      defaultChip: workings.itc.t12Legacy ? 'Suggested (Table 12)' : 'Suggested (gap − Table 12)', resetLabel: 'Use suggested', defaultValue: w.excessItcSuggested,
      // Filled in from the ITC reco: typing over it needs the duty (sourceLock.ts).
      locked: !canEditSource,
      link: (h) => (workings.itc.t12Legacy ? itcNextYear('t12', h) : itcWorkingRow('t12d', h)),
      onChange: (v) => update('annexures', (d) => ({ ...d, a3ExcessItc: v })),
    },
  ];

  // ------------------------------------------------------------ Row 4 — any other payment (a list)
  type Other = AnnexureOtherPayment;
  const otherCols: GridColumn<Other>[] = [
    {
      key: 'description', header: 'Description', type: 'text', width: 300,
      value: (r) => r.description,
      onEdit: (r, e) => ({ ...r, description: e.text }),
    },
    {
      key: 'side', header: 'Nature', type: 'select', width: 130,
      options: [
        { value: 'output', label: 'Output tax', aliases: ['output', 'out', 'o'] },
        { value: 'input', label: 'Input tax credit', aliases: ['input', 'itc', 'in', 'i'] },
      ],
      value: (r) => r.side ?? 'output',
      onEdit: (r, e) => ({ ...r, side: e.text === 'input' ? 'input' : 'output' }),
      title: () => 'Where this payment is disclosed on the Payables & set-off step',
    },
    ...taxInCols<Other>((r) => ({ i: r.i, c: r.c, s: r.s, x: r.x }), (r, t) => ({ ...r, ...t }), { prefix: 'o', cess: true }),
    displayCol<Other>('total', 'Total', (r) => totalTax(tin(r))),
  ];

  // ------------------------------------------------------------ Total → DRC-03
  const positive = (_h: string, v: number) => (v > tol ? ('error' as const) : undefined);
  const hasAny = (t: { i: number; c: number; s: number; x: number }) => Math.abs(t.i) + Math.abs(t.c) + Math.abs(t.s) + Math.abs(t.x) > PAYABLE_EPS;
  // Extra rows after 4, numbered in turn: the same lines the Payables step discloses.
  const extra: FixedTaxRow[] = [];
  if (hasAny(w.cg186)) extra.push({ id: 'cg186', kind: 'computed', value: w.cg186, label: `${5 + extra.length}. Capital goods sold u/s 18(6): shortfall not yet reversed`, hint: 'Annexure-5 (Sales · Capital goods sold), input side', link: salesCg() });
  if (hasAny(w.rule4243)) extra.push({ id: 'rule4243', kind: 'computed', value: w.rule4243, label: `${5 + extra.length}. Rule 42 / 43 reversal still due, with interest u/s 50`, hint: 'ITC reco › Rule 42/43: final for the year less reversed in the GSTR-3Bs, input side' });
  if (w.c9c && hasAny(w.c9c)) extra.push({ id: 'c9c', kind: 'computed', value: w.c9c, label: `${5 + extra.length}. GSTR-9C Tables 11 / 16: additional amount payable above rows 1 and 3`, hint: 'GSTR-9C step: Table 11 above the clause 9 difference (output side), Table 16 above row 3 (input side)' });
  if (w.r86b && hasAny(w.r86b)) extra.push({ id: 'r86b', kind: 'computed', value: w.r86b, label: `${5 + extra.length}. Rule 86B: output tax to be paid in cash (above 99% from the credit ledger), with interest u/s 50`, hint: 'GSTR-9 › Rule 86B: months above ₹50 lakh with less than 1% of the output tax paid in cash, output side' });
  if (hasAny(w.prevExcess)) extra.push({ id: 'prevExcess', kind: 'computed', value: w.prevExcess, label: `${5 + extra.length}. Less: previous FY's excess tax already paid, adjusted in this year's GSTR-3B`, hint: 'The lines closed as “Previous FY excess tax adjusted”: row 1 holds it as payable, though last year paid it' });
  if (hasAny(w.drc03Bvp)) extra.push({ id: 'drc03Bvp', kind: 'computed', value: w.drc03Bvp, label: `${5 + extra.length}. Books-vs-portal lines closed as “Paid through DRC-03” (voluntary DRC-03)`, hint: 'Review › Differences: the tax of the lines closed as Paid through DRC-03, above what rows 1 to 4 already carry' });
  if (hasAny(w.autoInterest)) extra.push({ id: 'autoInterest', kind: 'computed', value: w.autoInterest, label: `${5 + extra.length}. Interest u/s 50 on late GSTR-3Bs, tax paid late or unpaid and excess ITC`, hint: 'Payables: each interest line with its working, output side and input side' });
  const sumRows: FixedTaxRow[] = [
    ...extra,
    { id: 'total', kind: 'computed', value: w.total, emphasis: true, label: `Total (${Array.from({ length: 4 + extra.length }, (_, i) => i + 1).join(' + ')})`, hint: 'Signed, as the sheet (D46)' },
    { id: 'payable', kind: 'computed', value: w.payable, label: 'DRC-03 payable', hint: 'Heads that come out positive, output side and input side taken apart (as on Payables)' },
    { id: 'excess', kind: 'computed', value: w.excessPaid, label: 'Excess paid — not payable by DRC-03', hint: 'Heads that come out negative, shown positive' },
    {
      id: 'already', kind: 'computed', value: w.alreadyPaid,
      label: 'Set off — DRC-03 / GSTR-3B', hint: 'From the set-off register on the Payables & set-off step: a DRC-03 in the system or a GSTR-3B effect with its copy',
      link: payablesRegister,
    },
    { id: 'balance', kind: 'computed', value: w.balance, emphasis: true, label: 'Balance to pay', tone: positive },
  ];

  const payable = totalTax(w.payable);
  const already = totalTax(w.alreadyPaid);
  const balance = totalTax(w.balance);
  const excess = totalTax(w.excessPaid);

  return (
    <SectionCard
      title="Annexure-3 — DRC-03 working"
      description="What remains to be paid through DRC-03 after the annual reconciliation."
      excelRef="ANNEXURE B39:G46"
      actions={<StepLink step="payables" className="text-xs">Set-off register</StepLink>}
    >
      <KpiStrip
        items={[
          { key: 'payable', label: 'DRC-03 payable', value: rupees(payable) },
          { key: 'already', label: 'Set off (DRC-03 / GSTR-3B)', value: rupees(already), tone: already > tol ? 'ok' : 'neutral' },
          { key: 'balance', label: 'Balance to pay', value: rupees(balance), tone: balance > tol ? 'error' : 'ok' },
          { key: 'excess', label: 'Excess paid', value: rupees(excess), hint: 'not payable by DRC-03', tone: excess > tol ? 'warn' : 'neutral' },
        ]}
      />

      <FixedTaxGrid rows={topRows} label="Annexure-3 rows 1 to 3" readOnly={readOnly} labelWidth={380} />
      <p className="text-[11px] text-muted-foreground">
        Row 1 follows{' '}
        <StepLink step="annexures" extra={{ [ANNEX_TAB_PARAM]: 'a1' }}>Annexure-1 paid &amp; payable</StepLink>; rows 2 and 3
        start from the suggestion (grey italics) — type over it to use your own figure. Table 12 is set on the{' '}
        <StepLink step="itc">ITC reco</StepLink> step.
      </p>

      <div className="space-y-1.5">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-primary/10 px-1 text-xs tabular-nums text-primary">4</span>
          Any other payment, to be specified
        </h4>
        <SheetGrid<Other>
          rows={A.a3Other}
          columns={otherCols}
          getRowId={(r) => r.id}
          onRowsChange={(rows) => update('annexures', (d) => ({ ...d, a3Other: rows }))}
          readOnly={readOnly}
          newRow={() => ({ id: newId(), description: '', side: 'output', ...zIn() })}
          canDelete
          addLabel="Add payment"
          emptyText="None. Add a line for any other tax to be paid through DRC-03, with what it is for."
          footer={
            A.a3Other.length
              ? [{ key: 'sum', label: 'Total — row 4', tone: 'total', cells: { ...taxFooter('o', w.other, true), total: totalTax(w.other) } }]
              : undefined
          }
          label="Annexure-3 row 4: any other payment"
        />
      </div>

      <h4 className="text-sm font-semibold text-foreground">Total and DRC-03 balance</h4>
      <FixedTaxGrid rows={sumRows} label="Annexure-3 total and DRC-03 balance" readOnly={readOnly} showNo={false} labelWidth={432} />

      <Note tone="position">
        The total keeps the sheet&apos;s signed sum; DRC-03 is payable only on heads that come out positive, output side and input
        side taken apart, and excess paid is shown separately. Annexure-3 and the{' '}
        <StepLink step="payables">set-off register</StepLink> are one register: the same lines, the same set-offs, the same balance.
        Row 2 defaults to nil and row 3 to Table 12 — the sheet types them (§6 item 7).
      </Note>

      {balance > tol && (
        <NextStepCard
          to={payablesHref}
          icon={<Wallet />}
          title="Pay the balance on Payables & set-off"
          description={`${rupees(balance)} still to pay; record the DRC-03 or a GSTR-3B effect with its copy`}
        />
      )}
    </SectionCard>
  );
};

export default Annexure3;
