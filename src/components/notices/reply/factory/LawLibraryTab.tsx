// Reply Factory → Law library (docs/GST_LAW_LIBRARY.md): the sections, rules,
// circulars, notifications, instructions and judgments a reply or an appeal may
// cite. The AI drafts cite only what is here (gst_law_lookup), and any other
// citation is flagged. Every seeded row starts unverified; a Firm Admin, a GST
// Manager or a holder of `sign_off_law_library` signs one off against its
// source. Staff who may edit notices add and edit rows; a change to what a
// signed-off row says takes its sign-off off. Filters live in the URL.
import React, { useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Download, ExternalLink, FileText, Loader2, Pencil, Plus, Search, Undo2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Note } from '@/components/gstr9/ui';
import { WS_BTN } from '@/components/workspace/theme';
import { FilterPill } from '@/components/notices/FilterPill';
import { EmptyBox, LoadError, ToneBadge } from '@/components/notices/autopilot/parts';
import { useAuth } from '@/contexts/AuthContext';
import { fmtDate, plural } from '@/lib/noticeFormat';
import { useIssueTypes } from '@/lib/replyFactory';
import {
  LAW_KINDS, LAW_STATUS, lawKindLabel, lawLibraryReportTable, matchesLawFilters, saveLawAuthority, signOffLawAuthority,
  useLawAuthorities, validateAuthority, type LawAuthority, type LawAuthorityInput, type LawFilters, type LawKind, type LawStatus,
} from '@/lib/lawLibrary';
import { renderReportToExcel } from '@/utils/allClientsReports';
import { renderReportToPdf } from '@/utils/closingBalanceReportsPdf';
import { cn } from '@/lib/utils';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { useSaveClash } from '@/lib/live/useSaveClash';

const day = (ts: string | null | undefined) => (ts ? fmtDate(new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) : '');

export const LawLibraryTab: React.FC = () => {
  const { user, canEditNoticeStatus, canSignOffLawLibrary, canExportData } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const q = useLawAuthorities();
  const issues = useIssueTypes();
  const [editing, setEditing] = useState<LawAuthority | 'new' | null>(null);
  const clash = useSaveClash();
  const [signing, setSigning] = useState<{ row: LawAuthority; withdraw: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = canEditNoticeStatus();
  const canSign = canSignOffLawLibrary();
  const actorName = user?.firstName ?? null;

  const f: LawFilters = {
    kind: sp.get('lkind') ?? 'all',
    issue: sp.get('lissue') ?? 'all',
    verified: sp.get('lver') ?? 'all',
    search: sp.get('q') ?? '',
  };
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    Object.entries(patch).forEach(([k, v]) => { if (!v || v === 'all') next.delete(k); else next.set(k, v); });
    setSp(next);
  };

  const issueTitle = useMemo(() => {
    const m = new Map((issues.data ?? []).map((t) => [t.code, t.title]));
    return (code: string) => m.get(code) ?? '';
  }, [issues.data]);
  const all = useMemo(() => q.data ?? [], [q.data]);
  const rows = useMemo(() => all.filter((r) => matchesLawFilters(r, f)), [all, f.kind, f.issue, f.verified, f.search]); // eslint-disable-line react-hooks/exhaustive-deps
  const issueCodes = useMemo(() => Array.from(new Set(all.flatMap((r) => r.issue_codes))).sort(), [all]);
  const verifiedCount = all.filter((r) => r.verified).length;
  const refresh = () => qc.invalidateQueries({ queryKey: ['law-library'] });

  const closeEdit = () => { setEditing(null); clash.clear(); };
  const save = async (row: LawAuthority | null, v: LawAuthorityInput, wasVerified: boolean) => {
    setBusy(true);
    clash.clear();
    try {
      const r = await saveLawAuthority(row, v, actorName);
      toast.success(row
        ? (wasVerified && r.unverified ? `Saved. "${v.citation}" is no longer signed off: it needs a sign-off again.` : `Saved: ${v.citation}.`)
        : `Added "${v.citation}". It is not verified until someone signs it off.`);
      closeEdit();
      refresh();
    } catch (e) {
      if (clash.caught(e)) return;
      toast.error(`Couldn't save: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const signOff = async (row: LawAuthority, note: string, withdraw: boolean) => {
    setBusy(true);
    try {
      await signOffLawAuthority(row.id, note, withdraw);
      toast.success(withdraw ? `Sign-off withdrawn: ${row.citation}.` : `Signed off: ${row.citation}.`);
      setSigning(null);
      refresh();
    } catch (e) {
      toast.error(`Couldn't ${withdraw ? 'withdraw the sign-off' : 'sign off'}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doExport = (kind: 'excel' | 'pdf') => {
    const t = lawLibraryReportTable(rows, f, issueTitle);
    const run = kind === 'excel' ? renderReportToExcel(t) : renderReportToPdf(t);
    void run.catch((e) => toast.error(`${kind === 'excel' ? 'Excel' : 'PDF'} not written: ${e instanceof Error ? e.message : String(e)}`));
  };

  const chips: { key: string; label: string; clear: Record<string, null> }[] = [];
  if (f.kind !== 'all') chips.push({ key: 'lkind', label: `Kind: ${lawKindLabel(f.kind)}`, clear: { lkind: null } });
  if (f.issue !== 'all') chips.push({ key: 'lissue', label: `Issue: ${f.issue}`, clear: { lissue: null } });
  if (f.verified !== 'all') chips.push({ key: 'lver', label: f.verified === 'yes' ? 'Signed off' : 'Not signed off', clear: { lver: null } });
  if (f.search.trim()) chips.push({ key: 'q', label: `Search: ${f.search}`, clear: { q: null } });

  return (
    <div className="space-y-2">
      <Note tone="warn">
        An authority is not verified until a Firm Admin, a GST Manager or someone holding the sign-off key checks it against its
        source and signs it off. The holdings are summaries in the firm's own words; only a quoted paragraph is the source's text.
        AI drafts cite only what this library holds, and any other citation in a draft is flagged for review.
      </Note>

      {q.data && (
        <p className="text-xs text-muted-foreground">
          {plural(all.length, 'authority', 'authorities')} · {verifiedCount} signed off · {all.length - verifiedCount} not yet verified
        </p>
      )}

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input defaultValue={f.search} key={f.search} placeholder="Citation, title, section or words" aria-label="Search the law library"
              onKeyDown={(e) => { if (e.key === 'Enter') set({ q: (e.target as HTMLInputElement).value.trim() || null }); }}
              onBlur={(e) => { if ((e.target.value.trim() || null) !== (sp.get('q') || null)) set({ q: e.target.value.trim() || null }); }}
              className="h-8 pl-7 text-xs" />
          </div>
          <FilterPill label="Kind" allLabel={`Every kind (${all.length})`} value={f.kind} onChange={(v) => set({ lkind: v })} options={[]}
            extraOptions={LAW_KINDS.map((k) => ({ value: k.key, label: `${k.plural} (${all.filter((r) => r.kind === k.key).length})` }))} />
          <FilterPill label="Issue" allLabel="Every issue" value={f.issue} onChange={(v) => set({ lissue: v })} options={[]}
            extraOptions={issueCodes.map((c) => ({ value: c, label: issueTitle(c) ? `${c}: ${issueTitle(c)}` : c }))} />
          <FilterPill label="Verified" allLabel="Verified or not" value={f.verified} onChange={(v) => set({ lver: v })} options={[]}
            extraOptions={[{ value: 'yes', label: `Signed off (${verifiedCount})` }, { value: 'no', label: `Not signed off (${all.length - verifiedCount})` }]} />
          <div className="ml-auto flex flex-wrap gap-1.5">
            {canExportData() && (
              <>
                <Button size="sm" variant="outline" className={WS_BTN} disabled={!rows.length} onClick={() => doExport('excel')}>
                  <Download className="h-3.5 w-3.5" aria-hidden /> Excel
                </Button>
                <Button size="sm" variant="outline" className={WS_BTN} disabled={!rows.length} onClick={() => doExport('pdf')}>
                  <FileText className="h-3.5 w-3.5" aria-hidden /> PDF
                </Button>
              </>
            )}
            {canEdit && (
              <Button size="sm" className={WS_BTN} onClick={() => setEditing('new')}>
                <Plus className="h-3.5 w-3.5" aria-hidden /> Add an authority
              </Button>
            )}
          </div>
        </div>
        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
            {chips.map((ch) => (
              <button key={ch.key} type="button" onClick={() => set(ch.clear)}
                className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {ch.label} <X className="h-3 w-3" aria-hidden /><span className="sr-only">(remove this filter)</span>
              </button>
            ))}
            <button type="button" className="text-[11px] text-muted-foreground underline underline-offset-2" onClick={() => set({ lkind: null, lissue: null, lver: null, q: null })}>
              Clear all
            </button>
          </div>
        )}
      </div>

      {q.isLoadingError ? <LoadError what="the law library" error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
        : rows.length === 0 ? <EmptyBox>{all.length ? 'No authority matches these filters.' : 'The library is empty.'}</EmptyBox>
        : (
          <>
            <h3 className="sr-only" aria-live="polite">{plural(rows.length, 'authority', 'authorities')}</h3>
            <ul className="space-y-2">
              {rows.map((r) => (
                <AuthorityCard key={r.id} r={r} canEdit={canEdit} canSign={canSign} busy={busy} issueTitle={issueTitle}
                  onEdit={() => setEditing(r)} onSign={(withdraw) => setSigning({ row: r, withdraw })} />
              ))}
            </ul>
          </>
        )}

      <AuthorityEditDialog row={editing} saving={busy} issueCodes={(issues.data ?? []).map((t) => t.code)}
        clash={clash} onSettled={setEditing} onClose={closeEdit} onSave={save} />
      <SignOffDialog target={signing} saving={busy} onClose={() => setSigning(null)} onConfirm={signOff} />
    </div>
  );
};

const AuthorityCard: React.FC<{
  r: LawAuthority; canEdit: boolean; canSign: boolean; busy: boolean; issueTitle: (c: string) => string;
  onEdit: () => void; onSign: (withdraw: boolean) => void;
}> = ({ r, canEdit, canSign, busy, issueTitle, onEdit, onSign }) => {
  const st = LAW_STATUS[r.status] ?? LAW_STATUS.in_force;
  const years = r.fy_from || r.fy_to ? `FY ${r.fy_from ?? 'start'} to ${r.fy_to ?? 'date'}` : null;
  return (
    <li className={cn('rounded-lg border bg-card p-3', r.status !== 'in_force' && 'bg-muted/40')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h4 className="text-sm font-semibold leading-snug">{r.citation}</h4>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
            <span>{lawKindLabel(r.kind)}</span>
            {r.date && <><span aria-hidden>·</span><span>{fmtDate(r.date)}</span></>}
            {r.court && <><span aria-hidden>·</span><span>{[r.court, r.bench].filter(Boolean).join(', ')}</span></>}
            {years && <><span aria-hidden>·</span><span>{years}</span></>}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {r.status !== 'in_force' && <ToneBadge tone={st.tone}>{st.label}</ToneBadge>}
          <ToneBadge tone={r.verified ? 'success' : 'warning'} className="whitespace-normal text-left">
            {r.verified ? `Signed off by ${r.verified_by_name ?? 'a partner'}${r.verified_at ? ` on ${day(r.verified_at)}` : ''}` : 'Not verified'}
          </ToneBadge>
        </div>
      </div>
      {r.title !== r.citation && <p className="mt-1 text-xs text-foreground/80">{r.title}</p>}
      <p className="mt-1.5 whitespace-pre-line break-words text-sm leading-relaxed">{r.holding}</p>
      {r.paragraph_text && (
        <blockquote className="mt-1.5 border-l-2 border-primary/30 pl-2 text-xs italic text-foreground/80">“{r.paragraph_text}”</blockquote>
      )}
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
        {r.sections.length > 0 && <span>Sections: {r.sections.join(', ')}</span>}
        {r.issue_codes.length > 0 && (
          <span>Issues: {r.issue_codes.map((c) => <abbr key={c} title={issueTitle(c) || undefined} className="mr-1 font-mono no-underline">{c}</abbr>)}</span>
        )}
      </div>
      {r.verify_note && !r.verified && <p className="mt-1 text-[11px] text-muted-foreground"><span className="font-medium text-foreground">To check: </span>{r.verify_note}</p>}
      {r.signoff_note && <p className="mt-1 text-[11px] text-muted-foreground"><span className="font-medium text-foreground">Sign-off note: </span>{r.signoff_note}</p>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
        {r.source_url
          ? <a href={r.source_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] font-medium text-primary underline underline-offset-2">
            Source <ExternalLink className="h-3 w-3" aria-hidden /><span className="sr-only"> for {r.citation} (opens in a new tab)</span></a>
          : <span className="text-[11px] text-muted-foreground">No source recorded: it cannot be signed off until one is.</span>}
        <div className="flex flex-wrap gap-1.5">
          {canEdit && (
            <Button size="sm" variant="outline" className={WS_BTN} disabled={busy} onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit<span className="sr-only"> {r.citation}</span>
            </Button>
          )}
          {canSign && (r.verified
            ? <Button size="sm" variant="outline" className={WS_BTN} disabled={busy} onClick={() => onSign(true)}>
              <Undo2 className="h-3.5 w-3.5" aria-hidden /> Withdraw sign-off<span className="sr-only"> of {r.citation}</span></Button>
            : <Button size="sm" className={WS_BTN} disabled={busy || !r.source_url} onClick={() => onSign(false)}>
              <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> Sign off<span className="sr-only"> {r.citation}</span></Button>)}
        </div>
      </div>
    </li>
  );
};

const SignOffDialog: React.FC<{
  target: { row: LawAuthority; withdraw: boolean } | null; saving: boolean;
  onClose: () => void; onConfirm: (row: LawAuthority, note: string, withdraw: boolean) => void;
}> = ({ target, saving, onClose, onConfirm }) => {
  const id = useId();
  const [note, setNote] = useState('');
  useEffect(() => { setNote(''); }, [target]);
  if (!target) return null;
  const { row, withdraw } = target;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{withdraw ? 'Withdraw the sign-off' : 'Sign off'}: {row.citation}</DialogTitle>
          <DialogDescription>
            {withdraw
              ? 'Drafts stop treating it as verified. Say why, for whoever checks it next.'
              : 'You confirm that you opened the source and that the citation, date, court, holding and any quoted paragraph match it. Your name and today\'s date are recorded.'}
          </DialogDescription>
        </DialogHeader>
        {!withdraw && row.verify_note && <Note tone="info" open>To check: {row.verify_note}</Note>}
        <div className="space-y-1">
          <Label htmlFor={`${id}-note`} className="text-xs">{withdraw ? 'Reason (required)' : 'Note (optional)'}</Label>
          <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} rows={3} className="text-sm" />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onConfirm(row, note, withdraw)} disabled={saving || (withdraw && !note.trim())}>
            {saving && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />}{withdraw ? 'Withdraw' : 'Sign off'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const EMPTY: LawAuthorityInput = {
  kind: 'judgment', citation: '', title: '', date: null, court: null, bench: null, holding: '', paragraph_text: null,
  source_url: null, issue_codes: [], sections: [], fy_from: null, fy_to: null, status: 'in_force', verify_note: null,
};
const splitList = (s: string) => s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);

const AuthorityEditDialog: React.FC<{
  row: LawAuthority | 'new' | null; saving: boolean; issueCodes: string[];
  /** Someone else saved the same authority meanwhile; `onSettled` takes theirs as what this form started from. */
  clash: ReturnType<typeof useSaveClash>; onSettled: (now: LawAuthority) => void;
  onClose: () => void; onSave: (row: LawAuthority | null, v: LawAuthorityInput, wasVerified: boolean) => void;
}> = ({ row, saving, issueCodes, clash, onSettled, onClose, onSave }) => {
  const id = useId();
  const [v, setV] = useState<LawAuthorityInput>(EMPTY);
  const [sections, setSections] = useState('');
  const [codes, setCodes] = useState('');
  useEffect(() => {
    if (!row) return;
    const base: LawAuthorityInput = row === 'new' ? EMPTY : {
      kind: row.kind, citation: row.citation, title: row.title, date: row.date, court: row.court, bench: row.bench,
      holding: row.holding, paragraph_text: row.paragraph_text, source_url: row.source_url, issue_codes: row.issue_codes,
      sections: row.sections, fy_from: row.fy_from, fy_to: row.fy_to, status: row.status, verify_note: row.verify_note,
    };
    setV(base);
    setSections(base.sections.join(', '));
    setCodes(base.issue_codes.join(', '));
  }, [row === 'new' ? 'new' : row?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!row) return null;
  const settle = (theirs: boolean) => {
    if (row === 'new') return;
    const now = clash.now as Partial<LawAuthority>;
    if (theirs) {
      setV((p) => ({ ...p, ...(now as Partial<LawAuthorityInput>) }));
      if (now.sections) setSections(now.sections.join(', '));
      if (now.issue_codes) setCodes(now.issue_codes.join(', '));
    }
    onSettled({ ...row, ...now });
    clash.clear();
  };
  const input: LawAuthorityInput = { ...v, sections: splitList(sections), issue_codes: splitList(codes).map((c) => c.toUpperCase()) };
  const unknownCodes = input.issue_codes.filter((c) => issueCodes.length && !issueCodes.includes(c));
  const problem = validateAuthority(input) ?? (unknownCodes.length ? `Unknown issue code: ${unknownCodes.join(', ')}.` : null);
  const wasVerified = row !== 'new' && row.verified;
  const field = (k: keyof LawAuthorityInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((p) => ({ ...p, [k]: e.target.value || null }));
  const text = (k: keyof LawAuthorityInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{row === 'new' ? 'Add an authority' : `Edit: ${row.citation}`}</DialogTitle>
          <DialogDescription>
            Write the holding in your own words. Put text in "Quoted paragraph" only when it is copied word for word from the source.
          </DialogDescription>
        </DialogHeader>
        {wasVerified && <Note tone="warn">This authority is signed off. Changing what it says takes the sign-off off until it is signed off again.</Note>}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">Kind</Label>
            <Select value={v.kind} onValueChange={(k) => setV((p) => ({ ...p, kind: k as LawKind }))}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{LAW_KINDS.map((k) => <SelectItem key={k.key} value={k.key}>{k.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Status</Label>
            <Select value={v.status} onValueChange={(s) => setV((p) => ({ ...p, status: s as LawStatus }))}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(LAW_STATUS).map(([k, d]) => <SelectItem key={k} value={k}>{d.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${id}-cit`} className="text-xs">Citation</Label>
            <Input id={`${id}-cit`} value={v.citation} onChange={text('citation')} className="h-8 text-sm" placeholder="Circular No. 183/15/2022-GST" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${id}-title`} className="text-xs">Title</Label>
            <Input id={`${id}-title`} value={v.title} onChange={text('title')} className="h-8 text-sm" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-date`} className="text-xs">Date</Label>
            <Input id={`${id}-date`} type="date" value={v.date ?? ''} onChange={field('date')} className="h-8 text-sm" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-src`} className="text-xs">Source (https address)</Label>
            <Input id={`${id}-src`} value={v.source_url ?? ''} onChange={field('source_url')} className="h-8 text-sm" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-court`} className="text-xs">Court or issuer{v.kind === 'judgment' ? ' (required)' : ''}</Label>
            <Input id={`${id}-court`} value={v.court ?? ''} onChange={field('court')} className="h-8 text-sm" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-bench`} className="text-xs">Bench</Label>
            <Input id={`${id}-bench`} value={v.bench ?? ''} onChange={field('bench')} className="h-8 text-sm" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${id}-hold`} className="text-xs">Holding (your own words)</Label>
            <Textarea id={`${id}-hold`} value={v.holding} onChange={text('holding')} rows={4} className="text-sm" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${id}-para`} className="text-xs">Quoted paragraph (word for word, optional)</Label>
            <Textarea id={`${id}-para`} value={v.paragraph_text ?? ''} onChange={field('paragraph_text')} rows={3} className="text-sm" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-sec`} className="text-xs">Sections (comma separated)</Label>
            <Input id={`${id}-sec`} value={sections} onChange={(e) => setSections(e.target.value)} className="h-8 text-sm" placeholder="16(2)(c), 16(4)" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-codes`} className="text-xs">Issue codes (comma separated)</Label>
            <Input id={`${id}-codes`} value={codes} onChange={(e) => setCodes(e.target.value)} className="h-8 text-sm" placeholder="ITC_NONFILER" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-fyf`} className="text-xs">First year it applies to</Label>
            <Input id={`${id}-fyf`} value={v.fy_from ?? ''} onChange={field('fy_from')} className="h-8 text-sm" placeholder="2017-18" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-fyt`} className="text-xs">Last year it applies to</Label>
            <Input id={`${id}-fyt`} value={v.fy_to ?? ''} onChange={field('fy_to')} className="h-8 text-sm" placeholder="blank = to date" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${id}-vn`} className="text-xs">What the verifier should check</Label>
            <Textarea id={`${id}-vn`} value={v.verify_note ?? ''} onChange={field('verify_note')} rows={2} className="text-sm" />
          </div>
        </div>
        {problem && <p className="text-xs text-destructive" role="alert">{problem}</p>}
        <ChangedElsewhere clash={clash.clash} what="This authority" onLatest={() => settle(true)} onKeep={() => settle(false)} />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button disabled={saving || !!problem || !!clash.clash} onClick={() => onSave(row === 'new' ? null : row, input, wasVerified)}>
            {saving && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default LawLibraryTab;
