import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Badge } from '@/components/gstr9/badge';
import { cn } from '@/lib/utils';
import { docHref } from '@/lib/docLinks';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import { PAPER_STATUS_TONE, PAPER_STATUS_WORDS, PAPER_TYPES, paperCaution, paperGaps, papersLine, type Paper, type PaperPart, type PaperType } from '@/lib/gstr9/papers/papers';
import { loadPaperParts, paperUrl, removePaper, setPaperType } from '@/lib/gstr9/papers/papersStore';
import { SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { usePapers } from './usePapers';

const th = 'sticky top-0 z-10 border-b bg-card px-2 py-1.5 text-left text-xs font-semibold text-muted-foreground whitespace-nowrap';
const td = 'border-b px-2 py-1.5 align-top text-sm';

/** Portal data › Papers: the client's supporting files, what each is, and what was and was not read of it (§83). */
export const PapersSection: React.FC = () => {
  const { client } = useWorkspace();
  const confirm = useConfirm();
  const { papers, refetch, add, busy, problems } = usePapers();
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState<Paper | null>(null);
  const pick = useRef<HTMLInputElement>(null);

  if (papers.isLoading) return <p className="px-1 text-xs text-muted-foreground">Loading the papers…</p>;
  if (papers.error) return <p role="alert" className="px-1 text-sm text-destructive">The papers could not be loaded: {(papers.error as Error).message}</p>;
  if (!papers.data) return <p className="px-1 text-sm text-muted-foreground">Supporting papers are not switched on in this database yet.</p>;
  const list = papers.data;
  const run = async (f: () => Promise<void>) => { try { await f(); } catch (e) { toast.error((e as Error).message); } void refetch(); };
  const remove = async (p: Paper) => {
    if (await confirm({ title: `Remove "${p.name}"?`, description: 'It leaves this list. The file and your name stay on record.', confirmText: 'Remove', destructive: true })) void run(() => removePaper(p.id));
  };

  return (
    <div className="space-y-3">
      <SectionCard title="Supporting papers" description={list.length ? `${list.length} paper${list.length === 1 ? '' : 's'}: ${papersLine(list)}` : 'Trial balance, audit report, registers, challans, agreements: any file of this client for this year.'}
        actions={<Button size="sm" onClick={() => pick.current?.click()} disabled={!!busy}><Upload className="mr-1.5 h-4 w-4" aria-hidden />Add papers</Button>}>
        <input ref={pick} type="file" multiple className="hidden" aria-label="Add papers" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void add(f); }} />
        <div
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void add([...e.dataTransfer.files]); }}
          className={cn('rounded-lg border border-dashed px-4 py-4 text-center text-sm text-muted-foreground', over && 'border-primary bg-primary/5')}>
          {busy ? <span role="status" className="inline-flex items-center gap-2 text-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{busy}. Keep this page open.</span>
            : 'Drop files here. Excel, CSV, Tally exports, portal JSON, ZIP, PDF and Word are read; photos and scans are kept for a person to read. Up to 50 MB a file.'}
        </div>
        {!!problems.length && (
          <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
            <p className="font-medium">Not added:</p>
            <ul className="list-disc pl-5">{problems.map((p, i) => <li key={i}>{p.name}: {p.why}</li>)}</ul>
          </div>
        )}
        {!!list.length && (
          <div className="max-h-[60vh] overflow-auto rounded-md border">
            <table className="w-full border-separate border-spacing-0">
              <thead><tr>{['Paper', 'What it is', 'Reading', 'Not read, and why', 'Added', ''].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {list.map((p) => {
                  const caution = paperCaution(p, client.gstin);
                  return (
                    <tr key={p.id}>
                      <td className={td}>
                        <a href={docHref(paperUrl(p.path))} target="_blank" rel="noreferrer" className="break-all font-medium text-primary hover:underline">{p.name}</a>
                        {p.fromZip && <span className="block text-xs text-muted-foreground">from {p.fromZip}</span>}
                        {caution && <span className="block text-xs font-medium text-destructive">{caution}</span>}
                      </td>
                      <td className={td}>
                        <Select value={p.type ?? ''} onValueChange={(v) => void run(() => setPaperType(p.id, v as PaperType))}>
                          <SelectTrigger className={cn('h-8 w-52', !p.type && 'border-warning')} aria-label={`What ${p.name} is`}><SelectValue placeholder="Say what this is" /></SelectTrigger>
                          <SelectContent>{Object.entries(PAPER_TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                        </Select>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <Badge variant={PAPER_STATUS_TONE[p.status]}>{PAPER_STATUS_WORDS[p.status]}</Badge>
                        {!!p.parts && <button type="button" className="mt-1 block text-xs text-primary hover:underline" onClick={() => setOpen(p)}>See what was read</button>}
                      </td>
                      <td className={cn(td, 'max-w-sm text-xs text-muted-foreground')}>{paperGaps(p)}</td>
                      <td className={cn(td, 'whitespace-nowrap text-xs text-muted-foreground')}>{p.by ?? 'Staff'}<span className="block">{fmtWhen(p.at)}</span></td>
                      <td className={cn(td, 'text-right')}><Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${p.name}`} onClick={() => void remove(p)}><Trash2 className="h-4 w-4" aria-hidden /></Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
      {open && <ReadDialog paper={open} onClose={() => setOpen(null)} />}
    </div>
  );
};

const ReadDialog: React.FC<{ paper: Paper; onClose: () => void }> = ({ paper, onClose }) => {
  const [parts, setParts] = useState<PaperPart[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => { let on = true; loadPaperParts(paper.id).then((p) => { if (on) setParts(p); }, (e: Error) => { if (on) setError(e.message); }); return () => { on = false; }; }, [paper.id]);
  const p = parts?.[at];
  const cols = Math.max(1, ...(p?.rows ?? []).slice(0, 300).map((r) => r.length));
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle className="break-all pr-6">{paper.name}</DialogTitle>
          <DialogDescription>{paperGaps(paper) || 'Read whole.'}</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">What was read could not be loaded: {error}</p> : !parts ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <>
            {parts.length > 1 && (
              <Select value={String(at)} onValueChange={(v) => setAt(Number(v))}>
                <SelectTrigger className="h-8 w-72" aria-label="Sheet or page"><SelectValue /></SelectTrigger>
                <SelectContent>{parts.map((x, i) => <SelectItem key={i} value={String(i)}>{x.title}</SelectItem>)}</SelectContent>
              </Select>
            )}
            <div className="max-h-[60vh] overflow-auto rounded-md border">
              {p?.rows ? (
                <table className="w-full border-separate border-spacing-0"><tbody>
                  {p.rows.slice(0, 300).map((r, i) => <tr key={i}>{Array.from({ length: cols }, (_, c) => <td key={c} className={cn('border-b px-2 py-1 text-xs', typeof r[c] === 'number' && 'whitespace-nowrap text-right tabular-nums')}>{typeof r[c] === 'number' ? (r[c] as number).toLocaleString('en-IN', { maximumFractionDigits: 4 }) : r[c]}</td>)}</tr>)}
                </tbody></table>
              ) : <pre className="whitespace-pre-wrap p-3 text-xs">{p?.text}</pre>}
            </div>
            {(p?.rows?.length ?? 0) > 300 && <p className="text-xs text-muted-foreground">First 300 of {p!.rows!.length.toLocaleString('en-IN')} rows shown. All were read.</p>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
