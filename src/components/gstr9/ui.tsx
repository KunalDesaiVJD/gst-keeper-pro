import React, { useMemo, useState } from 'react';
import { StepNotice } from './notices/StepNotices';
import { RemarkEffectPanel } from './remarks/RemarkEffectPanel';
import { AnswersTooNote, OtherSideHint, SameAmountOffers, SharedRemarkCard } from './remarks/SharedRemarkCard';
import { RemarkTallyMark, RemarkTallyNote } from './remarks/RemarkTallyNote';
import { useRemarkEffects } from './remarks/useRemarkEffects';
import { AlertTriangle, CheckCircle2, CircleDot, EqualApproximately, Info, MessageSquareText, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { figAnchor } from '@/lib/gstr9/figureLinks';
import { VARIANCE_CELL_CLASS, varianceTitle } from '@/lib/gstr9/varianceStyle';
import { FigLink, type FigTarget } from './figure/FigLink';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { diffStatus, explainedWords, G9_PROVISIONAL_NOTE, MONTH_LABEL, untiedReason } from '@/lib/gstr9/engine';
import type { DiffLine, DiffStatusKind } from '@/lib/gstr9/engine';
import type { BvpDisposition, BvpSplitPart, MonthKey, PortalMeta, Tax, ValTax } from '@/lib/gstr9/types';
import { saysWhy } from '@/lib/gstr9/itcStop';
import { headsNotAsked } from '@/lib/gstr9/yearTotal';
import { BVP_LABEL, bvpDispositionsFor, dispositionOf, isItcLine, isPrevFyLine, isYearTotalLine, itcAbove, itcPartShown, itcPartsOpened, itcSideOf, splitOf, splitPartFill } from '@/lib/gstr9/bvpRule';
import { fmtMoney } from './grid/money';
import { blanksWhy } from '@/lib/gstr9/remarkBlanks';
import { remarkStop } from '@/lib/gstr9/remarkRules';
import { RemarkGuideNote, RemarkRulesNote } from './remarks/RemarkRules';
import { sharedText } from '@/lib/gstr9/sharedRemarks';
import { GSTR9C_LINKED_REASONS, isGstr9cLine } from '@/lib/gstr9/linkedReasons';
import { PERSON_ONLY } from '@/lib/assistant/fill';
import { useWorkspace } from './WorkspaceContext';
import { useGoStep } from './gstr9form/hooks';
import { G9TieGuideView } from './gstr9c/G9TieGuide';
import { isG9TieKey } from '@/lib/gstr9/g9TieGuide';
import { Gstr1aPointer, PrevFyPointer, isGstr1aLine } from './reco/Gstr1aGuide';

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export const SectionCard: React.FC<{
  title: React.ReactNode;
  description?: React.ReactNode;
  /** The Excel sheet / cells this section reproduces, e.g. "PL-OUTPUT rows 10–33". */
  excelRef?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({ title, description, excelRef, actions, children, className }) => (
  <Card className={className}>
    <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-x-3 gap-y-1.5 space-y-0 px-4 pb-2 pt-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <CardTitle className="text-[15px] leading-snug">{title}</CardTitle>
        {(description || excelRef) && (
          <CardDescription className="text-xs leading-snug">
            {description}
            {excelRef && <span className="ml-1 break-words rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:whitespace-nowrap">Excel: {excelRef}</span>}
          </CardDescription>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </CardHeader>
    <CardContent className="space-y-2.5 px-4 pb-3">{children}</CardContent>
  </Card>
);

/**
 * A note beside a table. Information and firm-position notes start folded to
 * one line (with "more" when there is more), so they don't push the figures
 * off the screen; warnings always show in full.
 */
export const Note: React.FC<{ tone?: 'info' | 'warn' | 'position'; children: React.ReactNode; className?: string; open?: boolean }> = ({ tone = 'info', children, className, open: startOpen }) => {
  const foldable = tone !== 'warn';
  const [open, setOpen] = useState(!!startOpen || !foldable);
  const [overflows, setOverflows] = useState(false);
  const textRef = React.useRef<HTMLDivElement | null>(null);
  React.useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || !foldable) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [foldable, open, children]);
  // A firm position is background: one quiet link until it is asked for (§71).
  if (tone === 'position' && !open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        className={cn('flex items-center gap-1 rounded text-[11px] text-muted-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
      >
        <Info className="h-3 w-3 shrink-0" aria-hidden /> How this is worked: firm position
      </button>
    );
  }
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs',
        tone === 'info' && 'border-info/30 bg-info/5 text-foreground',
        tone === 'warn' && 'border-warning/40 bg-warning/10 text-foreground',
        tone === 'position' && 'border-primary/30 bg-primary/5 text-foreground',
        className,
      )}
    >
      {tone === 'warn' ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" /> : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-info" />}
      <div ref={textRef} className={cn('min-w-0 flex-1', foldable && !open && 'line-clamp-1')}>
        {tone === 'position' && <span className="font-semibold">Firm position: </span>}
        {children}
      </div>
      {foldable && (overflows || open) && !startOpen && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="shrink-0 rounded px-1 text-[11px] font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={open}
        >
          {open ? 'less' : 'more'}
        </button>
      )}
    </div>
  );
};

export const KpiTile: React.FC<{ label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'ok' | 'warn' | 'error' | 'neutral' }> = ({ label, value, hint, tone = 'neutral' }) => (
  <div
    className={cn(
      'rounded-lg border bg-card px-3 py-1.5',
      tone === 'ok' && 'border-success/40',
      tone === 'warn' && 'border-warning/50',
      tone === 'error' && 'border-destructive/40',
    )}
  >
    <div className="truncate text-xs font-medium text-muted-foreground" title={label}>{label}</div>
    <div className={cn('text-lg font-semibold leading-tight tabular-nums', tone === 'error' && 'text-destructive-strong', tone === 'ok' && 'text-success-strong')}>{value}</div>
    {hint && <div className="truncate text-xs leading-tight text-muted-foreground" title={typeof hint === 'string' ? hint : undefined}>{hint}</div>}
  </div>
);

export const Money: React.FC<{ value: number | null | undefined; className?: string; signed?: boolean }> = ({ value, className, signed }) => (
  <span className={cn('tabular-nums', signed && value !== null && value !== undefined && value < -0.004 && 'text-destructive-strong', className)}>
    {fmtMoney(value ?? 0)}
  </span>
);

// ---------------------------------------------------------------------------
// Source of a portal figure
// ---------------------------------------------------------------------------

const SOURCE_LABEL: Record<string, string> = {
  extension: 'Portal',
  upload: 'Uploaded',
  as_filed_3b: 'As-filed 3B',
  manual: 'Typed',
};

export const SourceChip: React.FC<{ meta?: PortalMeta | null; manual?: boolean; className?: string; /** The quarter-end month whose quarterly GSTR-3B covers this one. */ coveredBy?: MonthKey | null }> = ({ meta, manual, className, coveredBy }) => {
  const src = manual ? 'manual' : meta?.source ?? null;
  if (!src && coveredBy) {
    return <Badge variant="outline" className={cn('text-[10px] font-normal', className)} title={`Filed quarterly: this month is in the ${MONTH_LABEL[coveredBy]} GSTR-3B`}>In {MONTH_LABEL[coveredBy]} 3B</Badge>;
  }
  if (!src) return <Badge variant="outline" className={cn('text-[10px] font-normal text-muted-foreground', className)}>Not fetched</Badge>;
  const detail = [
    meta?.fetchedAt && `fetched ${new Date(meta.fetchedAt).toLocaleString('en-IN')}`,
    meta?.arn && `ARN ${meta.arn}`,
    meta?.filedDate && `filed ${meta.filedDate}`,
    meta?.status,
  ].filter(Boolean).join(' · ');
  const chip = (
    <Badge variant={src === 'manual' ? 'secondary' : 'info'} className={cn('text-[10px] font-normal', className)}>
      {SOURCE_LABEL[src] ?? src}
    </Badge>
  );
  if (!detail) return chip;
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild><span>{chip}</span></TooltipTrigger>
        {/* Portalled so a chip inside a scrolling grid isn't clipped. */}
        <TooltipPrimitive.Portal>
          <TooltipContent className="text-xs">{detail}</TooltipContent>
        </TooltipPrimitive.Portal>
      </Tooltip>
    </TooltipProvider>
  );
};

// ---------------------------------------------------------------------------
// Differences and justifications
// ---------------------------------------------------------------------------

export const useDiffLine = (key: string): DiffLine | undefined => {
  const { workings } = useWorkspace();
  return useMemo(() => workings.diffs.find((d) => d.key === key), [workings.diffs, key]);
};

/** Tax heads of a figure, e.g. "CGST 5,07,518.00 · SGST 5,07,518.00" (nil heads left out). */
const diffSummaryOf = (v: ValTax): string =>
  (['i', 'c', 's', 'x'] as const).filter((h) => Math.abs(v[h]) > 0.004).map((h) => `${{ i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' }[h]} ${fmtMoney(v[h])}`).join(' · ') || '0.00';

const diffSummary = (d: DiffLine): string => {
  const parts: string[] = [];
  if (d.hasTaxable && Math.abs(d.diff.t) > 0.004) parts.push(`Value ${fmtMoney(d.diff.t)}`);
  if (d.hasTax) {
    (['i', 'c', 's', 'x'] as const).forEach((h) => {
      if (Math.abs(d.diff[h]) > 0.004) parts.push(`${{ i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' }[h]} ${fmtMoney(d.diff[h])}`);
    });
  }
  return parts.join(' · ') || 'No difference';
};

// ── Split across reasons (18 Dec 2026) ──────────────────────────────────────────────
type SplitKey = 't' | 'i' | 'c' | 's' | 'x';
const SPLIT_HEAD: Record<SplitKey, string> = { t: 'Value', i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' };
/** The figures a split can place: value (when the line has one) and the tax heads that differ. */
const splitKeys = (r: ValTax, d: DiffLine): SplitKey[] => [
  ...(d.hasTaxable && Math.abs(r.t) > 0.004 ? (['t'] as const) : []),
  ...(d.hasTax ? (['i', 'c', 's', 'x'] as const).filter((h) => Math.abs(r[h]) > 0.004) : []),
];
/** Those a split must place: paise within the tolerance need no reason, as on any line (30 Dec 2026, Softqube). */
const splitAsked = (r: ValTax, d: DiffLine, tolerance: number): SplitKey[] => splitKeys(r, d).filter((k) => Math.abs(r[k]) > tolerance + 1e-9);
const r2 = (n: number) => Math.round(n * 100) / 100;
/** The difference a line's box places: the year's input tax shows the heads 7J vs books asks too (29 Dec 2026, docs §41). */
export const boxOf = (d: DiffLine): ValTax => d.bvp?.box ?? d.bvp?.residual ?? d.diff;
/** What a reason picked on a split starts with: what its table holds on the year's ITC lines, else what is left. */
export const splitStart = (d: DiffLine, key: BvpDisposition, parts: BvpSplitPart[], tolerance: number): ValTax => {
  const left = splitLeft(boxOf(d), d, parts);
  const start = { ...(splitPartFill(d.key, key, boxOf(d), left, d.bvp?.held) ?? left) };
  const asked = splitAsked(boxOf(d), d, tolerance);
  (['t', 'i', 'c', 's', 'x'] as const).forEach((k) => { if (!asked.includes(k)) start[k] = 0; });
  return start;
};
/** Why a reason cannot be saved yet, in words; null = it can. */
export const pickProblem = (d: DiffLine, disp: BvpDisposition | null, split: BvpSplitPart[] | null, tolerance: number): string | null => {
  if (!d.bvp) return null;
  const asks = d.requiresReason || !!d.bvp.box || !!d.shared?.closes;
  if (split) {
    if (!(asks || d.optional)) return null;
    if (split.length < 2) return 'Pick at least two reasons, or "One reason only".';
    const empty = split.find((p) => splitKeys(boxOf(d), d).every((k) => Math.abs(p.amount[k] ?? 0) < 0.005));
    if (empty) return `"${BVP_LABEL[empty.disposition]}" holds no amount. Enter its part, or take it out.`;
    const left = splitLeft(boxOf(d), d, split);
    const open = splitOpen(boxOf(d), d, split, tolerance);
    if (open.length && isItcLine(d.key)) return `Still to place: ${open.map((k) => `${SPLIT_HEAD[k]} ${sideWords(itcAbove(d.key, boxOf(d)[k]) * left[k])}`).join(', ')}.`;
    return open.length ? `Still to place: ${leftWords({ t: 0, i: 0, c: 0, s: 0, x: 0, ...Object.fromEntries(open.map((k) => [k, left[k]])) })}.` : null;
  }
  return asks && !d.optional && !disp ? 'Pick what happened to the difference.' : null;
};
/** Duties & Taxes' year line: a lapse needs a full remark before ITC reco takes the same answer. */
export const lapseNote = (d: DiffLine, disp: BvpDisposition | null, split: BvpSplitPart[] | null, text: string): string | null =>
  (d.key === 'dti.year' && !!text.trim() && !saysWhy(text) && (split ? split.some((p) => p.disposition === 'lapsed') : disp === 'lapsed')
    ? 'ITC reco takes this answer too once the remark says why the ITC is given up (at least 20 characters).' : null);
/** ITC of the previous FY claimed in time is allowed: it is 6A1, not a payment (30 Dec 2026, docs §45). A note, not a stop. */
export const prevYearNote = (d: DiffLine, disp: BvpDisposition | null, split: BvpSplitPart[] | null, text: string): string | null =>
  (isItcLine(d.key) && !/^dti\.(jan|feb|mar)$/.test(d.key) && (split ? split.some((p) => p.disposition === 'drc03') : disp === 'drc03')
    && /\b(previous|prior|last|preceding)\s*(f\.?y\.?|year|financial)|\bpy\b/i.test(text)
    ? 'Previous FY ITC claimed up to the November GSTR-3B is allowed under s.16(4): it is shown in 6A1 and nothing is paid. Use DRC-03 only if that ITC was not eligible or was claimed twice.' : null);
/** A saved split as the box opens it (docs §45). */
export const splitOpened = (d: DiffLine): BvpSplitPart[] | null => {
  const saved = splitOf(d.justification)?.map((p) => ({ ...p, amount: { ...p.amount } }));
  return saved ? (isItcLine(d.key) ? itcPartsOpened(d.key, boxOf(d), saved) : saved) : null;
};
/** What an ITC line's return is called beside the books. */
const returnName = (key: string) => (key === 'itc.books' ? 'GSTR-9 (7J)' : '3B');
/** "49,060.11 higher": an ITC difference in words, never with a minus. */
const sideWords = (v: number): string => (Math.abs(v) < 0.005 ? '0.00' : `${fmtMoney(Math.abs(v))} ${v > 0 ? 'higher' : 'lower'}`);
/** An ITC line's difference, head by head: "3B compared with books: IGST 49,060.11 higher". */
export const itcDiffWords = (d: DiffLine, v: ValTax): string | null => {
  if (!isItcLine(d.key)) return null;
  const heads = (['i', 'c', 's', 'x'] as const).filter((h) => Math.abs(v[h]) > 0.004);
  return heads.length ? `${returnName(d.key)} compared with books: ${heads.map((h) => `${SPLIT_HEAD[h]} ${sideWords(itcAbove(d.key, v[h]) * Math.abs(v[h]))}`).join(' · ')}` : null;
};
/** Last year's ITC on the year's input total: claimed in this year's GSTR-3Bs, so it comes off the 3B (docs §46). */
export const lastYearItcNote = (dti: { lastYearOff: Tax; lye: Tax; yearOnTotal: boolean }): string | null => {
  const HS = ['i', 'c', 's', 'x'] as const;
  const words = (t: Tax, hs: ReadonlyArray<keyof Tax>) => hs.map((h) => `${SPLIT_HEAD[h]} ${fmtMoney(Math.abs(t[h]))}`).join(', ');
  const { lastYearOff: off, lye } = dti;
  if (dti.yearOnTotal) {
    const heads = HS.filter((h) => lye[h] > 0.004);
    const less = HS.filter((h) => lye[h] < -0.004);
    return [
      heads.length ? `Last year's ITC (${words(lye, heads)}) is in both books and the 3B here, so the difference is this year's only. Explain only this year's difference.` : '',
      less.length ? `Last year's excess ITC (${words(lye, less)}) is taken off both books and the 3B here, so the difference is this year's only.` : '',
    ].filter(Boolean).join(' ') || null;
  }
  const heads = HS.filter((h) => off[h] > 0.004);
  const twice = HS.filter((h) => lye[h] - Math.max(0, off[h]) > 1);
  return [
    heads.length ? `Last year's ITC (${words(off, heads)}, 6A1) is taken off the 3B in this row. It needs no reason.` : '',
    twice.length ? `Last year effect holds ${words(lye, twice)}, but the GSTR-3Bs show ${heads.length ? 'only the figure above' : 'none of it'} over the months' books. So the rest is either already in the months or was not claimed this year: check that entry, as GSTR-9 6A1 follows it. Give this year's reason on this row.` : '',
  ].filter(Boolean).join(' ') || null;
};
/** The GSTR-9 table a reason stands on, and where that figure goes on: Table 13 feeds 8C and 9C 12C (30 Dec 2026, docs §46). */
const TABLE_OF: Partial<Record<BvpDisposition, { name: string; goes: string }>> = {
  t13: { name: 'GSTR-9 Table 13', goes: 'Table 8C (import of goods: 8H1 and 8G) and GSTR-9C 12C take it from there' },
  t12: { name: 'GSTR-9 Table 12', goes: 'GSTR-9C 12C is Table 13 less it' },
};
/** What the reasons picked stand on in GSTR-9 / 9C, one line each, with what the table holds now. */
const tableLinks = (d: DiffLine, disp: BvpDisposition | null, split: BvpSplitPart[] | null, no9c: boolean): Array<{ key: BvpDisposition; text: string; differs: boolean }> => {
  if (!isItcLine(d.key) || !d.bvp?.held) return [];
  const r = boxOf(d);
  const parts: BvpSplitPart[] = split ?? (disp ? [{ disposition: disp, amount: splitWhole(r, d) }] : []);
  return parts.flatMap((p) => {
    const t = TABLE_OF[p.disposition];
    const held = d.bvp?.held?.[p.disposition as keyof typeof d.bvp.held];
    if (!t || !held) return [];
    const heads = (['i', 'c', 's', 'x'] as const).filter((h) => held[h] > 0.004 || Math.abs(p.amount[h] ?? 0) > 0.004);
    if (!heads.length) return [];
    const on = (h: 'i' | 'c' | 's' | 'x') => itcPartShown(d.key, p.disposition, r[h], p.amount[h] ?? 0);
    const goes = no9c ? (p.disposition === 't13' ? 'Table 8C (import of goods: 8H1 and 8G) takes it from there' : '') : t.goes;
    return [{ key: p.disposition, differs: heads.some((h) => Math.abs(held[h] - on(h)) >= 1),
      text: `${t.name} holds ${heads.map((h) => `${SPLIT_HEAD[h]} ${fmtMoney(held[h])}`).join(', ')}${goes ? `. ${goes}.` : '.'}` }];
  });
};
/** Under the reasons: the GSTR-9 table each one stands on, what it holds, and a way to it. */
export const TableLinks: React.FC<{ line: DiffLine; disp: BvpDisposition | null; split: BvpSplitPart[] | null; no9c: boolean; onOpen?: () => void; phone?: boolean }> = ({ line, disp, split, no9c, onOpen, phone }) => {
  const rows = tableLinks(line, disp, split, no9c);
  if (!rows.length) return null;
  return (
    <div className={cn('space-y-0.5 text-muted-foreground', phone ? 'text-xs' : 'text-[11px]')}>
      {rows.map((x) => <div key={x.key} className={x.differs ? 'text-warning-strong' : undefined}>{x.text}{x.differs ? ' The amount here is different: put one of them right.' : ''}</div>)}
      {onOpen && <button type="button" className="font-medium text-primary hover:underline" onClick={onOpen}>Open ITC reco</button>}
    </div>
  );
};
/** The whole difference as positive amounts. */
const splitWhole = (r: ValTax, d: DiffLine): ValTax => {
  const a: ValTax = { t: 0, i: 0, c: 0, s: 0, x: 0 };
  splitKeys(r, d).forEach((k) => { a[k] = r2(Math.abs(r[k])); });
  return a;
};
const placedOn = (split: BvpSplitPart[], k: SplitKey) => split.reduce((s, p) => s + (p.amount[k] ?? 0), 0);
/** What is not yet on any part, per figure; below nil when the parts hold more, so the rest runs the other way. */
const splitLeft = (r: ValTax, d: DiffLine, split: BvpSplitPart[]): ValTax => {
  const a = splitWhole(r, d);
  splitKeys(r, d).forEach((k) => { a[k] = r2(a[k] - placedOn(split, k)); });
  return a;
};
/** "IGST 0.11 · CGST 42.00": what is still to place, value included. */
const leftWords = (v: ValTax): string => (['t', 'i', 'c', 's', 'x'] as const).filter((k) => Math.abs(v[k]) > 0.004).map((k) => `${SPLIT_HEAD[k]} ${fmtMoney(v[k])}`).join(' · ') || '0.00';
/** A GSTR-3B is filed in whole rupees, so on an ITC line less than a rupee left on a head is rounding, not a reason (docs §45). */
const ITC_ROUNDING = 0.995;
/** The figures still to place: to the paisa on a head that needs a reason (an ITC line to the rupee), within the tolerance on one that is rounding. */
const splitOpen = (r: ValTax, d: DiffLine, split: BvpSplitPart[], tolerance: number): SplitKey[] => {
  const asked = splitAsked(r, d, tolerance);
  return splitKeys(r, d).filter((k) => Math.abs(Math.abs(r[k]) - placedOn(split, k)) >= (asked.includes(k) ? (isItcLine(d.key) ? ITC_ROUNDING : 0.005) : tolerance + 0.005));
};
/** "CGST -0.69 and SGST -0.69 are rounding": the heads a split leaves alone, or null. */
const roundingNote = (r: ValTax, d: DiffLine, tolerance: number): string | null => {
  const asked = splitAsked(r, d, tolerance);
  const small = splitKeys(r, d).filter((k) => !asked.includes(k));
  return asked.length && small.length ? `${small.map((k) => `${SPLIT_HEAD[k]} ${fmtMoney(r[k])}`).join(', ')}: rounding, within ₹${tolerance}. No reason needed.` : null;
};

/** On the year's input tax while 7J vs books is not answered. */
export const BOX_NOTE = 'Every head is shown. The reason given here also serves ITC reco, 7J vs books, so it is written once.';

/** The year's total: why each head not in the box is not there, one line per cause (Kunal, 29 Dec 2026). */
export const yearHeadNotes = (d: DiffLine, tolerance: number): string[] =>
  (isYearTotalLine(d.key) && (d.requiresReason || d.bvp?.box) ? headsNotAsked(d.diff, boxOf(d), tolerance, d.bvp?.askedOn === 'itc.books') : []);

/** The parts of a split difference: one row per reason, an amount per head that differs, and what is left to place. */
export const SplitEditor: React.FC<{ line: DiffLine; split: BvpSplitPart[]; onChange: (s: BvpSplitPart[]) => void; readOnly: boolean; tolerance: number; phone?: boolean }> = ({ line, split, onChange, readOnly, tolerance, phone }) => {
  const r = boxOf(line);
  // A rounding head shows only while a saved split already puts paise on it.
  const asked = splitAsked(r, line, tolerance);
  const keys = splitKeys(r, line).filter((k) => !asked.length || asked.includes(k) || split.some((p) => Math.abs(p.amount[k] ?? 0) > 0.004));
  const stillOpen = splitOpen(r, line, split, tolerance);
  const rounding = roundingNote(r, line, tolerance);
  const left = splitLeft(r, line, split);
  const label = (key: BvpDisposition) => bvpDispositionsFor(line.key).find((o) => o.key === key)?.label ?? BVP_LABEL[key];
  // ITC lines (30 Dec 2026, Kunal; docs §45): amounts are typed plain, under the side their reason belongs to.
  const itc = isItcLine(line.key);
  const ret = returnName(line.key);
  const amountOf = (p: BvpSplitPart, k: SplitKey) => (itc && k !== 't' ? itcPartShown(line.key, p.disposition, r[k], p.amount[k] ?? 0) : p.amount[k] ?? 0);
  const groups: Array<{ title: string | null; at: number[] }> = itc
    ? ([[1, `Makes the ${ret} higher than books`], [-1, `Makes the ${ret} lower than books`], [null, 'Either way']] as const)
      .map(([side, title]) => ({ title, at: split.map((_, i) => i).filter((i) => itcSideOf(line.key, split[i].disposition) === side) })).filter((g) => g.at.length)
    : [{ title: null, at: split.map((_, i) => i) }];
  const above = (k: SplitKey) => itcAbove(line.key, r[k]);
  const placedWords = (k: SplitKey) => sideWords(above(k) * placedOn(split, k));
  const wholeWords = (k: SplitKey) => sideWords(above(k) * Math.abs(r[k]));
  const itcLeftWords = (k: SplitKey) => sideWords(above(k) * left[k]);
  // What is being typed, so "6104." keeps its point while the amount is read as a number.
  const [raw, setRaw] = useState<Record<string, string>>({});
  const set = (i: number, k: SplitKey, v: string) => {
    const text = itc && itcSideOf(line.key, split[i].disposition) ? v.replace(/^\s*-/, '') : v;
    setRaw((m) => ({ ...m, [`${split[i].disposition}.${k}`]: text }));
    const typed = Number(v.replace(/,/g, ''));
    const n = Number.isFinite(typed) ? typed : 0;
    // The side says which way it runs, so a minus typed by habit is read as the plain amount.
    onChange(split.map((p, j) => (j === i ? { ...p, amount: { ...p.amount, [k]: itc && k !== 't' && itcSideOf(line.key, p.disposition) ? itcPartShown(line.key, p.disposition, r[k], Math.abs(n)) : n } } : p)));
  };
  // The typed text stands only while it is this part's amount: a reason taken out and picked again starts afresh.
  const shown = (p: BvpSplitPart, k: SplitKey): string => {
    const typed = raw[`${p.disposition}.${k}`];
    if (typed !== undefined && (Number(typed.replace(/,/g, '')) || 0) === amountOf(p, k)) return typed;
    return p.amount[k] ? String(amountOf(p, k)) : '';
  };
  if (!split.length) return <div className={cn('text-muted-foreground', phone ? 'text-xs' : 'text-[11px]')}>Pick the first reason above.</div>;
  if (phone) {
    // One card a reason: three amount columns do not fit a phone.
    return (
      <div className="flex flex-col gap-2">
        {groups.map((g) => (
          <React.Fragment key={g.title ?? 'all'}>
            {g.title ? <div className="px-1 text-[13px] font-semibold">{g.title}</div> : null}
            {g.at.map((i) => [split[i], i] as const).map(([p, i]) => (
          <div key={p.disposition} className="rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-[13px] font-medium">{label(p.disposition)}</div>
            {keys.map((k) => (
              <label key={k} className="mt-1.5 flex items-center justify-between gap-3 text-[13px] text-muted-foreground">
                {SPLIT_HEAD[k]}
                <input
                  type="text"
                  disabled={readOnly}
                  value={shown(p, k)}
                  placeholder="0.00"
                  onChange={(e) => set(i, k, e.target.value)}
                  aria-label={`${label(p.disposition)} ${SPLIT_HEAD[k]}`}
                  className="h-11 w-44 rounded-lg border border-input bg-background px-3 text-right text-base tabular-nums text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </label>
            ))}
          </div>
            ))}
          </React.Fragment>
        ))}
        {itc ? (
          <div className="flex flex-col gap-1 rounded-xl border border-border bg-card px-3 py-2 text-[13px]">
            {([['These reasons make the ' + ret, placedWords], ['The ' + ret + ' is', wholeWords]] as const).map(([title, words]) => (
              <div key={title} className="flex items-start justify-between gap-3">
                <span className="text-muted-foreground">{title}</span>
                <span className="text-right tabular-nums">{keys.map((k) => <span key={k} className="block">{SPLIT_HEAD[k]} {words(k)}</span>)}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div className="flex items-start justify-between gap-3 rounded-xl bg-muted px-3 py-2 text-[13px]">
          <span className="font-medium">Left to place</span>
          <span className={cn('text-right tabular-nums', stillOpen.length ? 'text-destructive-strong' : 'text-success-strong')}>{itc ? keys.map((k) => <span key={k} className="block">{SPLIT_HEAD[k]} {itcLeftWords(k)}</span>) : leftWords({ t: 0, i: 0, c: 0, s: 0, x: 0, ...Object.fromEntries(keys.map((k) => [k, left[k]])) })}</span>
        </div>
        {rounding ? <p className="text-xs text-muted-foreground">{rounding}</p> : null}
        <p className="text-xs text-muted-foreground">{itc ? 'Type plain amounts, never a minus. The higher reasons less the lower ones must come to the difference; less than ₹1 left is rounding.' : 'The parts must add up to the difference on every head. A part that runs the other way carries a minus.'}</p>
      </div>
    );
  }
  return (
    <div className="space-y-1 rounded-md border border-border bg-muted/30 p-1.5">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-0.5 text-left font-medium">Reason</th>
            {keys.map((k) => <th key={k} className="py-0.5 pl-1 text-right font-medium">{SPLIT_HEAD[k]}</th>)}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <React.Fragment key={g.title ?? 'all'}>
              {g.title && <tr className="border-t border-border/60"><td colSpan={keys.length + 1} className="pb-0.5 pt-1 text-left font-semibold">{g.title}</td></tr>}
              {g.at.map((i) => [split[i], i] as const).map(([p, i]) => (
            <tr key={p.disposition} className="border-t border-border/60">
              <td className="py-0.5 pr-1 leading-tight">{label(p.disposition)}</td>
              {keys.map((k) => (
                <td key={k} className="py-0.5 pl-1">
                  <input
                    type="text"
                    disabled={readOnly}
                    value={shown(p, k)}
                    placeholder="0.00"
                    onChange={(e) => set(i, k, e.target.value)}
                    aria-label={`${label(p.disposition)} ${SPLIT_HEAD[k]}`}
                    className="h-6 w-full min-w-[64px] rounded border border-input bg-background px-1 text-right tabular-nums focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </td>
              ))}
            </tr>
              ))}
            </React.Fragment>
          ))}
          {itc && ([['These reasons make the ' + ret, placedWords], ['The ' + ret + ' is', wholeWords]] as const).map(([title, words]) => (
            <tr key={title} className="border-t border-border">
              <td className="py-0.5 leading-tight">{title}</td>
              {keys.map((k) => <td key={k} className="py-0.5 pl-1 text-right tabular-nums">{words(k)}</td>)}
            </tr>
          ))}
          <tr className="border-t border-border font-medium">
            <td className="py-0.5">Left to place</td>
            {keys.map((k) => (
              <td key={k} className={cn('py-0.5 pl-1 text-right tabular-nums', stillOpen.includes(k) ? 'text-destructive-strong' : 'text-success-strong')}>
                {itc ? itcLeftWords(k) : fmtMoney(left[k])}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      {rounding && <div className="text-[11px] text-muted-foreground">{rounding}</div>}
      {itc && <div className="text-[11px] text-muted-foreground">Type plain amounts, never a minus. The higher reasons less the lower ones must come to the difference; less than ₹1 left is rounding.</div>}
      {!itc && keys.some((k) => left[k] < -0.004 && stillOpen.includes(k)) && (
        <div className="text-[11px] text-muted-foreground">The parts hold more than the difference. If another matter runs the other way on that head (e.g. last year&apos;s tax paid, less RCM still to pay), pick its reason: it takes the excess with a minus.</div>
      )}
      {split.length < 2 && <div className="text-[11px] text-muted-foreground">Pick a second reason for the rest.</div>}
    </div>
  );
};

/**
 * Status + reason editor for one difference line. Shows "Matched", "Within
 * tolerance", "Reason needed", "Justified" or "Re-check" (the difference moved
 * after it was justified), and opens a small editor for the reason.
 */
export const JustifyControl: React.FC<{ lineKey: string; compact?: boolean; className?: string }> = ({ lineKey, compact, className }) => {
  const { justify, readOnly: heldAll, canEditReasons, locked, frozen, reviewBlock, period, canUnlock, workings, update, docs, financialYear } = useWorkspace();
  // A reason stays open after the sign-off to its duty (afterSignoff.ts); the figures (heldAll) do not.
  const readOnly = !canEditReasons;
  const { suggest } = useRemarkEffects();
  const goStep = useGoStep();
  const d = useDiffLine(lineKey);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [disp, setDisp] = useState<BvpDisposition | null>(null);
  /** Split across reasons (18 Dec 2026): null = one reason for the whole difference. */
  const [split, setSplit] = useState<BvpSplitPart[] | null>(null);
  /** Writing a remark of its own on a line that reads another line's (sharedRemarks.ts). */
  const [ownWords, setOwnWords] = useState(false);
  if (!d) return null;
  const text = d.justification?.text?.trim() ?? '';
  /** A GSTR-9C line's own form reasons table (18 Dec 2026): one remark with this justification. */
  const linked = GSTR9C_LINKED_REASONS[d.key] ?? null;
  const mag = Math.max(d.hasTax ? Math.max(...(['i', 'c', 's', 'x'] as const).map((h) => Math.abs(d.diff[h]))) : 0, d.hasTaxable ? Math.abs(d.diff.t) : 0);

  const st = diffStatus(d, workings.tolerance);
  const headNotes = yearHeadNotes(d, workings.tolerance);
  const STATUS_LOOK: Record<DiffStatusKind, { variant: 'success' | 'secondary' | 'destructive' | 'warning' | 'info'; icon: React.ReactNode }> = {
    recheck: { variant: 'warning', icon: <RotateCcw className="h-3 w-3" /> },
    open: { variant: 'destructive', icon: <AlertTriangle className="h-3 w-3 text-destructive-strong" /> },
    justified: { variant: 'info', icon: <MessageSquareText className="h-3 w-3" /> },
    matched: { variant: 'success', icon: <CheckCircle2 className="h-3 w-3" /> },
    info: { variant: 'secondary', icon: <CircleDot className="h-3 w-3" /> },
    // Its own shape ("≈"), so it never reads as "Matched" by colour alone.
    within: { variant: 'secondary', icon: <EqualApproximately className="h-3 w-3" /> },
  };
  const status = { label: st.label, ...STATUS_LOOK[st.kind] };

  const canWrite = !readOnly && (mag >= 0.005 || !!text) && (!d.explained || !!d.explained.mayWrite || d.requiresReason || !!text);
  const startOf = (key: BvpDisposition, parts: BvpSplitPart[]): ValTax => splitStart(d, key, parts, workings.tolerance);
  /** Why Save is off, in words beside it. */
  const saveWhy = (!draft.trim() ? null : remarkStop(d.key, draft, financialYear) ? 'This remark is not accepted on GSTR-9C.' : blanksWhy(draft)) ?? pickProblem(d, disp, split, workings.tolerance) ?? (!draft.trim() ? 'Write the remark.' : null);
  /** The remark of the same money elsewhere answers here: nothing to write, unless this line is to say something else. */
  const served = !!(d.shared?.closes || d.shared?.waits) && !text && !ownWords;
  /** What the box starts with: this line's own words, else those of the same money elsewhere that this line still asks to be picked. */
  const opened = () => {
    const s = d.shared && !d.shared.closes && !d.shared.partial && !d.shared.waits ? d.shared : null;
    setDraft(d.justification?.text ?? ((linked ? docs.gstr9c[linked.field]?.trim() : '') || (s ? sharedText(s) : '')));
    setDisp(dispositionOf(d.justification) ?? null);
    setSplit(splitOpened(d));
    setOwnWords(false);
  };
  // Payables not yet set off: nothing to write here, the DRC-03 is recorded on Payables.
  if (d.key === 'pay.balance') {
    return (
      <button type="button" className={cn('inline-flex items-center', className)} onClick={() => goStep('payables')} title="Record the DRC-03 (or GSTR-3B effect) on Payables">
        <Badge variant={status.variant} className={cn('gap-1 whitespace-nowrap text-[10px] font-medium', compact && 'px-1.5')}>
          {status.icon}
          {!compact && status.label}
        </Badge>
      </button>
    );
  }

  // A line the portal checks for equality: no reason closes it, so it shows what to fix instead.
  if (d.mustTie) {
    // Only a working locked before 10 Dec 2026 types 5Q / 9Q; every other one reads them from the pulled return.
    const confirmable = d.open && d.key.startsWith('gstr9c.g9filed.') && workings.gstr9c.g9Tie.legacy;
    const is5Q = d.key.endsWith('5Q');
    const sameAs = () => {
      const t = workings.gstr9c.g9Tie.working;
      update('gstr9c', (doc) => ({
        ...doc, ...(is5Q ? { t5Q: null } : { t9Q: null }),
        filedG9: { ...(doc.filedG9 ?? {}), ...(is5Q ? { turnover: t.turnover } : { paid: { ...t.paid } }) },
      }));
      setOpen(false);
    };
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={cn('inline-flex items-center', className)} aria-label={`${d.label}: ${status.label}`} title={compact ? status.label : undefined}>
            <Badge variant={confirmable ? 'warning' : status.variant} className={cn('gap-1 whitespace-nowrap text-[10px] font-medium', compact && 'px-1.5')}>
              {status.icon}
              {!compact && status.label}
            </Badge>
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-80 space-y-2" align="end">
          <div className="text-sm font-semibold">{d.label}</div>
          {!d.open && d.mustTie === G9_PROVISIONAL_NOTE ? (
            <div className="text-xs text-muted-foreground">{G9_PROVISIONAL_NOTE}</div>
          ) : !d.open ? (
            <div className="text-xs text-muted-foreground">{d.key.startsWith('gstr9c.') ? 'Matches the filed GSTR-9, as the portal checks.' : 'Ties.'}</div>
          ) : isG9TieKey(d.key) ? (
            <G9TieGuideView lineKey={d.key}>
              {confirmable && !heldAll && (
                <div className="flex items-center justify-between gap-2 rounded-md bg-muted/60 px-2 py-1.5">
                  <span className="text-muted-foreground">
                    Working: <span className="font-medium tabular-nums text-foreground">{is5Q ? fmtMoney(d.a.t) : diffSummaryOf(d.a)}</span>
                  </span>
                  <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={sameAs}>Same as filed</Button>
                </div>
              )}
            </G9TieGuideView>
          ) : (
            <div className="text-xs">{d.mustTie}</div>
          )}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) opened(); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={!canWrite && !text && !d.explained && !d.bvp?.said && !d.shared}
          className={cn('inline-flex items-center', className)}
          aria-label={`${d.label}: ${status.label}`}
          title={compact ? status.label : undefined}
        >
          <Badge variant={status.variant} className={cn('gap-1 whitespace-nowrap text-[10px] font-medium', compact && 'px-1.5')}>
            {status.icon}
            {!compact && status.label}
          </Badge>
          <RemarkTallyMark line={d} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="max-h-[80vh] w-96 space-y-2 overflow-y-auto" align="end">
        <div className="text-sm font-semibold">{d.label}</div>
        <div className="text-xs text-muted-foreground">
          {itcDiffWords(d, d.diff) ? <span className="font-medium text-foreground">{itcDiffWords(d, d.diff)}</span> : <>{d.direction}: <span className="font-medium text-foreground">{diffSummary(d)}</span></>}
        </div>
        {d.key === 'dti.year' && lastYearItcNote(workings.dti) && <Note tone="info">{lastYearItcNote(workings.dti)}</Note>}
        {d.explained && (
          <Note tone="info">
            {explainedWords(d)} {d.requiresReason || d.shared ? `Still to explain: ${diffSummaryOf(d.explained.residual)}.` : d.explained.mayWrite ? '' : 'Nothing else to explain.'}
          </Note>
        )}
        {d.optional && !d.open && (
          <Note tone="info">
            {!text ? 'A reason here is optional: the year\'s total asks for it. One given here takes this month off the total.'
              : d.stale || d.bvp?.problem ? 'This reason is not counted, so the year\'s total asks for this month\'s difference too.'
                : disp === 'timing' ? 'Kept for the file. What does not even out over the year is asked on the total.'
                  : 'This reason counts: the year\'s total asks only for the rest.'}
          </Note>
        )}
        {d.bvp?.box && <div className="text-[11px] text-foreground">{BOX_NOTE}</div>}
        {headNotes.length > 0 && (
          <div className="space-y-0.5 text-[11px] text-foreground">
            <div>Left to explain here: <span className="font-medium">{itcDiffWords(d, boxOf(d)) ?? diffSummaryOf(boxOf(d))}</span>.</div>
            {headNotes.map((n) => <div key={n} className="text-muted-foreground">{n}</div>)}
            {!d.bvp?.box && d.bvp?.askedOn === 'itc.books' && (
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setOpen(false); goStep('itc', { itctab: 'working' }); }}>Open ITC reco</button>
            )}
          </div>
        )}
        {d.stale && !(d.optional && !d.open) && (
          <Note tone="warn">
            This difference has changed since it was justified by {d.justification?.by ?? 'someone'} ({d.justification?.at ? new Date(d.justification.at).toLocaleDateString('en-IN') : ''}). Re-check the reason.
          </Note>
        )}
        {heldAll && !readOnly && (
          <Note tone="info">
            {locked ? 'Reviewed and locked' : frozen ? 'Verified' : 'Under review'}: you may still change the reason. It is recorded in the revision history and shown as changed since; the figures stay as signed.
          </Note>
        )}
        {readOnly && frozen && (
          <Note tone="info">
            Verified by {period?.verified_by_name ?? 'the verifier'}, so its reasons cannot be changed until {period?.verified_by_name ?? 'the verifier'} withdraws the verification on Review.
          </Note>
        )}
        {readOnly && locked && (
          <Note tone="info">
            This year is locked (reviewed), so its reasons cannot be changed.{' '}
            {canUnlock ? (
              <>
                To re-check this one,{' '}
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setOpen(false); goStep('review'); }}>
                  unlock the year on Review
                </button>
                , save the new reason, then verify and lock it again.
              </>
            ) : (
              'Ask a GST Manager or the Firm Admin to unlock it on Review; then save the new reason and have it verified and locked again.'
            )}
          </Note>
        )}
        {readOnly && !locked && reviewBlock && <Note tone="info">{reviewBlock}</Note>}
        {d.shared && (!text || d.shared.closes) && <SharedRemarkCard line={d} onLeave={() => setOpen(false)} />}
        {served && !readOnly && (d.requiresReason || !d.bvp || !d.bvp.covered) && (
          <button type="button" className="text-[11px] font-medium text-primary hover:underline" onClick={() => setOwnWords(true)}>Write a different remark here</button>
        )}
        {d.bvp && !(served && !d.bvp.covered) && (
          <div className="space-y-1.5">
            {d.bvp.covered && !d.requiresReason && !d.bvp.box ? (
              <Note tone="info">
                {d.bvp.askedOn === 'itc.books' ? (
                  <>The same ITC has its reason on 7J vs books, which serves here too.{' '}
                    <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setOpen(false); goStep('itc', { itctab: 'working' }); }}>Open ITC reco</button>
                  </>
                ) : d.bvp.askedOn === 'dti.year' ? (
                  <>Explained on Duties &amp; Taxes › Input for the year, which serves here too{d.shared ? '.' : <>: &ldquo;{d.bvp.said}&rdquo;</>}{' '}
                    <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setOpen(false); goStep('duties'); }}>Open Duties &amp; Taxes</button>
                  </>
                ) : d.bvp.askedOn ? 'The same tax is explained on the year\'s totals of Duties & Taxes (output) and RCM.'
                  : isYearTotalLine(d.key) ? 'The months\' own reasons explain the whole of it.'
                    : 'The rows under this line close it: their differences are tied or disposed, and what is left is within tolerance.'}
              </Note>
            ) : d.bvp.autoOffset ? (
              <Note tone="info">Closed by itself: {d.bvp.autoOffset} Nothing to pick here.</Note>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">What happened to this difference</div>
                  {!readOnly && (d.requiresReason || d.optional || d.bvp.box || d.shared?.closes) && (
                    <button
                      type="button"
                      className="text-[11px] font-medium text-primary hover:underline"
                      title={split ? 'One reason for the whole difference' : 'Part of the difference went one way, part another (e.g. IGST reversed next FY, CGST / SGST paid by DRC-03)'}
                      onClick={() => {
                        if (split) { setDisp(split[0]?.disposition ?? null); setSplit(null); return; }
                        // Start the split with the reason picked so far holding the whole difference.
                        setSplit(disp ? [{ disposition: disp, amount: startOf(disp, []) }] : []);
                      }}
                    >
                      {split ? 'One reason only' : 'Split across reasons'}
                    </button>
                  )}
                </div>
                {split && (
                  <div className="text-[11px] text-muted-foreground">
                    Pick each reason that applies and put its part of the difference on it. The parts must {isItcLine(d.key) ? 'come to the whole difference on every head, the higher reasons less the lower ones' : 'add up to the whole difference on every head (a part that runs the other way carries a minus)'}; each part is checked on its own (e.g. Table 12 must hold the Table 12 part, Payables carries only the DRC-03 part).
                  </div>
                )}
                <div className="grid grid-cols-2 gap-1">
                  {bvpDispositionsFor(d.key).map((o) => {
                    const on = split ? split.some((p) => p.disposition === o.key) : disp === o.key;
                    return (
                      <button
                        key={o.key}
                        type="button"
                        disabled={readOnly}
                        title={o.hint}
                        aria-pressed={on}
                        onClick={() => {
                          if (split) {
                            setSplit(on
                              ? split.filter((p) => p.disposition !== o.key)
                              : [...split, { disposition: o.key, amount: startOf(o.key, split) }]);
                            return;
                          }
                          setDisp(o.key);
                          if (o.key === 'prev_fy' && isPrevFyLine(d.key) && !draft.trim()) setDraft(docs.gstr9.prevFy?.note?.trim() ?? '');
                        }}
                        className={cn(
                          'rounded-md border px-2 py-1 text-left text-[11px] leading-tight transition-colors',
                          on ? 'border-primary bg-primary/10 font-medium text-foreground' : 'border-border text-muted-foreground hover:bg-muted/60',
                        )}
                      >
                        {o.label}
                      </button>
                    );
                  })}
                </div>
                {split ? (
                  <SplitEditor line={d} split={split} onChange={setSplit} readOnly={readOnly} tolerance={workings.tolerance} />
                ) : (
                  disp && <div className="text-[11px] text-muted-foreground">{bvpDispositionsFor(d.key).find((o) => o.key === disp)?.hint}</div>
                )}
                <TableLinks line={d} disp={disp} split={split} no9c={!!workings.ctx.no9c} onOpen={() => { setOpen(false); goStep('itc', { itctab: 'working' }); }} />
                {!readOnly && !split && <OtherSideHint line={d} disp={disp} />}
                {!readOnly && <AnswersTooNote line={d} />}
                {d.bvp.problem && d.requiresReason && (!!text || (!disp && !split)) && <Note tone="warn">{d.bvp.problem}</Note>}
                {d.bvp.notServed && <Note tone="warn">The reason on Duties &amp; Taxes explains this ITC but does not serve here yet: {d.bvp.notServed}</Note>}
                {isPrevFyLine(d.key) && d.requiresReason && (workings.g9.prevFy.inUse || disp === 'prev_fy') && <PrevFyPointer onGo={() => setOpen(false)} />}
                {!d.open && d.untied && (
                  <Note tone="warn">
                    {untiedReason(d)} Open{' '}
                    <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setOpen(false); goStep('payables'); }}>Payables</button>
                    . Until then {workings.ctx.no9c ? 'Verify and Review & lock wait' : 'the GSTR-9C JSON waits'}.
                  </Note>
                )}
                {isGstr1aLine(d.key) && <Gstr1aPointer onGo={() => setOpen(false)} />}
              </>
            )}
          </div>
        )}
        {/* Nothing left to explain (12B in 12F): no reason to type. */}
        {!(d.explained && !d.explained.mayWrite && !d.requiresReason && !text && !ownWords) && !served && (<>
        {linked && (d.remarkDiffers ? (
          <Note tone="warn">
            Table {linked.table} says something else: &ldquo;{(docs.gstr9c[linked.field] ?? '').trim()}&rdquo;. One matter has one remark, so saving here makes Table {linked.table} read this reason too (or choose on the Table {linked.table} box).
          </Note>
        ) : (
          <div className="text-[11px] text-muted-foreground">Linked to Table {linked.table}: this reason is also the Table {linked.table} text in the filed GSTR-9C.</div>
        ))}
        <Textarea
          {...(isGstr9cLine(d.key) ? PERSON_ONLY : {})}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Reason for the difference, as it should read in the working / reply to the officer"
          rows={4}
          readOnly={readOnly}
          className={readOnly ? 'bg-muted/40 text-foreground' : undefined}
          title={readOnly ? (locked ? 'Locked: unlock the year on Review to change the reason' : frozen ? 'Verified: the verifier withdraws the verification, or the reviewer returns it for changes, before a reason changes' : reviewBlock ?? 'Read only') : undefined}
          aria-label="Justification"
        />
        <RemarkTallyNote line={d} remark={draft} />
        <RemarkRulesNote lineKey={d.key} remark={draft} onTakeOut={readOnly ? undefined : setDraft} />
        {!readOnly && <RemarkGuideNote lineKey={d.key} />}
        {!readOnly && (
          <SameAmountOffers line={d} draft={draft} onUse={(o) => {
            setDraft(o.text);
            if (d.bvp && !split && !disp && o.disposition && bvpDispositionsFor(d.key).some((x) => x.key === o.disposition)) setDisp(o.disposition);
          }} />
        )}
        {lapseNote(d, disp, split, draft) && <div className="text-[11px] text-muted-foreground">{lapseNote(d, disp, split, draft)}</div>}
        {prevYearNote(d, disp, split, draft) && <div className="text-[11px] text-muted-foreground">{prevYearNote(d, disp, split, draft)}</div>}
        {!readOnly && (
          <div className="flex items-center justify-end gap-2">
            {saveWhy && <span className="mr-auto text-[11px] text-muted-foreground" role="status">{saveWhy}</span>}
            {text && (
              <Button
                size="sm"
                variant="ghost"
                disabled={d.justification?.effect?.status === 'applied'}
                title={d.justification?.effect?.status === 'applied' ? 'Undo the applied effect first' : undefined}
                onClick={() => { justify(d.key, '', d.diff); setOpen(false); }}
              >
                Clear
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => {
                if (d.bvp && split) justify(d.key, draft, d.diff, null, split);
                else justify(d.key, draft, d.diff, d.bvp ? disp : undefined, d.bvp ? null : undefined);
                // The app's rules read the remark at once, with no AI call; the pop-over stays open to show the effect and the button that asks the assistant.
                if (draft.trim() && draft.trim() !== text) suggest(d, draft);
              }}
              disabled={!!saveWhy}
            >
              Save reason
            </Button>
          </div>
        )}
        <RemarkEffectPanel line={d} draftText={draft} onUseReason={(t) => setDraft(t)} />
        </>)}
      </PopoverContent>
    </Popover>
  );
};

// ---------------------------------------------------------------------------
// Read-only matrix of computed figures (GSTR-9 form, annexures, notice …)
// ---------------------------------------------------------------------------

export type MatrixHead = 't' | 'i' | 'c' | 's' | 'x';
export const HEAD_LABEL: Record<MatrixHead, string> = { t: 'Taxable value', i: 'IGST', c: 'CGST', s: 'SGST / UTGST', x: 'Cess' };

export interface MatrixRow {
  key: string;
  /** Row letter/number, e.g. "4A". */
  code?: React.ReactNode;
  label: React.ReactNode;
  value?: Partial<ValTax> | Tax | null;
  /** Section heading row (no figures). */
  heading?: boolean;
  total?: boolean;
  indent?: boolean;
  /** Source chip / note shown after the label. */
  note?: React.ReactNode;
  /** Difference line key — shows a JustifyControl at the end of the row. */
  diffKey?: string;
  /** Highlight negatives as a warning (differences). */
  signed?: boolean;
  /** Replace the figure cells with custom content (e.g. inline inputs). */
  cells?: Partial<Record<MatrixHead, React.ReactNode>>;
  /** Where the row's figures come from: each figure becomes a link that opens it (figure/FigLink.tsx). */
  link?: FigTarget | ((head: MatrixHead) => FigTarget | undefined);
}

export const MatrixTable: React.FC<{
  rows: MatrixRow[];
  heads: MatrixHead[];
  label: string;
  headLabels?: Partial<Record<MatrixHead, string>>;
  withDiffColumn?: boolean;
  className?: string;
  /**
   * A cell whose figure differs from a reference figure (the GSTR-9 step: the system-computed
   * GSTR-9, src/lib/gstr9/variance.ts) is toned and titled with both figures; null = no tone.
   */
  variance?: (rowKey: string, head: MatrixHead) => { portal: number; final: number } | null;
}> = ({ rows, heads, label, headLabels, withDiffColumn, className, variance }) => {
  const hasDiff = withDiffColumn ?? rows.some((r) => r.diffKey);
  return (
    <div className={cn('overflow-x-auto rounded-md border', className)}>
      <table className="w-full border-collapse text-sm" aria-label={label}>
        <thead className="bg-muted">
          <tr>
            <th className="w-14 border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground">No.</th>
            <th className="min-w-[15rem] border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground">Particulars</th>
            {heads.map((h) => (
              <th key={h} className="min-w-[7.5rem] border-b border-r px-2 py-1.5 text-right font-semibold text-muted-foreground whitespace-nowrap">
                {headLabels?.[h] ?? HEAD_LABEL[h]}
              </th>
            ))}
            {hasDiff && <th className="w-32 border-b px-2 py-1.5 text-right font-semibold text-muted-foreground">Status</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) =>
            r.heading ? (
              <tr key={r.key} className="bg-muted/50">
                <td className="border-b border-r px-2 py-1.5 font-semibold">{r.code}</td>
                <td colSpan={heads.length + 1 + (hasDiff ? 1 : 0)} className="border-b px-2 py-1.5 font-semibold">{r.label}</td>
              </tr>
            ) : (
              <tr key={r.key} data-fig={figAnchor(label, r.key)} className={cn(r.total && 'bg-muted/40 font-semibold')}>
                <td className="border-b border-r px-2 py-1.5 align-top text-muted-foreground">{r.code}</td>
                <td className={cn('border-b border-r px-2 py-1.5 align-top', r.indent && 'pl-6')}>
                  <span>{r.label}</span>
                  {r.note && <span className="ml-2 inline-flex align-middle">{r.note}</span>}
                </td>
                {heads.map((h) => {
                  const vr = variance?.(r.key, h) ?? null;
                  return (
                  <td
                    key={h}
                    data-col={h}
                    title={vr ? varianceTitle(vr.portal, vr.final) : undefined}
                    className={cn('border-b border-r px-2 py-1.5 text-right align-top tabular-nums whitespace-nowrap', vr && VARIANCE_CELL_CLASS)}
                  >
                    {r.cells?.[h] !== undefined
                      ? r.cells[h]
                      : r.value && (r.value as Record<string, number>)[h] !== undefined
                        ? (
                          <FigLink to={typeof r.link === 'function' ? r.link(h) : r.link}>
                            <Money value={(r.value as Record<string, number>)[h]} signed={r.signed} />
                          </FigLink>
                        )
                        : <span className="text-muted-foreground">—</span>}
                  </td>
                  );
                })}
                {hasDiff && (
                  <td className="border-b px-2 py-1 text-right align-top">
                    {r.diffKey ? <JustifyControl lineKey={r.diffKey} /> : null}
                  </td>
                )}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
};

export const openWords = (n: number): string => (n === 1 ? '1 difference needs a reason' : `${n} differences need a reason`);

/** The step's open differences: one chip on the step's line, each with its reason editor when opened. */
export const OpenDifferences: React.FC<{ step: DiffLine['step'] }> = ({ step }) => {
  const { workings } = useWorkspace();
  const open = workings.diffs.filter((d) => d.step === step && d.open);
  if (!open.length) return null;
  return (
    <StepNotice id="open" level="stop" short={openWords(open.length)} lead={`${openWords(open.length)}:`}>
      <span className="inline-flex flex-wrap gap-1 align-middle">
        {open.map((d) => (
          <span key={d.key} className="inline-flex items-center gap-1 rounded border bg-card px-1.5 py-0.5">
            {d.label}
            <JustifyControl lineKey={d.key} compact />
          </span>
        ))}
      </span>
    </StepNotice>
  );
};
