import React from 'react';
import { StepNotice } from '../notices/StepNotices';
import { Badge } from '@/components/gstr9/badge';
import { useWorkspace } from '../WorkspaceContext';
import { MatrixTable, Note, SectionCard, SourceChip, type MatrixRow } from '../ui';
import { StepLink } from './StepLink';
import { dtiFooter, dutiesLye, dutiesSuspended, dutiesSuspendedNet, g9Row, itcWorkingLine, portal3bTotal, portalItc, salesCg } from '../figure/targetsFinish';

type TaxHead = 'i' | 'c' | 's' | 'x';
const tax = (h: string): h is TaxHead => h === 'i' || h === 'c' || h === 's' || h === 'x';

const Muted: React.FC<{ children: React.ReactNode }> = ({ children }) => <span className="text-[11px] text-muted-foreground">{children}</span>;

const Annexure2: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const w = workings.ann2;
  const src = workings.g9.t6ASource;

  const sixA =
    src === 'gstr9' ? (
      <SourceChip meta={docs.portal.gstr9Meta} />
    ) : src === 'monthly_3b' ? (
      <Badge variant="info" className="text-[10px] font-normal">Σ 4A of as-filed 3B</Badge>
    ) : (
      <SourceChip meta={null} />
    );

  // Figure links (figure/targetsFinish.ts): each carried line opens the row it is read from.
  const link6A = src === 'monthly_3b' ? (h: 't' | TaxHead) => portal3bTotal('itc4aTotal', h) : src === 'gstr9' ? (h: 't' | TaxHead) => portalItc('t6A', h) : (h: 't' | TaxHead) => g9Row('6', '6A', h);
  const rows: MatrixRow[] = [
    { key: 'A', code: 'A', label: 'Dr. balance of ITC ledger', value: w.A, link: (h) => (tax(h) ? dtiFooter('total', 'purchase', h) : undefined), note: <Muted>Duties &amp; Taxes · purchases</Muted> },
    { key: 'A1', code: 'A1', label: 'RCM — ITC', value: w.A1, link: (h) => (tax(h) ? dtiFooter('rcm', 'net', h) : undefined), note: <Muted>{workings.rcm.itcBasis === 'portal' ? 'RCM · Part A' : 'RCM · Part B'}</Muted> },
    { key: 'A2', code: 'A2', label: 'Debit notes', value: w.A2, link: (h) => (tax(h) ? dtiFooter('total', 'debitNote', h) : undefined) },
    ...(w.A3.i || w.A3.c || w.A3.s || w.A3.x
      ? [{ key: 'A3', code: 'A3', label: 's.18(6) reversal on capital goods sold, not yet in the ITC ledger (Annexure-5)', value: w.A3, link: salesCg(), note: <Muted>Sales · Capital goods sold</Muted> } as MatrixRow]
      : []),
    ...(w.A4.i || w.A4.c || w.A4.s || w.A4.x
      ? [{ key: 'A4', code: 'A4', label: 'Previous-year ITC also booked in this year\'s months (GSTR-9 6A1, so not in 7J)', value: w.A4, link: dutiesLye } as MatrixRow]
      : []),
    ...(w.A5.i || w.A5.c || w.A5.s || w.A5.x
      ? [{ key: 'A5', code: 'A5', label: workings.ctx.noItcBuilder ? 'Reversal in full of the books\' ITC (no-ITC scheme, in Table 7)' : 'Residential-area reversal of the books\' ITC (Rule 42 / 43, in Table 7)', value: w.A5 } as MatrixRow]
      : []),
    ...(w.A7.i || w.A7.c || w.A7.s || w.A7.x
      ? [{ key: 'A7', code: 'A7', label: 'Rule 42 / 43 reversal in Table 7 (out of 7J)', value: w.A7 } as MatrixRow]
      : []),
    ...(w.A6.i || w.A6.c || w.A6.s || w.A6.x
      ? [{ key: 'A6', code: 'A6', label: 'This year\'s ITC reversed at BU (out of 7J)', value: w.A6 } as MatrixRow]
      : []),
    { key: 'B', code: 'B', label: 'Other adjustment in Dr./Cr. side (suspended ITC, net)', value: w.B, link: dutiesSuspendedNet },
    { key: 'C', code: 'C', label: `Net ITC availed (A + A1 − A2 − A3 − A4${w.A5.i || w.A5.c || w.A5.s || w.A5.x ? ' − A5' : ''}${w.A6.i || w.A6.c || w.A6.s || w.A6.x ? ' − A6' : ''}${w.A7.i || w.A7.c || w.A7.s || w.A7.x ? ' − A7' : ''} − B)`, value: w.C, total: true },
    {
      key: 'D', code: 'D', label: 'ITC of this year claimed in next year (7J − books) — effect in Tables 12 & 13', value: w.D, signed: true, link: (h) => itcWorkingLine('res', h),
      note: <StepLink step="itc" className="text-[11px]">ITC reco</StepLink>,
    },
    { key: 'E', code: 'E', label: 'Total (C + D)', value: w.E, total: true },
    { key: 'F', code: 'F', label: 'As per portal — Table 6A (includes previous-year ITC claimed this year)', value: w.F, link: link6A, note: sixA },
    { key: 'G1', code: 'G1', label: 'Reversal as per 7H1', value: w.G1, link: (h) => dutiesSuspended('rev', h) },
    { key: 'G2', code: 'G2', label: 'Other Table 7 reversals (7A–7G and further 7H lines)', value: w.G2, link: (h) => ({ ...g9Row('7', '7I', h), label: 'GSTR-9 › Table 7 (7I less 7H1)' }), note: <Muted>firm position</Muted> },
    { key: 'H', code: 'H', label: 'ITC of previous year claimed this year (Last Year Effect)', value: w.H, link: dutiesLye },
    ...(w.H1.i || w.H1.c || w.H1.s || w.H1.x
      ? [{ key: 'H1', code: 'H1', label: 'Earlier years\' ITC reversed at BU inside 4(A)(5), a minus in F', value: w.H1 } as MatrixRow]
      : []),
    { key: 'I', code: 'I', label: `Net ITC (F − G1 − G2 − H${w.H1.i || w.H1.c || w.H1.s || w.H1.x ? ' + H1' : ''})`, value: w.I, total: true },
    { key: 'J', code: 'J', label: 'Excess ITC claimed / to be claimed (E − I)', value: w.J, total: true, signed: true, diffKey: 'ann2.J' },
  ];

  return (
    <SectionCard
      title="Annexure-2 — ITC reconciliation"
      description="ITC as per the books' ledgers against ITC availed on the portal (6A), net of reversals and previous-year ITC."
      excelRef="ANNEXURE B23:F37"
    >
      {workings.ctx.noItcBuilder && (
        <Note tone="info">Builder on the NO_ITC scheme — zero ITC is expected, so J is shown for information only.</Note>
      )}
      {src === 'none' && (
        <StepNotice id="no6a" level="todo" short="6A is not fetched" lead="6A is not fetched" action={<StepLink step="portal">Portal data</StepLink>}>
          (neither the GSTR-9 system-computed figures nor the as-filed GSTR-3B), so F is 0.
        </StepNotice>
      )}
      <MatrixTable rows={rows} heads={['i', 'c', 's', 'x']} label="Annexure-2 ITC reconciliation" />
      <p className="text-[11px] text-muted-foreground">
        J above 0: ITC in the books not yet claimed on the portal. J below 0: claimed on the portal in excess of the books.
      </p>
      <Note tone="position">
        G deducts all of Table 7 — G1 is 7H1, G2 the rest. The sheet deducted 7H1 only, so its J always showed −(7A…7G) and was
        overridden by hand; now J is 0 when Last Year Effect = 6A1 (§6 item 5). D uses the books ITC net of Last Year Effect
        (D&amp;T-INPUT U26), not U24 (§6 item 3).
      </Note>
    </SectionCard>
  );
};

export default Annexure2;
