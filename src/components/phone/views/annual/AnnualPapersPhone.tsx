// Annual return › Portal data on the phone: the client's supporting papers (docs/GSTR9_9C_WORKINGS.md §83), to add
// (a photo too), say what each is, and see what was not read.
import React, { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Camera, Loader2 } from 'lucide-react';
import { KeyValueCard, ListGroup, ListRow } from '@/components/phone';
import { Button } from '@/components/ui/button';
import { usePapers } from '@/components/gstr9/papers/usePapers';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import { docHref } from '@/lib/docLinks';
import { PAPER_STATUS_WORDS, PAPER_TYPES, paperCaution, paperGaps, papersLine, type PaperType } from '@/lib/gstr9/papers/papers';
import { paperUrl, removePaper, setPaperType } from '@/lib/gstr9/papers/papersStore';
import { dayText, PhoneSheet, ToneBadge } from '../phase4Ui';

export const AnnualPapersPhone: React.FC = () => {
  const { client } = useWorkspace();
  const { papers, refetch, add, busy, problems } = usePapers();
  const [openId, setOpenId] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const list = papers.data;
  if (!list) return papers.error ? <p role="alert" className="px-1 text-sm text-destructive">The papers could not be loaded.</p> : null;
  const open = list.find((p) => p.id === openId);
  const caution = open ? paperCaution(open, client.gstin) : null;
  const run = async (f: () => Promise<void>) => { try { await f(); } catch (e) { toast.error((e as Error).message); } void refetch(); };
  const close = () => { setOpenId(null); setSure(false); };
  return (
    <>
      <input ref={pick} type="file" multiple className="hidden" aria-label="Add papers" onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void add(f); }} />
      <ListGroup label={list.length ? `Supporting papers · ${papersLine(list)}` : 'Supporting papers'}>
        {list.map((p) => (
          <ListRow key={p.id} title={p.name} sub={p.type ? PAPER_TYPES[p.type] ?? 'Something else' : 'Say what this is'} onClick={() => setOpenId(p.id)}
            trailing={<ToneBadge tone={p.status === 'read' ? 'ok' : p.status === 'part' ? 'warn' : 'bad'}>{PAPER_STATUS_WORDS[p.status]}</ToneBadge>} />
        ))}
        {!list.length ? <ListRow title="No papers yet" sub="Trial balance, challans, agreements: a file or a photo" /> : null}
      </ListGroup>
      <Button variant="outline" className="h-12 rounded-xl" disabled={!!busy} onClick={() => pick.current?.click()}>
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <Camera className="mr-2 h-4 w-4" aria-hidden />}<span className="truncate">{busy ?? 'Add papers or a photo'}</span>
      </Button>
      {problems.map((p, i) => <div key={i} role="alert" className="rounded-xl bg-destructive/10 px-3.5 py-3 text-[13px]"><b>{p.name} was not added.</b> {p.why}</div>)}
      <PhoneSheet open={!!open} onOpenChange={(o) => { if (!o) close(); }} title={open?.name ?? ''} description={open ? `${open.by ?? 'Staff'}, ${dayText(open.at)}` : undefined}>
        {open ? (
          <div className="flex flex-col gap-3">
            {caution ? <div role="alert" className="rounded-xl bg-destructive/10 px-3.5 py-3 text-[13px]">{caution}</div> : null}
            <KeyValueCard rows={[{ label: 'Reading', value: PAPER_STATUS_WORDS[open.status] }, ...(paperGaps(open) ? [{ label: 'Not read', value: paperGaps(open) }] : [])]} />
            <label className="flex flex-col gap-1 text-[13px]">What it is
              <select value={open.type ?? ''} onChange={(e) => void run(() => setPaperType(open.id, e.target.value as PaperType))} className="h-12 rounded-xl border border-input bg-card px-3 text-base">
                {!open.type ? <option value="" disabled>Say what this is</option> : null}
                {Object.entries(PAPER_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <Button asChild className="h-12 rounded-xl"><a href={docHref(paperUrl(open.path))} target="_blank" rel="noreferrer">Open the file</a></Button>
            <Button variant="outline" className="h-12 rounded-xl text-destructive" onClick={() => { if (!sure) { setSure(true); return; } const id = open.id; close(); void run(() => removePaper(id)); }}>{sure ? 'Tap again to remove it' : 'Remove from the papers'}</Button>
          </div>
        ) : null}
      </PhoneSheet>
    </>
  );
};
