// GSTR-1 on the phone (Phase 3, board PGbGstr1): the month's return as the
// desktop summarises it (buildGstr1Summary, amendments at their difference
// through loadGstr1History), section by section, and where it stands. Staff
// pick the client and period in the shell's chips; a client's own login (its
// Returns tab) sees only its own GSTIN and picks the period here. Read-only:
// the upload to the portal, the pulls and the Excel / JSON import stay on the
// desktop.
import React, { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { useMonth } from '@/contexts/MonthContext';
import { buildGstr1Summary, gstr1TotalLabel, type Gstr1SummaryRow } from '@/utils/buildGstr1Summary';
import { loadGstr1History } from '@/lib/gstr1/loadGstr1History';
import type { Gstr1History } from '@/lib/gstr1/amendments';
import { effectiveFilingReturnType } from '@/lib/markFilingPushed';
import { DeskOnlyNote, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import { ChooseClient, HeadsGrid, Pill, dayLabel, rupee, shortMonth, usePhoneClient } from './common';
import { ReadSheet } from './TwoBPhone';

/** This month and the 17 before it, newest first (MM/YYYY). */
function recentPeriods(): string[] {
  const out: string[] = [];
  const d = new Date();
  d.setDate(1);
  for (let i = 0; i < 18; i++) {
    out.push(`${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`);
    d.setMonth(d.getMonth() - 1);
  }
  return out;
}

interface Filing { status: string | null; arn: string | null; filed_date: string | null; pushed_at: string | null }

const Gstr1Phone: React.FC = () => {
  const { user, isStaffRole } = useAuth();
  const staff = isStaffRole();
  const { selectedClientId } = useClient();
  const { selectedMonth, setSelectedMonth } = useMonth();
  // A client's own login: its own GSTIN only (as the desktop page does).
  const clientId = staff ? selectedClientId : (user?.role === 'client' ? user.id : null);
  const { client } = usePhoneClient(clientId);
  const [raw, setRaw] = useState<{ key: string; json: unknown; updated: string | null } | null>(null);
  const [filing, setFiling] = useState<Filing | null>(null);
  const [history, setHistory] = useState<Gstr1History>({});
  const [open, setOpen] = useState<Gstr1SummaryRow | null>(null);
  const key = `${clientId}|${selectedMonth}`;

  useEffect(() => {
    if (!clientId) return;
    let live = true;
    setRaw(null); setFiling(null); setHistory({});
    void supabase.from('gstr1_data').select('raw_json, updated_at').eq('client_id', clientId).eq('period_month', shortMonth(selectedMonth)).maybeSingle()
      .then(({ data }) => {
        if (!live) return;
        const json = (data as { raw_json?: unknown } | null)?.raw_json ?? null;
        setRaw({ key, json, updated: (data as { updated_at?: string } | null)?.updated_at ?? null });
        if (json) loadGstr1History(clientId, json).then((h) => { if (live) setHistory(h); }).catch(() => undefined);
      });
    void effectiveFilingReturnType(clientId, 'GSTR-1', selectedMonth).then((rt) =>
      supabase.from('filing_status').select('status, arn, filed_date, pushed_at').eq('client_id', clientId).eq('return_type', rt).eq('period_month', selectedMonth).maybeSingle(),
    ).then(({ data }) => { if (live) setFiling((data as Filing | null) ?? { status: null, arn: null, filed_date: null, pushed_at: null }); });
    return () => { live = false; };
  }, [clientId, selectedMonth, key]);

  const filed = filing?.status === 'Filed';
  const summary = useMemo(() => (raw?.key === key && raw.json ? buildGstr1Summary(raw.json, { filed, gstr1History: history }) : null), [raw, key, filed, history]);
  const total = summary ? summary.totals.igst + summary.totals.cgst + summary.totals.sgst + summary.totals.cess : 0;

  const periodPicker = !staff ? (
    <label className="flex h-11 items-center justify-between gap-2 rounded-xl border border-input bg-card px-3 text-[15px]">
      <span className="text-muted-foreground">Period</span>
      <select value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} aria-label="Period" className="bg-transparent text-right font-semibold outline-none">
        {recentPeriods().map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}
      </select>
    </label>
  ) : null;

  const body = () => {
    if (!clientId) return <ChooseClient what="GSTR-1" />;
    if (!raw || raw.key !== key || !filing) return <SkeletonList rows={6} />;
    if (!summary) return <EmptyState title="No GSTR-1 data" body={`Nothing saved for ${periodLabel(selectedMonth)} yet.${staff ? ' It is imported on the desktop.' : ''}`} />;
    return (
      <>
        <KpiTile label={`Tax · ${gstr1TotalLabel(summary.totalBasis)}`} value={rupee(total, true)} sub={`Taxable ${rupee(summary.totals.value, true)}`} />
        <HeadsGrid heads={{ igst: summary.totals.igst, cgst: summary.totals.cgst, sgst: summary.totals.sgst, cess: summary.totals.cess }} />
        <KeyValueCard rows={[
          { label: 'Status', value: <Pill tone={filed ? 'ok' : filing.pushed_at ? 'info' : 'neutral'}>{filing.status ?? 'Not started'}</Pill> },
          ...(filing.arn ? [{ label: 'ARN', value: filing.arn }] : []),
          ...(filing.filed_date ? [{ label: 'Filed on', value: dayLabel(filing.filed_date) }] : []),
          ...(filing.pushed_at ? [{ label: 'Uploaded', value: dayLabel(filing.pushed_at) }] : []),
        ]} />
        {summary.amendmentsLeftOut.length ? (
          <p className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-[13px]">Amendments not in the total: {summary.amendmentsLeftOut.map((a) => a.label).join(', ')}.</p>
        ) : null}
        <ListGroup label="Sections">
          {summary.sections.filter((s) => s.count || s.value).map((s) => (
            <ListRow key={s.code} onClick={() => setOpen(s)} leading={<span className="w-11 text-xs font-semibold text-muted-foreground">{s.code}</span>}
              title={s.title} sub={`${s.count} ${s.docType === '-' ? 'rows' : s.docType.toLowerCase() + (s.count === 1 ? '' : 's')}`} trailing={rupee(s.value)} />
          ))}
        </ListGroup>
      </>
    );
  };

  return (
    <PhonePage title={staff ? 'GSTR-1' : 'Returns'} subtitle={client ? `${client.name} · GSTR-1 · ${periodLabel(selectedMonth)}` : undefined}>
      {periodPicker}
      {body()}
      {staff && clientId ? <DeskOnlyNote kind="push" fact="Pulls of filed status and e-invoices start there too; filing with EVC or DSC is on the portal." /> : null}
      <ReadSheet open={!!open} onClose={() => setOpen(null)} title={open ? `${open.code} ${open.title}` : ''}>
        {open ? (
          <>
            <KeyValueCard rows={[
              { label: 'Records', value: String(open.count) },
              { label: 'Value', value: rupee(open.value, true), numeric: true },
            ]} />
            <HeadsGrid heads={{ igst: open.igst, cgst: open.cgst, sgst: open.sgst, cess: open.cess }} paise />
          </>
        ) : null}
      </ReadSheet>
    </PhonePage>
  );
};

export default Gstr1Phone;
