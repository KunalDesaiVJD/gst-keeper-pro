// GST running update on the phone (Phase 3, board PGbRunning): each row is a
// correction to give effect in a return, "Effect given" (its remarks written)
// the progress. All clients with their corrections given out of total, a
// person view, and one correction's facts with its instruction written on
// the phone (saveRunningUpdateRemarks: one row, guarded, its history kept)
// for a holder of Edit update sheet. Adding rows stays on the desktop.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { needsItcSrNo, saveRunningUpdateRemarks } from '@/lib/gstRunningUpdateWrites';
import { ChipRow, EmptyState, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage, Segmented, SkeletonList } from '@/components/phone';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { Initials, Pill, rupee } from './common';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';

interface Update {
  id: string; client_id: string; client_name: string; update_effect_month: string; update_in_return: string; update_type: string;
  update_instructions_by: string; matter_brief: string; taxable_value: number; cgst: number; sgst: number; igst: number; interest: number;
  effect_month: string; remarks: string; itc_section: string; itc_sr_no: string;
}
const tax = (u: Update) => u.cgst + u.sgst + u.igst;
const given = (u: Update) => !!u.remarks.trim();

const RunningUpdatePhone: React.FC = () => {
  const { user, canEditUpdateSheet } = useAuth();
  const canEdit = canEditUpdateSheet();
  const [rows, setRows] = useState<Update[] | null>(null);
  const [view, setView] = useState<'client' | 'person'>('client');
  const [filter, setFilter] = useState<'all' | 'pending' | 'given'>('pending');
  const [client, setClient] = useState<string | null>(null);
  const [open, setOpen] = useState<Update | null>(null);

  const load = useCallback(async (quiet = false) => {
    const { data, error } = await supabase.from('gst_running_updates')
      .select('id, client_id, update_effect_month, update_in_return, update_type, update_instructions_by, matter_brief, taxable_value, cgst, sgst, igst, interest, effect_month, remarks, itc_section, itc_sr_no, clients(name)')
      .order('created_at', { ascending: false });
    if (error && quiet) throw error;
    if (error) { toast.error(`Could not load the update sheet: ${error.message}`); setRows([]); return; }
    setRows(((data ?? []) as Record<string, unknown>[]).map((d) => ({
      id: d.id as string, client_id: d.client_id as string, client_name: ((d.clients as { name?: string } | null)?.name) ?? '',
      update_effect_month: (d.update_effect_month as string) || '', update_in_return: (d.update_in_return as string) || '', update_type: (d.update_type as string) || '',
      update_instructions_by: (d.update_instructions_by as string) || '', matter_brief: (d.matter_brief as string) || '',
      taxable_value: Number(d.taxable_value) || 0, cgst: Number(d.cgst) || 0, sgst: Number(d.sgst) || 0, igst: Number(d.igst) || 0, interest: Number(d.interest) || 0,
      effect_month: (d.effect_month as string) || '', remarks: (d.remarks as string) || '', itc_section: (d.itc_section as string) || '', itc_sr_no: (d.itc_sr_no as string) || '',
    })));
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['gst_running_updates', 'clients'], {}, async (e) => {
    await load(true);
    if (e.reset || e.changes.some((c) => c.table === 'gst_running_updates')) noteLiveUpdate(e, 'GST update sheet');
  });
  // The open correction as the database holds it now (null once it is deleted).
  const openNow = open ? (rows ?? []).find((u) => u.id === open.id) ?? null : null;

  const filtered = useMemo(() => (rows ?? []).filter((u) => filter === 'all' || (filter === 'given' ? given(u) : !given(u))), [rows, filter]);
  const groups = useMemo(() => {
    const key = (u: Update) => (view === 'client' ? u.client_id : u.update_instructions_by || 'Not named');
    const m = new Map<string, { label: string; all: Update[] }>();
    for (const u of rows ?? []) {
      const k = key(u);
      const g = m.get(k) ?? { label: view === 'client' ? u.client_name : k, all: [] };
      g.all.push(u); m.set(k, g);
    }
    return [...m.entries()].map(([k, g]) => ({ key: k, ...g, pending: g.all.filter((u) => !given(u)) }))
      .filter((g) => filter === 'all' || (filter === 'pending' ? g.pending.length : g.all.length - g.pending.length))
      .sort((a, b) => b.pending.length - a.pending.length || a.label.localeCompare(b.label));
  }, [rows, view, filter]);

  if (!rows) return <PhonePage title="GST update sheet"><SkeletonList rows={6} /></PhonePage>;
  const pending = rows.filter((u) => !given(u));
  const inGroup = client ? filtered.filter((u) => (view === 'client' ? u.client_id : u.update_instructions_by || 'Not named') === client) : [];
  const groupLabel = groups.find((g) => g.key === client)?.label ?? '';

  return (
    <PhonePage title={client ? groupLabel : 'GST update sheet'} subtitle={client ? (view === 'client' ? 'Client' : 'Instructions by') : 'Corrections to give effect in a return'}>
      {client ? (
        <>
          <button type="button" onClick={() => setClient(null)} className="flex h-11 items-center gap-1 self-start text-[15px] font-semibold text-primary"><ChevronLeft className="h-5 w-5" aria-hidden />{view === 'client' ? 'All clients' : 'All people'}</button>
          <ListGroup label={`Corrections · ${inGroup.length}`}>
            {inGroup.map((u) => (
              <ListRow key={u.id} onClick={() => setOpen(u)} title={u.matter_brief || u.update_type}
                sub={`${u.update_type} · ${u.update_effect_month} → ${u.update_in_return}${view === 'person' ? ` · ${u.client_name}` : ''}`}
                trailing={<span className="flex flex-col items-end gap-1"><span>{rupee(tax(u))}</span><Pill tone={given(u) ? 'ok' : 'warn'}>{given(u) ? 'Given' : 'Pending'}</Pill></span>} />
            ))}
          </ListGroup>
        </>
      ) : (
        <>
          <ChipRow label="Status" value={filter} onChange={(k) => setFilter(k as typeof filter)} chips={[
            { key: 'all', label: 'All', count: rows.length }, { key: 'pending', label: 'Pending', count: pending.length }, { key: 'given', label: 'Given', count: rows.length - pending.length },
          ]} />
          <KpiTile label="Tax effect still to give" value={rupee(pending.reduce((t, u) => t + tax(u), 0), true)}
            sub={`${pending.length} pending corrections across ${new Set(pending.map((u) => u.client_id)).size} clients`} />
          <Segmented label="Group by" value={view} onChange={(k) => setView(k as typeof view)} options={[{ key: 'client', label: 'By client' }, { key: 'person', label: 'By person' }]} />
          {groups.length === 0 ? <EmptyState title="Nothing here" body="No corrections match." /> : (
            <ListGroup>
              {groups.map((g) => (
                <ListRow key={g.key} onClick={() => setClient(g.key)} leading={<Initials name={g.label} />} title={g.label}
                  sub={`${g.all.length} ${g.all.length === 1 ? 'correction' : 'corrections'}${g.pending.length ? ` · ${rupee(g.pending.reduce((t, u) => t + tax(u), 0))} pending` : ''}`}
                  trailing={<Pill tone={g.pending.length ? 'warn' : 'ok'}>{g.all.length - g.pending.length} of {g.all.length}</Pill>} />
              ))}
            </ListGroup>
          )}
          <p className="px-1 text-xs text-muted-foreground">New corrections are added on the desktop.</p>
        </>
      )}
      <CorrectionSheet row={openNow ?? open} deleted={!!open && !openNow} canEdit={canEdit} onClose={() => setOpen(null)} onSave={async (u, remarks) => {
        await saveRunningUpdateRemarks(u, remarks, user?.id ?? null);
        toast.success(remarks.trim() ? 'Effect given recorded.' : 'Marked pending again.');
        await load();
      }} />
    </PhonePage>
  );
};

const CorrectionSheet: React.FC<{ row: Update | null; deleted: boolean; canEdit: boolean; onClose: () => void; onSave: (u: Update, remarks: string) => Promise<void> }> = ({ row, deleted, canEdit, onClose, onSave }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // The remarks the text was written over: another person's change to them is
  // taken while nothing is typed here, else shown next to the typing.
  const [from, setFrom] = useState({ id: '', remarks: '' });
  const id = row?.id ?? '';
  const saved = row?.remarks ?? '';
  useEffect(() => {
    if (id === from.id && saved === from.remarks) return;
    if (id !== from.id || text === from.remarks) { setText(saved); setFrom({ id, remarks: saved }); }
    else if (text === saved) setFrom({ id, remarks: saved });
  }, [id, saved, from, text]);
  const theirs = id && id === from.id && saved !== from.remarks && text !== from.remarks ? saved : null;
  const blocked = row ? needsItcSrNo({ ...row, remarks: text }) : false;
  return (
    <Drawer shouldScaleBackground={false} open={!!row} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DrawerContent className="max-h-[92dvh] px-4 pb-[max(16px,env(safe-area-inset-bottom))]">
        <DrawerTitle className="pt-2 text-[17px] font-semibold">{row?.matter_brief || row?.update_type}</DrawerTitle>
        <DrawerDescription className="text-[13px]">{row ? `${row.client_name} · by ${row.update_instructions_by || 'not named'}` : ''}</DrawerDescription>
        {row ? (
          <div className="mt-3 flex flex-col gap-3 overflow-y-auto">
            <KeyValueCard rows={[
              { label: 'Type', value: row.update_type },
              { label: 'Mistake → effect month', value: `${row.effect_month || '—'} → ${row.update_effect_month}` },
              { label: 'Update in', value: row.update_in_return },
              { label: 'Taxable', value: rupee(row.taxable_value, true), numeric: true },
              { label: 'IGST / CGST / SGST', value: `${rupee(row.igst)} / ${rupee(row.cgst)} / ${rupee(row.sgst)}`, numeric: true },
              { label: 'Interest', value: rupee(row.interest, true), numeric: true },
              ...(row.itc_section ? [{ label: 'ITC Sr No', value: `${row.itc_section} ${row.itc_sr_no}` }] : []),
            ]} />
            <label className="flex flex-col gap-1 text-[13px] font-medium">
              Instruction and remarks {canEdit ? '(written = effect given)' : ''}
              <textarea value={text} onChange={(e) => setText(e.target.value)} readOnly={!canEdit} rows={4} className="rounded-xl border border-input bg-card px-3 py-2 text-[15px] font-normal" />
            </label>
            {deleted ? <p role="alert" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-[13px]">Someone deleted this correction, so it can no longer be saved.</p> : null}
            {theirs !== null && !deleted ? (
              <div role="alert" className="flex flex-col gap-2 rounded-xl bg-warning/10 px-3.5 py-2.5 text-[13px]">
                <p>Someone else changed these remarks to: <b className="font-semibold">{theirs || 'blank'}</b>. Your typing is kept.</p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => { setText(theirs); setFrom({ id, remarks: theirs }); }} className="h-11 flex-1 rounded-xl border border-input bg-card font-semibold">Take theirs</button>
                  <button type="button" onClick={() => setFrom({ id, remarks: theirs })} className="h-11 flex-1 rounded-xl border border-input bg-card font-semibold">Keep mine</button>
                </div>
              </div>
            ) : null}
            {blocked ? <p className="text-[13px] text-destructive">This type needs its ITC Sr No: pick it on the desktop first.</p> : null}
            {canEdit ? (
              <div className="flex gap-2.5">
                <button type="button" disabled={busy} onClick={onClose} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
                <button type="button" disabled={busy || blocked || deleted || theirs !== null || text.trim() === row.remarks.trim()} onClick={async () => {
                  setBusy(true);
                  try { await onSave(row, text); onClose(); } catch (e) { toast.error((e as Error).message, { duration: 10000 }); } finally { setBusy(false); }
                }} className="h-12 flex-1 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
              </div>
            ) : <p className="text-xs text-muted-foreground">Needs the permission Edit update sheet to write it.</p>}
          </div>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
};

export default RunningUpdatePhone;
