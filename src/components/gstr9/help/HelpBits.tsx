import React, { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { HelpFix } from '@/lib/gstr9/help';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { GSTR9C_LINKED_REASONS } from '@/lib/gstr9/linkedReasons';
import { blanksWhy } from '@/lib/gstr9/remarkBlanks';
import { remarkStop } from '@/lib/gstr9/remarkRules';
import { InsteadCard, RemarkVerdictLine } from '../remarks/DifferencePanel';
import { RemarkGuideNote } from '../remarks/RemarkRules';
import { useWorkspace } from '../WorkspaceContext';
import { RemarkReplace } from '../reco/RemarkReplace';
import type { HelpOpened } from './HelpProvider';

/** What the correction does, before it is saved: old and new value, what it closes or opens, and the figures that move. */
export const FixPreview: React.FC<{ opened: HelpOpened; phone?: boolean }> = ({ opened: o, phone }) => {
  const { fix, preview: p } = o;
  const table = (rows: typeof fix.shows, label: string) => (
    <table aria-label={label} className={cn('w-full border-collapse', phone ? 'text-[13px]' : 'text-xs')}>
      <thead><tr className="text-left text-muted-foreground"><th scope="col" className="py-1 pr-2 font-medium">{label}</th><th scope="col" className="py-1 pr-2 text-right font-medium">Now</th><th scope="col" className="py-1 text-right font-medium">After</th></tr></thead>
      <tbody>{rows.map((r, i) => (
        <tr key={`${r.label}-${i}`} className="border-t align-top">
          <td className="py-1.5 pr-2">{r.label}</td><td className="py-1.5 pr-2 text-right tabular-nums text-muted-foreground">{r.from}</td><td className="py-1.5 text-right font-medium tabular-nums">{r.to}</td>
        </tr>
      ))}</tbody>
    </table>
  );
  const names = (l: string[]) => `${l.slice(0, 6).join('; ')}${l.length > 6 ? ` and ${l.length - 6} more` : ''}`;
  return (
    <div className={cn('space-y-3 text-foreground', phone ? 'text-[14px]' : 'text-sm')}>
      {table(fix.shows, 'What changes')}
      {p.figures.length > 0 && table(p.figures, 'Main figures that move with it')}
      {p.closes.length > 0 && <p><b>Settles:</b> {names(p.closes)}.</p>}
      {p.opens.length > 0 && <p role="alert" className="rounded-md bg-warning/20 px-2.5 py-2"><b>Opens a new difference:</b> {names(p.opens)}. Check before you make this change.</p>}
      {!p.closes.length && !p.opens.length && !p.figures.length && <p className="text-muted-foreground">No difference opens or closes, and no main figure moves.</p>}
      {fix.sure && <p className="text-muted-foreground">Make this change only if this is so: {fix.sure}</p>}
    </div>
  );
};

/** Old and new value in one line each, then what it settles. Shown under the button, so one press is an informed one. */
export const FixLine: React.FC<{ fix: HelpFix; phone?: boolean }> = ({ fix: f, phone }) => (
  <div className={cn('min-w-0 space-y-0.5 text-muted-foreground', phone ? 'text-[13px]' : 'text-xs')}>
    {f.shows.slice(0, 4).map((r, i) => (
      <p key={`${r.label}-${i}`} className="break-words">
        <span className="font-medium text-foreground">{r.label}:</span>{' '}
        {r.from !== 'none' && <span className="line-through decoration-muted-foreground/60">{r.from}</span>}{r.from !== 'none' && ' '}
        <span className="whitespace-pre-line text-foreground">{r.to}</span>
      </p>
    ))}
    {f.shows.length > 4 && <p>and {f.shows.length - 4} more</p>}
    {f.effect && <p className="text-success-strong">{f.effect}</p>}
    {f.sure && <p>Press it only if this is so: {f.sure}</p>}
  </div>
);

/** A person's own words, in place: the GSTR-9C remark (never worded by the app or the AI) or another remark for a GSTR-9 line. */
export const HelpRemark: React.FC<{ item: HelpItem; phone?: boolean }> = ({ item, phone }) => {
  const { workings: w, docs, justify, canEditReasons, financialYear } = useWorkspace();
  const d = item.lineKey ? w.diffs.find((x) => x.key === item.lineKey) : undefined;
  const link = d ? GSTR9C_LINKED_REASONS[d.key] : undefined;
  const saved = d?.justification?.text?.trim() || (link ? (docs.gstr9c[link.field] ?? '').trim() : '');
  const [text, setText] = useState(saved);
  const [was, setWas] = useState(saved);
  // Written elsewhere meanwhile: shown, unless something is typed here.
  if (saved !== was) { setWas(saved); if (text === was) setText(saved); }
  if (!d) return null;
  if (item.remark === 'reason') return <RemarkReplace phone={phone} verdict={{ remark: { id: d.key, label: item.title }, ready: '' } as never} />;
  if (item.remark !== 'person' || !canEditReasons) return null;
  const why = !text.trim() ? null : remarkStop(d.key, text, financialYear) ? 'This remark is not accepted on GSTR-9C.' : blanksWhy(text);
  const same = text.trim() === saved && !d.open;
  return (
    <div className="space-y-1.5">
      <Textarea value={text} rows={2} aria-label={`Your remark for ${item.title}`} placeholder="Write why, in your own words" onChange={(e) => setText(e.target.value)} className={phone ? 'text-[16px]' : 'text-sm'} />
      {text.trim() && <RemarkVerdictLine line={d} remark={text} saved={text.trim() === saved} onTakeOut={setText} phone={phone} />}
      <InsteadCard line={d} onUse={() => { justify(d.key, '', d.diff); toast.success('Taken out. The reason at the source serves here.'); }} phone={phone} />
      <RemarkGuideNote lineKey={d.key} phone={phone} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={!text.trim() || !!why || same} className={phone ? 'h-11 rounded-xl text-[15px]' : 'h-7 text-xs'}
          onClick={() => { justify(d.key, text.trim(), d.diff); toast.success(link ? `Saved on ${link.line} and Table ${link.table}.` : 'Saved.'); }}>Save remark</Button>
        <span className={cn('text-muted-foreground', phone ? 'text-[13px]' : 'text-[11px]')}>{why ?? (link ? `Saved once for ${link.line} and Table ${link.table}. A GSTR-9C remark is only ever your own words.` : 'A GSTR-9C remark is only ever your own words.')}</span>
      </div>
    </div>
  );
};

/** The corrections that can be made together: those the figures settle are ticked, the rest are ticked by the person who knows. */
export const CorrectAll: React.FC<{ rows: Array<{ item: HelpItem; fix: HelpFix; settled: boolean }>; ticked: Set<string>; onTick: (s: Set<string>) => void; phone?: boolean }> = ({ rows, ticked, onTick, phone }) => {
  const all = rows.every((r) => ticked.has(r.item.id));
  const set = (id: string, on: boolean) => { const s = new Set(ticked); if (on) s.add(id); else s.delete(id); onTick(s); };
  return (
    <div className="space-y-2">
      <label className={cn('flex items-center gap-2 font-medium', phone ? 'min-h-[44px] text-[15px]' : 'text-sm')}>
        <Checkbox checked={all} onCheckedChange={(v) => onTick(new Set(v ? rows.map((r) => r.item.id) : []))} />Tick all {rows.length}
      </label>
      <ul className="divide-y border-t">
        {rows.map(({ item, fix, settled }) => (
          <li key={item.id}>
            <label className="flex items-start gap-2 py-2">
              <Checkbox className="mt-0.5" checked={ticked.has(item.id)} onCheckedChange={(v) => set(item.id, !!v)} />
              <span className={cn('min-w-0 flex-1', phone ? 'text-[14px]' : 'text-sm')}>
                <span className="font-medium">{item.title}</span><span className="block">{fix.label}</span>
                <span className="block text-xs text-muted-foreground">{settled ? 'Settled by the figures.' : `Tick it only if this is so: ${fix.sure}`}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
};
