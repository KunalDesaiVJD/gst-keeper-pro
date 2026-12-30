import React, { useMemo, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Loader2, Sparkles, Undo2 } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { InfoBanner, KpiStrip } from '@/components/page';
import { cn } from '@/lib/utils';
import { LEVEL_LABEL, type HelpLevel } from '@/lib/gstr9/help';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { useGoFigure } from '../figure/FigLink';
import { FixPreview, HelpRemark } from '../help/HelpBits';
import { useHelp, type HelpOpened } from '../help/HelpProvider';
import { fmtWhen, STEP_META } from '../overview/steps';
import { SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';

const LEVEL_TONE: Record<HelpLevel, 'destructive' | 'warning' | 'info'> = { open: 'destructive', wrong: 'warning', check: 'info' };

/** 14 Help (docs §58): everything that looks wrongly entered on any step, each with its correction. Suggestions only. */
const HelpStep: React.FC = () => {
  const { isStaff } = useWorkspace();
  const h = useHelp();
  const go = useGoFigure();
  const [level, setLevel] = useState<HelpLevel | null>(null);
  const [opened, setOpened] = useState<HelpOpened | null>(null);
  const [setting, setSetting] = useState<HelpItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const count = (l: HelpLevel) => h?.items.filter((i) => i.level === l).length ?? 0;
  const groups = useMemo(() => STEP_META.map((s) => ({ step: s, items: (h?.items ?? []).filter((i) => i.step === s.key && (!level || i.level === level)) })).filter((g) => g.items.length), [h?.items, level]);
  if (!isStaff || !h) return <InfoBanner>This step is for the firm&apos;s staff.</InfoBanner>;

  return (
    <div className="space-y-3">
      <KpiStrip activeKey={level} onSelect={(k) => setLevel(k === 'aside' ? null : (k as HelpLevel | null))} items={[
        { key: 'open', label: 'Open differences', value: count('open'), hint: 'The working still asks about these', tone: count('open') ? 'error' : 'ok' },
        { key: 'wrong', label: 'Wrong entries', value: count('wrong'), hint: 'These cannot be right as entered', tone: count('wrong') ? 'warn' : 'ok' },
        { key: 'check', label: 'Please check', value: count('check'), hint: 'Likely wrong; look at them once', tone: 'info' },
      ]} />

      <SectionCard
        title={<span className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary" aria-hidden />AI review of every step</span>}
        description="The list below is the app’s own and is always up to date. The AI looks only when you press the button, once for all steps, and its answer is kept for everyone."
        actions={(
          <Button size="sm" disabled={!h.ask} onClick={() => h.ask?.()}>
            {h.asking ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" />Checking…</> : h.saved ? 'Check again with AI' : 'Check with AI'}
          </Button>
        )}
      >
        <div role="status" className="text-sm">
          {h.asking ? 'The AI is reading all steps. This takes up to a minute; you can go on working.'
            : h.saved ? <>{h.saved.answer.summary}<span className="mt-1 block text-xs text-muted-foreground">Checked {fmtWhen(h.saved.at)}{h.saved.by ? ` by ${h.saved.by}` : ''}.{h.stale ? ' The working has changed since. What still applies is shown below.' : ''}</span></>
              : <span className="text-muted-foreground">Not checked with AI yet.</span>}
        </div>
        {h.error && <InfoBanner tone="warn">The AI could not review this working. {h.error}</InfoBanner>}
      </SectionCard>

      {h.done.length > 0 && (
        <SectionCard title="Corrected just now" description="Every change is in the revision history under your name.">
          <ul className="divide-y text-sm">
            {h.done.map((d) => {
              const can = h.undoable(d);
              return (
                <li key={d.id} className="flex items-center gap-3 py-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-success-strong" aria-hidden />
                  <span className="min-w-0 flex-1">{d.label}<span className="text-muted-foreground"> · {d.title}</span></span>
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!can} title={can ? undefined : 'This was changed again since'} onClick={() => h.undo(d)}><Undo2 className="mr-1 h-3.5 w-3.5" />Undo</Button>
                </li>
              );
            })}
          </ul>
        </SectionCard>
      )}

      {groups.length === 0 && (
        <InfoBanner tone={h.loading ? 'info' : 'ok'}>{h.loading ? 'Reading what was pulled from the portal…' : level ? `Nothing under “${LEVEL_LABEL[level]}”.` : 'The app’s checks find nothing wrongly entered.'}</InfoBanner>
      )}
      {groups.map(({ step, items }) => (
        <SectionCard key={step.key} title={`${step.n}. ${step.label}`} description={`${items.length} to look at`}>
          <ul className="divide-y">
            {items.map((i) => {
              const target = h.targetOf(i);
              return (
                <li key={i.id} className="grid gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,1fr)_minmax(200px,300px)]">
                  <div className="min-w-0 space-y-1 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={LEVEL_TONE[i.level]} className="h-5 px-1.5 text-[10px]">{LEVEL_LABEL[i.level]}</Badge>
                      {i.ai && <Badge variant="outline" className="h-5 px-1.5 text-[10px]">Seen by AI</Badge>}
                      <h3 className="font-semibold">{i.title}</h3>
                    </div>
                    <p>{i.what}</p>
                    {i.why && <p className="border-l-2 border-primary/50 pl-2 text-muted-foreground"><span className="font-medium text-foreground">AI:</span> {i.why}</p>}
                    {i.remark === 'person' && <p className="text-xs text-muted-foreground">A GSTR-9C remark is written by a person, on its own table.</p>}
                    <HelpRemark item={i} />
                  </div>
                  <div className="flex flex-wrap content-start items-start gap-2 lg:flex-col lg:items-stretch">
                    {i.fixes.map((f) => {
                      const no = h.refusal(f);
                      const picked = i.pick === f.id;
                      return (
                        <div key={f.id} className="space-y-0.5">
                          <Button size="sm" variant="outline" disabled={!!no} onClick={() => setOpened(h.openFix(i, f))}
                            className={cn('h-auto min-h-8 w-full whitespace-normal py-1.5 text-xs', picked && 'border-primary bg-primary/10 font-semibold')}>
                            {picked && <Sparkles className="mr-1 h-3.5 w-3.5 shrink-0" aria-hidden />}{f.label}
                          </Button>
                          {(no || picked) && <p className="text-[11px] text-muted-foreground">{no ?? 'Recommended by AI'}</p>}
                        </div>
                      );
                    })}
                    <Button size="sm" variant="ghost" className="h-auto min-h-8 justify-start whitespace-normal py-1.5 text-left text-xs text-primary" onClick={() => go(target)}>
                      <ArrowUpRight className="mr-1 h-3.5 w-3.5 shrink-0" />Open {target.label}
                    </Button>
                    {i.level !== 'open' && <Button size="sm" variant="ghost" className="h-8 justify-start text-xs text-muted-foreground" onClick={() => { setReason(''); setSetting(i); }}>Not a mistake</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </SectionCard>
      ))}

      {h.aside.length > 0 && (
        <SectionCard title="Marked not a mistake" description="Each comes back by itself when its figures change.">
          <ul className="divide-y text-sm">
            {h.aside.map(({ item, mark }) => (
              <li key={item.id} className="flex items-start gap-3 py-1.5">
                <span className="min-w-0 flex-1">{item.title}<span className="block text-xs text-muted-foreground">{mark.reason} · {mark.by ? `${mark.by}, ` : ''}{fmtWhen(mark.at)}</span></span>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void h.mark(item, null)}>Put back</Button>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      <Dialog open={!!opened} onOpenChange={(o) => { if (!o) setOpened(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader><DialogTitle>{opened?.fix.label}</DialogTitle><DialogDescription>{opened?.item.title}</DialogDescription></DialogHeader>
          {opened && <FixPreview opened={opened} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpened(null)}>Cancel</Button>
            <Button onClick={() => { if (opened) h.applyFix(opened); setOpened(null); }}>Make this change</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!setting} onOpenChange={(o) => { if (!o && !busy) setSetting(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Not a mistake?</DialogTitle><DialogDescription>{setting?.title}</DialogDescription></DialogHeader>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} autoFocus maxLength={500} aria-label="Why it is not a mistake" placeholder="Why it is not a mistake" />
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setSetting(null)}>Cancel</Button>
            <Button disabled={busy || reason.trim().length < 5} onClick={async () => { setBusy(true); const ok = await h.mark(setting!, reason.trim()); setBusy(false); if (ok) setSetting(null); }}>Set aside</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default HelpStep;
