// The Vendor GSTIN Risk Report on the phone: how many vendors need a person,
// then the work lists the desktop shows (Act now, Your decision), one card a
// vendor under its question, read only. The report's own sheets are read, so
// the phone, the desktop and the Excel agree. Nothing is pulled here.
import React, { useState } from 'react';
import { ChipRow, EmptyState } from '@/components/phone';
import { cn } from '@/lib/utils';
import type { ReportSheet, ReportTable } from '@/utils/allClientsReports';

const CAP = 100;
const rowsOf = (s: ReportSheet) => s.rows.map((r, i) => ({ r, section: s.rowKinds?.[i] === 'section' })).filter((x) => x.section || x.r.slice(1).some((c) => c !== ''));
const money = (v: string | number) => (typeof v === 'number' ? `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '');

export const VendorRiskPhoneList: React.FC<{ table: ReportTable }> = ({ table }) => {
  const lists = ['Act now', 'Your decision'].flatMap((n) => { const s = table.extraSheets?.find((x) => x.name === n); return s ? [{ name: n, rows: rowsOf(s) }] : []; });
  const count = (l: { rows: { r: (string | number)[]; section: boolean }[] }) => new Set(l.rows.filter((x) => !x.section).map((x) => x.r[1])).size;
  const [picked, setPicked] = useState<string | null>(null);
  const on = lists.find((l) => l.name === picked) ?? lists.find((l) => count(l) > 0) ?? lists[0];
  if (!on) return null;
  const shown = on.rows.slice(0, CAP);
  const lead = table.alerts?.[0];
  return (
    <section className="flex flex-col gap-3">
      {lead ? (
        <p role="status" className={cn('rounded-2xl border px-4 py-3 text-[13px] leading-snug', lead.tone === 'bad' ? 'border-destructive/40 bg-destructive/10' : lead.tone === 'warn' ? 'border-warning/40 bg-warning/15' : 'border-success/30 bg-success/10')}>{lead.text}</p>
      ) : null}
      <ChipRow label="Work list" value={on.name} onChange={setPicked} chips={lists.map((l) => ({ key: l.name, label: l.name, count: count(l) }))} />
      {count(on) === 0 ? <EmptyState title="Nothing here" body={on.name === 'Act now' ? 'No vendor has to be acted on now.' : 'No question is left for you.'} /> : (
        <ul className="flex flex-col gap-2">
          {shown.map(({ r, section }, i) => (section ? (
            <li key={i} className="px-1 pt-2 text-[13px] font-semibold text-muted-foreground">{r[0]}</li>
          ) : (
            <li key={i} className="rounded-2xl border border-border/60 bg-card px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-[15px] font-semibold leading-5">{r[0]}</span>
                <span className="flex-none text-[15px] font-semibold tabular-nums">{money(r[3])}</span>
              </div>
              <div className="text-xs text-muted-foreground">{r[1]}</div>
              <p className="mt-2 text-[13px] leading-snug">{r[2]}</p>
              <p className="mt-2 text-[13px] leading-snug"><span className="font-semibold">What to do: </span>{r[4]}</p>
            </li>
          )))}
        </ul>
      )}
      {on.rows.length > CAP ? <p className="px-1 text-xs text-muted-foreground">The largest are shown; the Excel lists them all.</p> : null}
    </section>
  );
};

export default VendorRiskPhoneList;
