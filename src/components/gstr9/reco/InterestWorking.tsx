import React, { useState } from 'react';
import { CalendarClock, ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fmtDay, type InterestLine } from '@/lib/gstr9/interest50';
import type { Tax } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { FigureTable, type FigColumn, type FigRow } from './FigureTable';

// Interest u/s 50, line by line (interest50.ts): what it runs on, from, to, days, rate and interest, and
// the one date per client and FY it runs to. The date is not a figure of the return, so it stays open on
// a verified or locked working for whoever holds the duty set_annual_interest_date.

type Head = 'i' | 'c' | 's' | 'x' | 'all';
const HEAD_LABEL: Record<Head, string> = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess', all: 'All heads' };
const of = (t: Tax, h: Head) => (h === 'all' ? t.i + t.c + t.s + t.x : t[h]);

/** The "Interest u/s 50 up to" date: entered, or each line's default. */
export const InterestDateField: React.FC<{ defaultNote?: string; className?: string }> = ({ defaultNote, className }) => {
  const { interestDate, canSetInterestDate, setInterestDate } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const save = async (v: string | null) => {
    if ((v ?? null) === (interestDate?.interestTo ?? null)) return;
    setBusy(true);
    await setInterestDate(v);
    setBusy(false);
  };
  return (
    <div className={`flex flex-wrap items-center gap-2 text-xs ${className ?? ''}`}>
      <CalendarClock className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="font-semibold">Calculate interest up to</span>
      <Input
        key={interestDate?.interestTo ?? 'none'}
        type="date"
        className="h-8 w-40 text-xs"
        disabled={!canSetInterestDate || busy}
        defaultValue={interestDate?.interestTo ?? ''}
        onBlur={(e) => { const v = e.target.value; void save(v || null); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        title={canSetInterestDate ? 'Every interest line of this working and Payables run to this date' : 'Needs the duty “Set the interest date” (Settings › User Control › Roles & Responsibilities)'}
      />
      {interestDate ? (
        <>
          <span className="text-muted-foreground">
            Set by {interestDate.setByName ?? 'staff'}, {new Date(interestDate.setAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
          </span>
          {canSetInterestDate && (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void save(null)}>Clear</Button>
          )}
        </>
      ) : (
        <span className="text-muted-foreground">{defaultNote ?? 'Not entered: each line runs to its own default date.'}</span>
      )}
      {!canSetInterestDate && <span className="text-muted-foreground">(needs the duty “Set the interest date”)</span>}
    </div>
  );
};

/** The working behind an interest figure, collapsible; `head` follows the card's head switch. */
export const InterestWorking: React.FC<{
  lines: InterestLine[];
  head?: Head;
  label?: string;
  defaultOpen?: boolean;
  /** Show the date field above the table (default true). */
  withDate?: boolean;
  defaultNote?: string;
}> = ({ lines, head = 'all', label = 'How the interest u/s 50 is worked', defaultOpen = false, withDate = true, defaultNote }) => {
  const [open, setOpen] = useState(defaultOpen);
  const total = lines.reduce((s, l) => s + of(l.interest, head), 0);
  const columns: FigColumn[] = [
    { key: 'amt', header: `Amount (${HEAD_LABEL[head]})`, width: 120 },
    { key: 'from', header: 'From', width: 170 },
    { key: 'to', header: 'To', width: 96 },
    { key: 'days', header: 'Days', width: 64 },
    { key: 'rate', header: 'Rate', width: 64 },
    { key: 'int', header: 'Interest', width: 110 },
  ];
  const rows: FigRow[] = lines.map((l) => ({
    key: l.key,
    label: l.label,
    note: l.less ? undefined : l.notUtilised ? <span className="text-muted-foreground">credit not utilised (rule 88B(3)): no interest</span>
      : l.typed ? <span className="text-muted-foreground">interest typed over the formula</span> : undefined,
    values: { amt: of(l.base, head), int: of(l.interest, head) },
    cells: l.less ? { from: <span className="tabular-nums">{fmtDay(l.from)} <span className="text-muted-foreground">(paid)</span></span> } : {
      from: <span className="tabular-nums" title={l.fromNote}>{fmtDay(l.from)} <span className="block text-xs text-muted-foreground">({l.fromNote})</span></span>,
      to: <span className="tabular-nums">{fmtDay(l.to)}</span>,
      days: <span className="tabular-nums">{l.days}</span>,
      rate: <span className="tabular-nums">{(l.rate * 100).toFixed(0)}%</span>,
    },
  }));
  return (
    <div className="space-y-2 rounded border border-border p-2">
      <button type="button" className="flex w-full items-center gap-1 text-left text-xs font-semibold" onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        {label}
        <span className="ml-auto font-normal text-muted-foreground tabular-nums">
          {lines.length} line{lines.length === 1 ? '' : 's'} · to {lines[0] ? fmtDay(lines[lines.length - 1].to) : '—'} · {total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      </button>
      {open && (
        <>
          {withDate && <InterestDateField defaultNote={defaultNote} />}
          {lines.length ? (
            <FigureTable
              label={label}
              columns={columns}
              rows={rows}
              firstHeader="Interest runs on"
              labelWidth={260}
              footer={[{ key: 'total', label: 'Interest u/s 50', kind: 'total', values: { int: total } }]}
            />
          ) : <div className="text-xs text-muted-foreground">Nothing short: no interest u/s 50.</div>}
          <div className="text-[11px] text-muted-foreground">
            Simple interest: amount × 18% × days ÷ 365. Days run from the day after “From” up to the date above. Each line starts on the date the law sets: a month reversed short from that month’s GSTR-3B due date (s.50), the Rule 42 year-end true-up from 1 April after the year (rule 42(2)). What a later GSTR-3B reversed stops there, and what the year’s final does not need carries none. On a GSTR-3B filed late it runs on the tax paid in cash only; on tax left out of its month’s GSTR-3B, on the whole tax (rule 88B).
          </div>
        </>
      )}
    </div>
  );
};
