// RCM summary on the phone (Phase 3, board PGbRcm phone 1): the financial
// year of the selected period, month by month, as saved (rcm_data, the rows
// GSTR-3B 3.1(d) and 4A(3) read), the open month first; a month opens its
// expense heads. A month is locked once its GSTR-3B is Filed. Entering and
// saving the year's grid stays on the desktop.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useLiveChanges } from '@/lib/live/useLive';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { ChooseClient, Pill, rupee, shortMonth, usePhoneClient } from './common';
import { ReadSheet } from './TwoBPhone';

interface RcmRow { particulars: string; rate: string; supply_type: string; month: string; taxable_value: number | null; cgst_2_5: number | null; cgst_9: number | null; sgst_2_5: number | null; sgst_9: number | null; igst_5: number | null; igst_18: number | null }

const FY_MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
const num = (v: number | null | undefined) => Number(v) || 0;
const rowTax = (r: RcmRow) => num(r.cgst_2_5) + num(r.cgst_9) + num(r.sgst_2_5) + num(r.sgst_9) + num(r.igst_5) + num(r.igst_18);

/** "11/2026" → FY "2026-27" and its months as "Apr-26" … "Mar-27", with MM/YYYY. */
function fyOf(period: string): { fy: string; months: { short: string; mmyyyy: string }[] } {
  const [mm, yyyy] = period.split('/').map(Number);
  const start = mm >= 4 ? yyyy : yyyy - 1;
  const months = FY_MONTHS.map((m, i) => {
    const year = i < 9 ? start : start + 1;
    const monthNo = ((i + 3) % 12) + 1;
    return { short: `${m}-${String(year).slice(-2)}`, mmyyyy: `${String(monthNo).padStart(2, '0')}/${year}` };
  });
  return { fy: `${start}-${String(start + 1).slice(-2)}`, months };
}

const RcmPhone: React.FC = () => {
  const { selectedClientId } = useClient();
  const { selectedMonth } = useMonth();
  const { client } = usePhoneClient(selectedClientId);
  const { fy, months } = useMemo(() => fyOf(selectedMonth), [selectedMonth]);
  const [view, setView] = useState<'month' | 'head'>('month');
  const [rows, setRows] = useState<RcmRow[] | null>(null);
  const [filed, setFiled] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);

  const seq = useRef(0);
  const load = useCallback(async (quiet = false) => {
    if (!selectedClientId) return;
    const mine = ++seq.current;
    if (!quiet) setRows(null);
    const [r, f] = await Promise.all([
      supabase.from('rcm_data').select('particulars, rate, supply_type, month, taxable_value, cgst_2_5, cgst_9, sgst_2_5, sgst_9, igst_5, igst_18').eq('client_id', selectedClientId).eq('financial_year', fy).order('particulars'),
      supabase.from('filing_status').select('period_month, status').eq('client_id', selectedClientId).in('return_type', ['GSTR-3B', 'GSTR-3B (Q)']).in('period_month', months.map((m) => m.mmyyyy)),
    ]);
    if (mine !== seq.current) return;
    if (quiet && (r.error || f.error)) throw r.error || f.error;
    setRows((r.data ?? []) as RcmRow[]);
    setFiled(new Set(((f.data ?? []) as { period_month: string; status: string }[]).filter((x) => x.status === 'Filed').map((x) => shortMonth(x.period_month))));
  }, [selectedClientId, fy, months]);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['rcm_data', 'filing_status'], { clientId: selectedClientId, fy }, () => load(true));

  const byMonth = useMemo(() => {
    const m = new Map<string, { heads: number; taxable: number; tax: number }>();
    for (const r of rows ?? []) {
      if (!num(r.taxable_value)) continue;
      const e = m.get(r.month) ?? { heads: 0, taxable: 0, tax: 0 };
      e.heads += 1; e.taxable += num(r.taxable_value); e.tax += rowTax(r);
      m.set(r.month, e);
    }
    return m;
  }, [rows]);
  const byHead = useMemo(() => {
    const m = new Map<string, { taxable: number; tax: number; rate: string }>();
    for (const r of rows ?? []) {
      const e = m.get(r.particulars) ?? { taxable: 0, tax: 0, rate: r.rate };
      e.taxable += num(r.taxable_value); e.tax += rowTax(r);
      m.set(r.particulars, e);
    }
    return [...m.entries()].filter(([, v]) => v.taxable).sort((a, b) => b[1].tax - a[1].tax);
  }, [rows]);

  const cur = shortMonth(selectedMonth);
  const curFig = byMonth.get(cur) ?? { heads: 0, taxable: 0, tax: 0 };
  const yearTax = [...byMonth.values()].reduce((t, v) => t + v.tax, 0);
  const openRows = (rows ?? []).filter((r) => r.month === open && num(r.taxable_value));

  return (
    <PhonePage title="RCM summary" subtitle={client ? `${client.name} · FY ${fy}` : undefined}>
      {!selectedClientId ? <ChooseClient what="RCM" /> : !rows ? <SkeletonList rows={6} /> : (
        <>
          <Segmented label="RCM" value={view} onChange={(k) => setView(k as typeof view)} options={[{ key: 'month', label: 'By month' }, { key: 'head', label: 'By expense head' }]} />
          <KpiTile label={`${periodLabel(selectedMonth)} · ${filed.has(cur) ? 'filed' : 'open'} · Table 3.1(d)`} value={rupee(curFig.tax, true)}
            sub={`Taxable ${rupee(curFig.taxable, true)} · ITC 4A(3) ${rupee(curFig.tax, true)} · year ${rupee(yearTax)}`} onClick={() => setOpen(cur)} />
          {view === 'month' ? (
            <ListGroup label="Months">
              {months.filter((m) => byMonth.has(m.short) || m.short === cur).reverse().map((m) => {
                const f = byMonth.get(m.short) ?? { heads: 0, taxable: 0, tax: 0 };
                return (
                  <ListRow key={m.short} onClick={() => setOpen(m.short)} title={periodLabel(m.mmyyyy)} sub={`${f.heads} heads · taxable ${rupee(f.taxable)}`}
                    trailing={<span className="flex items-center gap-2">{rupee(f.tax)}<Pill tone={filed.has(m.short) ? 'neutral' : 'info'}>{filed.has(m.short) ? 'Filed' : 'Open'}</Pill></span>} />
                );
              })}
            </ListGroup>
          ) : byHead.length === 0 ? <EmptyState title="No RCM this year" /> : (
            <ListGroup label={`Expense heads · FY ${fy}`}>
              {byHead.map(([name, v]) => <ListRow key={name} title={name} sub={`Rate ${v.rate} · taxable ${rupee(v.taxable)}`} trailing={rupee(v.tax)} />)}
            </ListGroup>
          )}
          <p className="px-1 text-xs text-muted-foreground">RCM entries are typed and saved on the desktop; a filed month stays locked.</p>
        </>
      )}
      <ReadSheet open={!!open} onClose={() => setOpen(null)} title={open ? `RCM · ${open}` : ''}>
        {openRows.length ? (
          <KeyValueCard rows={openRows.map((r) => ({ label: `${r.particulars} (${r.rate})`, value: `${rupee(r.taxable_value)} · tax ${rupee(rowTax(r), true)}`, numeric: true }))} />
        ) : <EmptyState title="No RCM this month" />}
      </ReadSheet>
    </PhonePage>
  );
};

export default RcmPhone;
