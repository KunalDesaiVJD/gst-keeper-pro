import React, { useMemo } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InfoBanner } from '@/components/page';
import { itcPlain, list, type ItcPlainKey, type ItcPlainRow } from '@/lib/gstr9/itcPlain';
import { useWorkspace } from '../WorkspaceContext';
import { JustifyControl, Note, SectionCard } from '../ui';
import type { FigTarget } from '../figure/FigLink';
import { itcNextYear } from '../figure/targetsFinish';
import { dutiesLye, dutiesNetItc, itc6A1, itcTable7Tab, portal3bTotal, portalItc } from '../figure/targetsReco';
import { FigureTable, type FigRow } from './FigureTable';

const HEADS = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST / UTGST'], ['x', 'Cess']] as const;
type Head = (typeof HEADS)[number][0];

/** Where each line sits on the form, for staff who tie it to GSTR-9. */
const FORM: Partial<Record<ItcPlainKey, string>> = {
  g3b: 'Table 6A', lastYear: 'Table 6A1', reversed: 'Table 7I', claimed: 'Table 7J',
  next: 'Table 13', reversedNext: 'Table 12', drc03: 'Payables',
};

/**
 * ITC reco in plain words (Kunal, 30 Dec 2026; docs §49): the books, the GSTR-3B, the difference and what happens to
 * it. The figures and the reason are the working's own (itcPlain.ts); the full working opens under it.
 */
export const ItcPlainCard: React.FC<{ fullOpen: boolean; onToggleFull: () => void }> = ({ fullOpen, onToggleFull }) => {
  const { docs, workings: w, financialYear } = useWorkspace();
  const p = useMemo(() => itcPlain(w), [w]);
  const heads = HEADS.filter(([h]) => h !== 'x' || [...p.figures, ...p.difference, ...p.outcome].some((r) => Math.abs(r.value.x) > 0.004));
  const line = w.diffs.some((d) => d.key === 'itc.books');

  const linkOf = (key: ItcPlainKey, h: Head): FigTarget | undefined => {
    if (key === 'bookLedger' || (key === 'books' && !p.figures.some((r) => r.key === 'bookLedger'))) return dutiesNetItc(h);
    if (key === 'g3b' || (key === 'claimed' && !p.figures.some((r) => r.key === 'g3b'))) return w.g9.t6ASource === 'gstr9' ? portalItc('t6A', h) : w.g9.t6ASource === 'monthly_3b' ? portal3bTotal('itc4aTotal', h) : undefined;
    if (key === 'lastYear') return docs.gstr9.t6A1 != null ? itc6A1(h) : dutiesLye(h);
    if (key === 'reversed') return itcTable7Tab;
    if (key === 'next') return itcNextYear('t13', h);
    if (key === 'reversedNext') return itcNextYear('t12', h);
    if (key === 'drc03') return { step: 'payables', label: 'Payables' };
    return undefined;
  };
  const toRow = (r: ItcPlainRow, i: number, all: ItcPlainRow[]): FigRow => {
    const settles = p.outcome.includes(r) || p.difference.includes(r);
    return {
      key: r.key,
      label: r.label,
      kind: r.kind,
      // A head this line has nothing on shows a dash, so the figures that matter stand out.
      values: Object.fromEntries(HEADS.map(([h]) => [h, settles && Math.abs(r.value[h]) < 0.005 ? null : r.value[h]])),
      links: Object.fromEntries(HEADS.map(([h]) => [h, linkOf(r.key, h)])),
      cells: { form: <span className="text-xs font-normal text-muted-foreground">{FORM[r.key] ?? ''}</span> },
      tones: r.key === 'open' ? Object.fromEntries(HEADS.map(([h]) => [h, 'error' as const])) : undefined,
      status: line && p.difference.includes(r) && i === all.length - 1 ? <JustifyControl lineKey="itc.books" /> : undefined,
    };
  };
  const rows: FigRow[] = [
    ...p.figures.map(toRow),
    ...p.difference.map(toRow),
    ...(p.outcome.length ? [{ key: 'h', kind: 'heading' as const, label: 'What happens to the difference' }, ...p.outcome.map(toRow)] : []),
  ];

  const stops = p.todo.filter((t) => t.tone === 'stop');
  const dos = p.todo.filter((t) => t.tone === 'do');

  return (
    <SectionCard
      title={`ITC of FY ${financialYear}: books and GSTR-3B`}
      actions={
        <Button type="button" size="sm" variant="outline" aria-expanded={fullOpen} onClick={onToggleFull}>
          {fullOpen ? <ChevronUp className="mr-1 h-3.5 w-3.5" /> : <ChevronDown className="mr-1 h-3.5 w-3.5" />}
          {fullOpen ? 'Hide full working' : 'Show full working (Tables 6 & 7)'}
        </Button>
      }
    >
      {w.ctx.noItcBuilder && <Note>This builder is on the no-ITC scheme: nil ITC is expected, and a difference here needs no reason.</Note>}
      {stops.length > 0 && (
        <InfoBanner tone="error" className="py-1.5 text-xs" lead="Sign-off waits for this.">{stops.map((t) => t.text).join(' ')}</InfoBanner>
      )}
      {dos.length > 0 && (
        <InfoBanner tone="warn" className="py-1.5 text-xs" lead="Still to do:">{dos.map((t) => t.text).join(' ')}</InfoBanner>
      )}
      {!p.todo.length && !w.ctx.noItcBuilder && (
        <InfoBanner tone="ok" className="py-1.5 text-xs" lead={p.ties ? 'The books and the GSTR-3B agree.' : 'The difference is explained.'}>Nothing left to do here.</InfoBanner>
      )}
      {p.words.length > 0 && (
        <ul className="space-y-0.5 text-sm">{p.words.map((t) => <li key={t}>{t}</li>)}</ul>
      )}
      <FigureTable
        label="ITC in plain words"
        firstHeader="Particulars"
        columns={[...heads.map(([h, n]) => ({ key: h, header: n, width: 130 })), { key: 'form', header: 'Where', width: 100 }]}
        rows={rows}
        labelWidth={300}
      />
      {p.payablesGap && (
        <Note tone="warn">Payables does not carry the same DRC-03 amount as the reason: it differs by {list(p.payablesGap)}. Check Annexure-3 row 3.</Note>
      )}
    </SectionCard>
  );
};

export default ItcPlainCard;
