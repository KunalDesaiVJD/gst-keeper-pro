import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { BookOpen, CloudDownload, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Badge } from '@/components/gstr9/badge';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import {
  booksMonths, booksPoints, MATCH_TALLY_DUTY, monthWords, READ_TALLY_DUTY, STATUS_WORDS, type BooksEntry, type BooksLedger,
} from '@/lib/gstr9/books/books';
import { loadBooksEntries } from '@/lib/gstr9/books/booksStore';
import { companyNameFits, listTallyCompanies, matchCompany, readTally, unmatchCompany, type ReadProgress, type TallyCompany, type NameFit } from '@/lib/gstr9/books/tallyClient';
import { StepNotice } from '../notices/StepNotices';
import { Money, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { useBooks } from './useBooks';

const th = 'sticky top-0 z-10 border-b bg-card px-2 py-1.5 text-left text-xs font-semibold text-muted-foreground whitespace-nowrap';
const td = 'border-b px-2 py-1 align-top text-sm';
const num = 'text-right tabular-nums whitespace-nowrap';
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

/** Portal data › Books (Tally): read the client's books, see that they tie, open any ledger's entries (§82). */
export const BooksSection: React.FC = () => {
  const { client, financialYear } = useWorkspace();
  const { can } = useAuth();
  const confirm = useConfirm();
  const { state, ledgers, refetch } = useBooks();
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState<ReadProgress | null>(null);
  const [open, setOpen] = useState<BooksLedger | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const mayMatch = can(MATCH_TALLY_DUTY, client.id);
  const mayRead = can(READ_TALLY_DUTY, client.id);

  if (state.isLoading) return <p className="px-1 text-xs text-muted-foreground">Looking for books read from Tally…</p>;
  if (state.error) return <p role="alert" className="px-1 text-sm text-destructive">The books could not be loaded: {(state.error as Error).message}</p>;
  if (!state.data) return <p className="px-1 text-sm text-muted-foreground">Reading Tally is not switched on in this database yet.</p>;
  const { match, read, running } = state.data;
  const points = read ? booksPoints(read) : [];

  const start = async (fresh: boolean) => {
    const ac = new AbortController();
    stop.current = ac;
    setBusy({ text: 'Starting', months: running && !fresh ? running.monthsDone.length : 0 });
    try {
      const s = await readTally(client.id, financialYear, { fresh, signal: ac.signal, on: setBusy });
      if (s === 'complete') toast.success('Books read from Tally. The trial balance ties.');
      else toast.warning('Books read, but they do not tie. See what to put right.');
    } catch (e) { toast.error((e as Error).message, { duration: 12_000 }); } finally { stop.current = null; setBusy(null); void refetch(); }
  };
  const unmatch = async () => {
    if (!(await confirm({ title: `Take off the match with "${match?.companyName}"?`, description: 'Tally cannot be read for this client until a company is matched again. Books already read stay.', confirmText: 'Take off', destructive: true }))) return;
    try { await unmatchCompany(client.id); void refetch(); } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <div className="space-y-3">
      {points.map((p) => <StepNotice key={p.key} id={`books-${p.key}`} level={p.stop ? 'todo' : 'note'} short={p.short}>{p.text}</StepNotice>)}
      <SectionCard
        title="Books from Tally"
        description={match ? <>Matched with <b className="font-medium text-foreground">{match.companyName}</b> by {match.on === 'gstin' ? `GSTIN ${match.gstin}` : `${match.on === 'pan' ? 'PAN' : 'name'}${match.reason ? `: ${match.reason}` : ''}`}, {match.by ?? 'staff'}, {fmtWhen(match.at)}</> : 'Open this client’s company in Tally on this PC, then match it once.'}
        actions={busy ? (
          <Button size="sm" variant="outline" onClick={() => stop.current?.abort()}>Stop</Button>
        ) : (
          <>
            {match && mayMatch && <Button size="sm" variant="ghost" onClick={() => void unmatch()}>Take off match</Button>}
            {!match && mayMatch && <Button size="sm" onClick={() => setPick(true)}><Search className="mr-1.5 h-4 w-4" aria-hidden />Match Tally company</Button>}
            {match && mayRead && running && <Button size="sm" variant="outline" onClick={() => void start(true)}>Start afresh</Button>}
            {match && mayRead && (
              <Button size="sm" onClick={() => void start(false)}>
                <CloudDownload className="mr-1.5 h-4 w-4" aria-hidden />{running ? `Go on (${running.monthsDone.length} of 12 months in)` : read ? 'Read Tally again' : 'Read Tally'}
              </Button>
            )}
          </>
        )}
      >
        {busy && (
          <div className="space-y-1.5" role="status">
            <p className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{busy.text}. Keep this page and Tally open.</p>
            <Progress value={(busy.months / 12) * 100} className="h-1.5" aria-label={`${busy.months} of 12 months read`} />
          </div>
        )}
        {!busy && running?.note && <p className="text-sm text-muted-foreground">Last read stopped: {running.note}</p>}
        {!read ? (!busy && (
          <p className="text-sm text-muted-foreground">
            {!mayRead && !mayMatch ? 'You do not have the duty to read Tally.' : 'Ledgers, entries and narrations of the year are read, month by month. Nothing is written in Tally, and no figure of this working changes.'}
          </p>
        )) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <Badge variant={read.status === 'complete' ? 'success' : 'warning'}>{STATUS_WORDS[read.status]}</Badge>
            <span>{read.entries.toLocaleString('en-IN')} entries, {(read.checks.ledgers ?? 0).toLocaleString('en-IN')} ledgers</span>
            <span className="text-muted-foreground">Read by {read.by ?? 'staff'}, {fmtWhen(read.finishedAt ?? read.startedAt)}. Changes made in Tally later are not in it.</span>
          </div>
        )}
      </SectionCard>
      {read && <LedgerTable ledgers={ledgers.data} error={ledgers.error as Error | null} onOpen={setOpen} />}
      {pick && <MatchDialog gstin={client.gstin} clientId={client.id} onClose={() => setPick(false)} onDone={() => { setPick(false); void refetch(); }} />}
      {open && read && <EntriesDialog readId={read.id} ledger={open} fy={financialYear} trimmed={!!read.entriesDeletedAt} onClose={() => setOpen(null)} />}
    </div>
  );
};

const LedgerTable: React.FC<{ ledgers?: BooksLedger[]; error: Error | null; onOpen: (l: BooksLedger) => void }> = ({ ledgers, error, onOpen }) => {
  const [find, setFind] = useState('');
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const q = find.trim().toLowerCase();
    return (ledgers ?? [])
      .filter((l) => (all || l.opening || l.closing || sum(l.debits) || sum(l.credits)) && (!q || `${l.name} ${l.path.join(' ')}`.toLowerCase().includes(q)))
      .sort((a, b) => a.path.join('\u0001').localeCompare(b.path.join('\u0001')) || a.name.localeCompare(b.name));
  }, [ledgers, find, all]);
  if (error) return <p role="alert" className="text-sm text-destructive">The ledgers could not be loaded: {error.message}</p>;
  if (!ledgers) return <p className="text-xs text-muted-foreground">Loading the ledgers…</p>;
  const shown = rows.slice(0, 500);
  return (
    <SectionCard title="Trial balance" description="Debit plus, credit minus. Open a ledger to see its entries and narrations."
      actions={<>
        <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={all} onCheckedChange={(v) => setAll(v === true)} />Ledgers with nil too</label>
        <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a ledger or group" aria-label="Find a ledger or group" className="h-8 w-56" />
      </>}>
      <div className="max-h-[60vh] overflow-auto rounded-md border">
        <table className="w-full border-separate border-spacing-0">
          <thead><tr><th className={th}>Ledger</th><th className={th}>Group</th>{['Opening', 'Debit', 'Credit', 'Closing', 'Not tied'].map((h) => <th key={h} className={cn(th, 'text-right')}>{h}</th>)}</tr></thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.name} className={cn(Math.abs(l.diff) > 0.05 && 'bg-warning/10')}>
                <td className={td}><button type="button" className="text-left font-medium text-primary hover:underline" onClick={() => onOpen(l)}>{l.name}</button></td>
                <td className={cn(td, 'text-muted-foreground')}>{l.path.join(' › ')}</td>
                <td className={cn(td, num)}><Money value={l.opening} /></td>
                <td className={cn(td, num)}><Money value={sum(l.debits)} /></td>
                <td className={cn(td, num)}><Money value={sum(l.credits)} /></td>
                <td className={cn(td, num)}><Money value={l.closing} /></td>
                <td className={cn(td, num)}>{Math.abs(l.diff) > 0.05 ? <Money value={l.diff} /> : ''}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className={cn(td, 'text-muted-foreground')}>No ledger matches.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">{rows.length > shown.length ? `First ${shown.length} of ${rows.length.toLocaleString('en-IN')} ledgers. Type a name to find the rest.` : `${rows.length.toLocaleString('en-IN')} ledgers`}</p>
    </SectionCard>
  );
};

export const EntriesDialog: React.FC<{ readId: string; ledger: BooksLedger; fy: string; trimmed?: boolean; onClose: () => void }> = ({ readId, ledger, fy, trimmed, onClose }) => {
  const months = booksMonths(fy);
  const moved = (i: number) => !!(ledger.debits[i] || ledger.credits[i]);
  const [at, setAt] = useState(() => Math.max(0, months.findIndex((_, i) => moved(i))));
  const [got, setGot] = useState<{ at: number; rows?: BooksEntry[]; error?: string } | null>(null);
  useEffect(() => {
    let on = true;
    setGot({ at });
    if (ledger.debits[at] || ledger.credits[at]) loadBooksEntries(readId, ledger.name, months[at]).then((rows) => { if (on) setGot({ at, rows }); }, (e: Error) => { if (on) setGot({ at, error: e.message }); });
    else setGot({ at, rows: [] });
    return () => { on = false; };
  }, [at, readId, ledger]); // eslint-disable-line react-hooks/exhaustive-deps -- months follow fy, fixed while open
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>{ledger.name}</DialogTitle>
          <DialogDescription>{ledger.path.join(' › ')}{ledger.gstin ? ` · ${ledger.gstin}` : ''}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Month">
          {months.map((m, i) => (
            <button key={m} type="button" onClick={() => setAt(i)} aria-pressed={i === at} disabled={!moved(i)}
              className={cn('rounded-md border px-2 py-1 text-xs tabular-nums disabled:opacity-40', i === at && 'border-primary bg-primary text-primary-foreground')}>{monthWords(m)}</button>
          ))}
        </div>
        <div className="max-h-[55vh] overflow-auto rounded-md border">
          <table className="w-full border-separate border-spacing-0">
            <thead><tr>{['Date', 'Entry', 'Party and narration', 'Other ledgers'].map((h) => <th key={h} className={th}>{h}</th>)}<th className={cn(th, 'text-right')}>Amount</th></tr></thead>
            <tbody>
              {got?.rows?.map((v) => (
                <tr key={v.g}>
                  <td className={cn(td, 'whitespace-nowrap tabular-nums')}>{v.d.split('-').reverse().join('-')}</td>
                  <td className={td}>{v.t}<span className="block text-xs text-muted-foreground">{v.n}</span></td>
                  <td className={td}>{v.p}{v.x && <span className="block max-w-md whitespace-pre-wrap text-xs text-muted-foreground">{v.x}</span>}</td>
                  <td className={cn(td, 'text-xs text-muted-foreground')}>{v.e.filter(([l]) => l !== ledger.name).slice(0, 6).map(([l]) => l).join(', ')}</td>
                  <td className={cn(td, num)}><Money value={Number(v.a)} /></td>
                </tr>
              ))}
              {got?.rows && !got.rows.length && <tr><td colSpan={5} className={cn(td, 'text-muted-foreground')}>{trimmed ? 'Deleted 90 days after filing. Only entries behind a figure of the working are kept.' : `No entries of this GSTIN in ${monthWords(months[at])}.`}</td></tr>}
              {got && !got.rows && <tr><td colSpan={5} className={cn(td, got.error ? 'text-destructive' : 'text-muted-foreground')}>{got.error ? `The entries could not be loaded: ${got.error}` : 'Loading…'}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="text-right text-sm">{monthWords(months[at])}: debit <b><Money value={ledger.debits[at] ?? 0} /></b>, credit <b><Money value={ledger.credits[at] ?? 0} /></b></p>
      </DialogContent>
    </Dialog>
  );
};

const MatchDialog: React.FC<{ clientId: string; gstin: string; onClose: () => void; onDone: () => void }> = ({ clientId, gstin, onClose, onDone }) => {
  const [list, setList] = useState<(TallyCompany & { nameFit: NameFit })[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  // A GSTIN or PAN of someone else is never this client; with neither in Tally, the name decides.
  const fit = (c: TallyCompany): 'gstin' | 'pan' | 'name' | null =>
    (c.gstins.length ? (c.gstins.includes(gstin) ? 'gstin' : null) : c.pan ? (c.pan === gstin.slice(2, 12) ? 'pan' : null) : 'name');
  const look = () => {
    setList(null); setError(null);
    listTallyCompanies()
      .then(async (l) => { const fits = l.length ? await companyNameFits(clientId, l.map((c) => c.name)) : {}; return l.map((c) => ({ ...c, nameFit: fits[c.name] ?? 'other' })); })
      .then((l) => {
        setList(l);
        const named = l.filter((c) => fit(c) && c.nameFit === 'same');
        setSel((l.find((c) => c.gstins.includes(gstin)) ?? (named.length === 1 ? named[0] : undefined))?.guid ?? null);
      })
      .catch((e: Error) => setError(e.message));
  };
  useEffect(look, []); // eslint-disable-line react-hooks/exhaustive-deps -- asked once; "Look again" asks anew
  const c = list?.find((x) => x.guid === sel);
  const how = c ? fit(c) : null;
  const asks = !!c && (how === 'pan' || how === 'name') && c.nameFit !== 'same';
  const save = async () => {
    if (!c) return;
    setSaving(true);
    try { await matchCompany(clientId, c, asks ? reason.trim() : ''); toast.success(`Matched with ${c.name}`); onDone(); } catch (e) { toast.error((e as Error).message); setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Match the Tally company</DialogTitle>
          <DialogDescription>Companies open in Tally on this PC. This client is <span className="font-mono">{gstin}</span>. Where Tally holds no GSTIN, the company name decides.</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!list && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Asking Tally…</p>}
        {list && !list.length && <p className="text-sm">No company is open in Tally. Open this client’s company, then look again.</p>}
        <div className="space-y-1.5">
          {list?.map((x) => {
            const f = fit(x);
            return (
              <label key={x.guid} className={cn('flex gap-2.5 rounded-lg border px-3 py-2 text-sm', f ? 'cursor-pointer' : 'opacity-60', sel === x.guid && 'border-primary bg-primary/5')}>
                <input type="radio" name="tally-company" className="mt-1" disabled={!f} checked={sel === x.guid} onChange={() => setSel(x.guid)} />
                <span><b className="font-medium">{x.name}</b>
                  <span className="block text-xs text-muted-foreground">
                    {x.gstins.length ? x.gstins.join(', ') : x.pan ? `No GSTIN in Tally; PAN ${x.pan}` : 'No GSTIN or PAN in Tally'}
                    {!f ? (x.gstins.length ? ' · another GSTIN' : ' · another PAN') : f === 'gstin' ? '' : x.nameFit === 'same' ? ' · same name as this client' : x.nameFit === 'shared' ? ' · another client has this name too' : ' · a different name'}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        {asks && (
          <label className="space-y-1 text-sm"><span>{c!.nameFit === 'shared' ? 'Another client has the same name.' : 'The name in Tally is different.'} How do you know this company is this client’s?</span>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} /></label>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={look} disabled={!list && !error}>Look again</Button>
          <Button onClick={() => void save()} disabled={!how || saving || (asks && reason.trim().length < 10)}><BookOpen className="mr-1.5 h-4 w-4" aria-hidden />Match this company</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
