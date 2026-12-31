import { NO_ITC_NOTE, noItcRule } from '@/lib/gstr9/noItcBuilder';
import React, { useEffect, useMemo, useRef } from 'react';
import { ChevronDown, ChevronUp, Loader2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InfoBanner } from '@/components/page';
import { itcPlain, list, type ItcPlainKey } from '@/lib/gstr9/itcPlain';
import type { CaseRow } from '@/lib/gstr9/itcCase';
import { useWorkspace } from '../WorkspaceContext';
import { JustifyControl, Note, SectionCard } from '../ui';
import type { FigTarget } from '../figure/FigLink';
import { itcNextYear } from '../figure/targetsFinish';
import { dutiesLye, dutiesNetItc, itc6A1, itcTable7Tab, portal3bTotal, portalItc } from '../figure/targetsReco';
import { FigureTable, type FigColumn, type FigRow } from './FigureTable';
import { LawRefs, RemarkVerdicts } from './RemarkVerdicts';
import { outdatedText, useItcCase } from './useItcCase';

type Head = 'i' | 'c' | 's' | 'x';
const TAX_HEADS: Head[] = ['i', 'c', 's', 'x'];

/**
 * The ITC table of this client (Kunal, 30 Dec 2026; docs §49 and §51): the books, the GSTR-3B, the difference and what
 * happens to it, with the logic and the law of every row and a verdict on every remark. Every amount is the working's
 * own (itcCase.ts); the GST Assistant chooses the extra parts and columns and writes the words, checked by the app.
 */
export const ItcPlainCard: React.FC<{ fullOpen: boolean; onToggleFull: () => void; full: React.ReactNode }> = ({ fullOpen, onToggleFull, full }) => {
  const { docs, workings: w, financialYear } = useWorkspace();
  const p = useMemo(() => itcPlain(w), [w]);
  const c = useItcCase();
  const { view } = c;
  const line = w.diffs.some((d) => d.key === 'itc.books');
  // The full working opens under this table, so a click on the button brings it into view (it looked as if nothing happened).
  const fullRef = useRef<HTMLDivElement | null>(null);
  const topRef = useRef<HTMLDivElement | null>(null);
  const clicked = useRef(false);
  const toggle = () => { clicked.current = true; onToggleFull(); };
  const wasOpen = useRef(fullOpen);
  useEffect(() => {
    if (wasOpen.current === fullOpen) return;
    wasOpen.current = fullOpen;
    if (fullOpen && clicked.current) fullRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    // Folded from its own button: back to this table, never left somewhere down the page.
    if (!fullOpen && (topRef.current?.getBoundingClientRect().top ?? 0) < 0) topRef.current?.scrollIntoView({ block: 'start' });
    clicked.current = false;
  }, [fullOpen]);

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
  const heads: Head[] = view.csSame ? ['i', 'c', 'x'] : TAX_HEADS;
  const lastDiff = [...view.rows].reverse().find((r) => r.section === 'difference')?.id;
  const toRow = (r: CaseRow & { refs: (typeof view.rows)[number]['refs'] }): FigRow => {
    // A head this line has nothing on shows a dash, so the figures that matter stand out.
    const dash = r.section !== 'figures';
    return {
      key: r.id,
      label: r.label,
      kind: r.kind,
      values: {
        ...Object.fromEntries(heads.map((h) => [h, dash && Math.abs(r.value[h]) < 0.005 ? null : r.value[h]])),
        total: TAX_HEADS.reduce((a, h) => a + r.value[h], 0),
      },
      links: r.block === 'main' ? Object.fromEntries(heads.map((h) => [h, linkOf(r.id as ItcPlainKey, h)])) : undefined,
      cells: {
        logic: <span className="block text-xs leading-snug text-foreground">{r.logic}</span>,
        law: <LawRefs refs={r.refs} />,
        where: <span className="text-xs font-normal text-muted-foreground">{r.where ?? ''}</span>,
      },
      tones: r.id === 'open' || (r.id === 'p.balance' && TAX_HEADS.some((h) => r.value[h] > w.tolerance)) ? Object.fromEntries(heads.map((h) => [h, 'error' as const])) : undefined,
      status: line && r.id === lastDiff ? <JustifyControl lineKey="itc.books" /> : undefined,
    };
  };
  const of = (s: CaseRow['section'], block = 'main') => view.rows.filter((r) => r.section === s && r.block === block).map(toRow);
  const outcome = of('outcome');
  const rows: FigRow[] = [
    ...of('figures'),
    ...of('difference'),
    ...(outcome.length ? [{ key: 'h', kind: 'heading' as const, label: 'What happens to the difference' }, ...outcome] : []),
    ...view.blocks.flatMap((b) => [{ key: `h.${b.id}`, kind: 'heading' as const, label: b.title }, ...of('detail', b.id)]),
  ];
  const columns: FigColumn[] = [
    ...view.heads.map((h) => ({ key: h.key, header: h.label, width: 116 })),
    ...(view.columns.includes('total') ? [{ key: 'total', header: 'Total tax', width: 116 }] : []),
    { key: 'logic', header: 'Logic', width: 260, text: true },
    { key: 'law', header: 'Law', width: 150, text: true },
    ...(view.columns.includes('where') ? [{ key: 'where', header: 'Where', width: 90, text: true }] : []),
  ];

  const stops = p.todo.filter((t) => t.tone === 'stop');
  const dos = p.todo.filter((t) => t.tone === 'do').map((t) => t.text);

  return (
    <SectionCard
      title={`ITC of FY ${financialYear}: books and GSTR-3B`}
      description={
        c.state === 'working' ? 'The assistant is preparing this table for this client.'
          : c.state === 'ready' && c.saved ? `Prepared by AI for this client${c.saved.by ? `, asked by ${c.saved.by}` : ''}. Every amount is from the working.`
            : c.state === 'loading' ? 'Every amount is from the working.'
              : 'The app’s own table and checks. Every amount is from the working.'
      }
      actions={
        <>
          {c.state === 'working' && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Preparing</span>}
          {c.ask && (
            <Button type="button" size="sm" variant="outline" onClick={c.ask} title={c.state === 'ready' ? 'Nothing has changed since this was prepared' : undefined}>
              <Sparkles className="mr-1 h-3.5 w-3.5" />{c.state === 'ready' || c.outdated ? 'Prepare again' : 'Prepare with AI'}
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" aria-expanded={fullOpen} aria-controls="itc-full-working" onClick={toggle}>
            {fullOpen ? <ChevronUp className="mr-1 h-3.5 w-3.5" /> : <ChevronDown className="mr-1 h-3.5 w-3.5" />}
            {fullOpen ? 'Hide full working' : 'Show full working (Tables 6 & 7)'}
          </Button>
        </>
      }
    >
      {w.ctx.noItcBuilder && <Note>{noItcRule(w.ctx) ? NO_ITC_NOTE : 'This builder is on the no-ITC scheme. The working was locked under the earlier rule, so its figures stay as reviewed.'}</Note>}
      {stops.length > 0 && (
        <InfoBanner tone="error" className="py-1.5 text-xs" lead="Sign-off waits for this.">{stops.map((t) => t.text).join(' ')}</InfoBanner>
      )}
      {dos.length > 0 && (
        <InfoBanner tone="warn" className="py-1.5 text-xs" lead="Still to do:">{dos.join(' ')}</InfoBanner>
      )}
      {!p.todo.length && !dos.length && !(w.ctx.noItcBuilder && !p.ties) && view.verdicts.every((v) => v.verdict === 'allowed' || v.verdict === null) && (
        <InfoBanner tone="ok" className="py-1.5 text-xs" lead={p.ties ? 'The books and the GSTR-3B agree.' : 'The difference is explained.'}>Nothing left to do here.</InfoBanner>
      )}
      {c.itcCase.toPull && <p className="text-xs text-muted-foreground">{c.itcCase.toPull}</p>}
      {c.outdated && c.state === 'rules' && (
        <InfoBanner tone="warn" className="py-1.5 text-xs" lead="The AI table is out of date.">{outdatedText(c.outdated)}</InfoBanner>
      )}
      {c.error && <Note tone="warn">The AI could not prepare this table, so it shows the app&rsquo;s own logic and checks. {c.error}</Note>}
      {view.summary ? <p className="text-sm">{view.summary}</p> : p.words.length > 0 && (
        <ul className="space-y-0.5 text-sm">{p.words.map((t) => <li key={t}>{t}</li>)}</ul>
      )}
      <div ref={topRef} className="scroll-mt-28">
        <FigureTable label="ITC in plain words" firstHeader="Particulars" columns={columns} rows={rows} labelWidth={240} />
      </div>
      <div ref={fullRef} id="itc-full-working" className="scroll-mt-28">{fullOpen && full}</div>
      {p.payablesGap && (
        <Note tone="warn">Payables does not carry the same DRC-03 amount as the reason: it differs by {list(p.payablesGap)}. Check Annexure-3 row 3.</Note>
      )}
      <RemarkVerdicts verdicts={view.verdicts} />
    </SectionCard>
  );
};

export default ItcPlainCard;
