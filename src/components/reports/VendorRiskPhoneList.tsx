// The Vendor GSTIN Risk Report on the phone: how many vendors need a person,
// then the work lists the desktop shows (Act now, Your decision), every
// cancelled or suspended vendor, and the answers
// given, one card a vendor under its question, each with Record answer (or Take
// back) for a person with the duty. The report's own sheets are read, so
// the phone, the desktop and the Excel agree. Nothing is pulled here.
import React, { useState } from 'react';
import { ChipRow, EmptyState } from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import type { ReportSheet, ReportTable } from '@/utils/allClientsReports';
import { VendorAnswerForm, type AnswerRequest } from './VendorAnswerForm';

/** The sheet of vendorRiskReports.ts (ENDED_SHEET), by name: the report builder is not loaded for the view. */
const ENDED = 'Cancelled and suspended';
const CAP = 100;
const rowsOf = (s: ReportSheet) => s.rows.map((r, i) => ({ r, i, section: s.rowKinds?.[i] === 'section' })).filter((x) => x.section || x.r.slice(1).some((c) => c !== ''));
const money = (v: string | number) => (typeof v === 'number' ? `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '');

export const VendorRiskPhoneList: React.FC<{ table: ReportTable; onTable?: (t: ReportTable) => void }> = ({ table, onTable }) => {
  const { can } = useAuth();
  const [asked, setAsked] = useState<AnswerRequest | null>(null);
  const va = table.vendorAnswers;
  const mayAnswer = !!va && !!onTable && can('decide_vendor_risk', va.clientId);
  const given = va?.givenSheet ?? 'Answers';
  const lists = ['Act now', 'Your decision', ENDED, given].flatMap((n) => { const s = table.extraSheets?.find((x) => x.name === n); return s ? [{ name: n, rows: rowsOf(s) }] : []; });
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
      {count(on) === 0 ? <EmptyState title="Nothing here" body={on.name === 'Act now' ? 'No vendor has to be acted on now.' : on.name === ENDED ? 'No vendor of the year is known to be cancelled or suspended.' : 'No question is left for you.'} /> : (
        <ul className="flex flex-col gap-2">
          {shown.map(({ r, i, section }) => (section ? (
            <li key={i} className="px-1 pt-2 text-[13px] font-semibold text-muted-foreground">{r[0]}</li>
          ) : (
            <li key={i} className="rounded-2xl border border-border/60 bg-card px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-[15px] font-semibold leading-5">{r[0]}</span>
                <span className="flex-none text-[15px] font-semibold tabular-nums">{money(r[on.name === given || on.name === ENDED ? 4 : 3])}</span>
              </div>
              <div className="text-xs text-muted-foreground">{r[1]}</div>
              <p className={cn('mt-2 text-[13px] leading-snug', on.name === ENDED && 'font-semibold')}>{r[2]}{on.name === ENDED ? `, from ${r[3]}` : ''}</p>
              {on.name === ENDED ? <p className="mt-1 text-[13px] leading-snug">{r[8]}</p> : null}
              {on.name === given ? (
                <>
                  <p className="mt-2 text-[13px] font-semibold leading-snug">{r[3]}</p>
                  <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{r[5]}, {r[6]}{r[7] !== '—' ? `: ${r[7]}` : ''}</p>
                  <p className="mt-1 text-[13px] leading-snug">{r[8]}</p>
                </>
              ) : <p className="mt-2 text-[13px] leading-snug"><span className="font-semibold">What to do: </span>{r[on.name === ENDED ? 9 : 4]}</p>}
              {mayAnswer && va.items[on.name]?.[i] ? (
                <button type="button" onClick={() => setAsked({ items: [va.items[on.name][i]!], takeBack: on.name === given })}
                  className="mt-3 h-11 w-full rounded-xl border border-input bg-card text-[15px] font-semibold text-primary">{on.name === given ? 'Take back' : 'Record answer'}</button>
              ) : null}
            </li>
          )))}
        </ul>
      )}
      {on.rows.length > CAP ? <p className="px-1 text-xs text-muted-foreground">The largest are shown; the Excel lists them all.</p> : null}
      {va && mayAnswer ? <VendorAnswerForm phone answers={va} request={asked} onClose={() => setAsked(null)} onTable={onTable} /> : null}
    </section>
  );
};

export default VendorRiskPhoneList;
