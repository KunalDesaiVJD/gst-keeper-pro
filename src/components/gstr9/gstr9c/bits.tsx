import React, { useRef, useState } from 'react';
import { Link2, MessageSquareText } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { totalTax } from '@/lib/gstr9/engine';
import { GSTR9C_LINKED_REASONS, reasonsDiffer, type Gstr9cReasonField } from '@/lib/gstr9/linkedReasons';
import { twinLines } from '@/lib/gstr9/sharedRemarks';
import { blanksWhy } from '@/lib/gstr9/remarkBlanks';
import { reportedLead } from '@/lib/gstr9/remarkRules';
import { PERSON_ONLY } from '@/lib/assistant/fill';
import { fmtMoney } from '../grid/money';
import { SharedRemarkCard } from '../remarks/SharedRemarkCard';
import { RemarkTallyNote } from '../remarks/RemarkTallyNote';
import { RemarkGuideNote, RemarkRulesNote } from '../remarks/RemarkRules';
import { JustifyControl, useDiffLine } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { HEAD_ORDER, headsText } from './formLines';

type ReasonField = Gstr9cReasonField;

/**
 * A "Reasons for un-reconciled difference" table of the form (6, 8, 10, 13,
 * 15). It and the justification on its difference line (5R, 7G, 9R, 12F, 14T)
 * are one remark (18 Dec 2026): typing here writes the justification too, and
 * saving the justification writes this table. A pair saved before the link
 * that says two different things is shown side by side until one is kept.
 */
export const ReasonsBox: React.FC<{ field: ReasonField; code: string; title: string; diffKey?: string }> = ({ field, code, title, diffKey }) => {
  const { docs, update, justify, canEditReasons, frozen, workings } = useWorkspace();
  const readOnly = !canEditReasons;
  const d = useDiffLine(diffKey ?? '');
  const value = docs.gstr9c[field] ?? '';
  /** 12F and 14T: the working's own reasons (c9Itc12.ts); with nothing left to explain there is nothing to type. */
  const auto = d?.explained?.text ?? '';
  const autoOnly = !!d?.explained && !d.explained.mayWrite && !d.requiresReason && !d.shared;
  const just = d?.justification?.text ?? '';
  const line = (diffKey && GSTR9C_LINKED_REASONS[diffKey]?.line) || 'the difference line';
  const differ = !!d && reasonsDiffer(just, value);
  // The justification exists but this table was never filled (saved before the link): bring it in.
  const canBringIn = !readOnly && !!d && !!just.trim() && !value.trim();
  const effectApplied = d?.justification?.effect?.status === 'applied';
  // A difference above tolerance needs its reasons here too: the filed GSTR-9C carries them.
  const required = !!d?.remarkMissing;
  const id = `gstr9c-${field}`;
  const keep = (text: string) => { if (d) justify(d.key, text, d.diff); };
  /** Its own words are being typed over the ones read from elsewhere: the box stays while it is empty. */
  const [writing, setWriting] = useState(false);
  const shared = !!d?.shared && !value.trim() && !just.trim() && !writing;
  /** Each letter is saved, so the lines that carry the same words are the ones of when typing began. */
  const twins = useRef<string[]>([]);
  const write = (v: string) => {
    // Clearing the table never clears a justification whose effect was applied (undo the effect first).
    if (d && !(effectApplied && !v.trim())) justify(d.key, v, d.diff, undefined, undefined, { twins: twins.current });
    else update('gstr9c', (doc) => ({ ...doc, [field]: v }));
  };
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id} className="text-sm">
          <span className="mr-1.5 text-muted-foreground">Table {code}</span>
          {title}
          {d?.requiresReason && <span className="ml-1 text-destructive-strong" aria-hidden>*</span>}
        </Label>
        <div className="flex items-center gap-2">
          {d && !differ && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" title={`The ${line} justification and this table are one remark: changing either changes both.`}>
              <Link2 className="h-3 w-3" /> Linked to {line}
            </span>
          )}
          {canBringIn && (
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => keep(just)}>
              <MessageSquareText className="mr-1 h-3.5 w-3.5" /> Use the {line} reason
            </Button>
          )}
        </div>
      </div>
      {auto && (
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <span className="font-medium">Written by the working: </span>{auto}
        </div>
      )}
      {d?.explained?.reported && (
        <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <span className="font-medium">{reportedLead(d.explained)}: </span>{d.explained.reported}
        </div>
      )}
      {differ ? (
        <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs">
          <p className="font-medium text-destructive-strong">
            The {line} justification and Table {code} say two different things. One matter has one remark: keep one wording and both will read it.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded border bg-card p-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">{line} justification</div>
              <div className="whitespace-pre-wrap">{just}</div>
            </div>
            <div className="rounded border bg-card p-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">Table {code}</div>
              <div className="whitespace-pre-wrap">{value}</div>
            </div>
          </div>
          {readOnly ? (
            <p className="text-[11px] text-muted-foreground">
              {frozen ? 'Verified: the verifier withdraws the verification on Review before the remark is chosen.' : 'Read only: unlock the year on Review to choose the remark.'}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => keep(just)}>Keep the {line} justification</Button>
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => keep(value)}>Keep the Table {code} text</Button>
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => keep(`${just.trim()}\n${value.trim()}`)}>Join both</Button>
            </div>
          )}
        </div>
      ) : shared ? (
        <div className="space-y-1.5">
          <SharedRemarkCard line={d!} />
          {!readOnly && <button type="button" className="text-[11px] font-medium text-primary hover:underline" onClick={() => setWriting(true)}>Write a different remark here</button>}
        </div>
      ) : autoOnly && !value.trim() ? null : (
        <Textarea
          {...PERSON_ONLY}
          id={id}
          value={value}
          rows={2}
          className={cn('min-h-[3.25rem]', (required || d?.stopped) && 'border-destructive/60 focus-visible:ring-destructive/40')}
          aria-invalid={required || !!d?.stopped || undefined}
          aria-describedby={required ? `${id}-req` : undefined}
          disabled={readOnly}
          placeholder={readOnly ? '' : auto ? `Reason for the rest of ${line}, as it should read in the filed GSTR-9C` : `Reasons as they should read in the filed GSTR-9C (also the ${line} justification)`}
          onChange={(e) => write(e.target.value)}
          onFocus={() => { twins.current = d ? twinLines(workings.diffs, d.key, workings.tolerance, false).map((x) => x.key) : []; }}
          onBlur={() => { if (!value.trim()) setWriting(false); }}
        />
      )}
      {/* Reads the text only: what is typed goes to the filed GSTR-9C exactly as it stands. */}
      {d && !differ && <RemarkTallyNote line={d} remark={value} />}
      {d && <RemarkRulesNote lineKey={d.key} remark={differ ? `${just}\n${value}` : value} onTakeOut={readOnly || differ || effectApplied ? undefined : write} />}
      {d && !readOnly && !shared && !(autoOnly && !value.trim()) && <RemarkGuideNote lineKey={d.key} />}
      {blanksWhy(value) && <p role="status" className="text-[11px] leading-snug text-destructive-strong">{blanksWhy(value)}</p>}
      {required && (
        <p id={`${id}-req`} className="text-[11px] leading-snug text-destructive-strong">
          Required: there is a difference in this table, so give its reasons here. The working cannot be marked prepared until they are typed.
        </p>
      )}
    </div>
  );
};

/**
 * A KPI tile for one 9C difference line (5R, 7G, 9R, 12F, 14T): the
 * difference and, beside it, its justification status / reason editor. The
 * split by head (or the direction) is the value's tooltip.
 */
export const DiffKpi: React.FC<{ lineKey: string; label: string; onOpen?: () => void }> = ({ lineKey, label, onOpen }) => {
  const d = useDiffLine(lineKey);
  if (!d) return null;
  const taxOnly = d.hasTax;
  const mag = taxOnly ? Math.max(...HEAD_ORDER.map((h) => Math.abs(d.diff[h]))) : Math.abs(d.diff.t);
  const tone = d.open ? 'error' : mag < 0.005 ? 'ok' : 'neutral';
  const detail = taxOnly ? headsText(d.diff) : d.direction;
  return (
    <div
      className={cn(
        'min-w-0 rounded-xl border bg-card px-4 py-3 shadow-sm',
        tone === 'ok' && 'border-success/40',
        tone === 'error' && 'border-destructive/40',
      )}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="block max-w-full truncate rounded-sm text-left text-xs font-medium text-muted-foreground hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={`${label}: open the table`}
        >
          {label}
        </button>
      ) : (
        <div className="truncate text-xs font-medium text-muted-foreground" title={label}>{label}</div>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className={cn('max-w-full truncate text-xl font-bold leading-tight tabular-nums', tone === 'error' && 'text-destructive-strong', tone === 'ok' && 'text-success-strong')} title={detail}>
          {fmtMoney(taxOnly ? totalTax(d.diff) : d.diff.t)}
        </span>
        <JustifyControl lineKey={lineKey} className="shrink-0" />
      </div>
    </div>
  );
};

/** A quiet line of reference figures shown above a manual table. */
export const RefStrip: React.FC<{ items: Array<{ label: string; value: React.ReactNode }>; className?: string }> = ({ items, className }) => (
  <div className={cn('flex flex-wrap gap-x-4 gap-y-1 rounded-md bg-muted/50 px-3 py-2 text-xs', className)}>
    {items.map((it) => (
      <span key={it.label} className="sm:whitespace-nowrap">
        <span className="text-muted-foreground">{it.label}: </span>
        <span className="font-medium tabular-nums">{it.value}</span>
      </span>
    ))}
  </div>
);
