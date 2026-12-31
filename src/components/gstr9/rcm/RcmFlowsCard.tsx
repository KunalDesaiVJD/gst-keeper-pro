import { noItcRule, rcmWithoutItc } from '@/lib/gstr9/noItcBuilder';
import React from 'react';
import { Badge } from '@/components/gstr9/badge';
import type { RcmItcTable } from '@/lib/gstr9/types';
import { MatrixTable, SectionCard, type MatrixHead, type MatrixRow } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { categoryName, ITC_TABLE_LABEL, itcTableOf, nextFY } from './rcmShared';
import { portalG9T4, rcmItcAt, rcmPartA, rcmPartB } from '../figure/targetsData';

const Src: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">{children}</Badge>
);

const Code: React.FC<{ children: React.ReactNode }> = ({ children }) => <span className="whitespace-nowrap">{children}</span>;

/** Where the RCM figures of this step land in the returns and annexures (read-only). */
const RcmFlowsCard: React.FC = () => {
  const { docs, workings, financialYear } = useWorkspace();
  const W = workings.rcm;
  const no9c = workings.ctx.no9c;
  const noItc = noItcRule(workings.ctx);
  const cats = noItc ? rcmWithoutItc(docs.rcm.categories) : docs.rcm.categories;
  const namesIn = (t: RcmItcTable) => cats.filter((c) => itcTableOf(c.itcTable) === t).map(categoryName).join(', ');

  // The ITC is Part A shared over the expenses (rcmAsPaid); 9C P leaves out the expenses with no ITC.
  const some = (t: object) => Object.values(t).some((v) => Math.abs(Number(v) || 0) > 0.004);
  const unpaid = some(W.unpaidItc);
  const onPortal = W.itcBasis === 'portal';
  const tables: RcmItcTable[] = ['6C', '6D', '6F', 'none'];
  const itcRows: MatrixRow[] = tables
    // 6C always shows (the default); 6D / 6F / No ITC only when an expense is set to them.
    .filter((t) => (t === '6C' && !noItc) || cats.some((c) => itcTableOf(c.itcTable) === t))
    .map((t) => ({
      key: t,
      code: t === 'none' ? 'No ITC' : t,
      label: t === 'none' ? ITC_TABLE_LABEL[t] : `GSTR-9 — ${ITC_TABLE_LABEL[t]}`,
      value: W.byItcTable[t],
      note: namesIn(t) ? <Src>{namesIn(t)}</Src> : <Src>{onPortal ? 'Part A · portal' : 'Part B · books'}</Src>,
    }));

  const rows: MatrixRow[] = [
    {
      key: '4G',
      code: '4G',
      label: 'GSTR-9 — inward supplies on which tax is paid on reverse charge',
      value: workings.g9.t4.G,
      link: (h) => (W.partASource === 'gstr9' ? portalG9T4('rchrg', h) : rcmPartA('total', h)),
      note: <Src>{W.partASource === 'gstr9' ? 'Part A · GSTR-9 4G' : 'Part A · portal'}</Src>,
    },
    ...itcRows,
    ...(unpaid ? [{
      key: 'unpaid',
      code: <Code>Next FY</Code>,
      label: `RCM not paid in this FY’s GSTR-3Bs: no ITC in this GSTR-9${no9c ? '' : ' / 9C'}, available in FY ${nextFY(financialYear)} only if paid in its GSTR-3B`,
      value: W.unpaidItc,
      note: <Src>{cats.filter((c) => W.unpaid.byCategory[c.id] && itcTableOf(c.itcTable) !== 'none').map(categoryName).join(', ')}</Src>,
    }] : []),
    { key: 'ann1D', code: <Code>Ann-1 D</Code>, label: 'Annexure-1 — tax paid on RCM as per books', value: workings.ann1.D, note: <Src>Part B · books</Src>, link: (h) => rcmPartB('total', `b.${h}`) },
    ...(no9c ? [] : [{ key: 'c14P', code: <Code>9C P</Code>, label: 'GSTR-9C expense heads — any other expense 1 (RCM)', value: workings.c14.rows.P, note: <Src>{onPortal ? 'Part A · portal' : unpaid ? 'Part B, paid in the year' : 'Part B · books'}</Src>, link: (h: MatrixHead) => rcmItcAt(W, h) }]),
    {
      key: 'ann3',
      code: <Code>Ann-3 2</Code>,
      label: 'Annexure-3 — RCM to be paid (DRC-03)',
      value: workings.ann3.rcmToPay,
      note: <Src>{docs.annexures.a3RcmToPay === null || docs.annexures.a3RcmToPay === undefined ? 'Suggested: books above portal' : 'Typed in Annexures'}</Src>,
    },
  ];

  return (
    <SectionCard
      title="Where RCM flows"
      description="Read-only — these follow from Part A and Part B. Change the figures on those tabs, not in the forms."
      excelRef={`GSTR-9 F13 · GSTR-9 row 49 · ANNEXURE D12 / D43${no9c ? '' : ' · GSTR 9C D25'}`}
    >
      <MatrixTable label="Where the RCM figures are reported" rows={rows} heads={['t', 'i', 'c', 's', 'x']} headLabels={{ t: 'Value' }} />
    </SectionCard>
  );
};

export default RcmFlowsCard;
