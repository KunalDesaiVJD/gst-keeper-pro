import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, CheckCircle2, Loader2, Sparkles, Undo2, Wand2 } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { InfoBanner, KpiStrip } from '@/components/page';
import { cn } from '@/lib/utils';
import { LEVEL_LABEL, type HelpFix, type HelpLevel } from '@/lib/gstr9/help';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { useGoFigure } from '../figure/FigLink';
import { CorrectAll, FixLine, FixPreview, HelpRemark } from '../help/HelpBits';
import { HelpGet } from '../help/HelpGet';
import { useHelp, type HelpOpened } from '../help/HelpProvider';
import { fmtWhen, STEP_META } from '../overview/steps';
import { SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';

const LEVEL_TONE: Record<HelpLevel, 'destructive' | 'warning' | 'info'> = { open: 'destructive', wrong: 'warning', check: 'info' };

/** The recommended correction with what it changes, then the other answers that would also stand. */
const Corrections: React.FC<{ item: HelpItem; onAsk: (o: HelpOpened) => void }> = ({ item, onAsk }) => {
  const h = useHelp()!;
  const first = h.best(item);
  if (!first) return null;
  const others = item.fixes.filter((f) => f !== first);
  const press = (f: HelpFix) => { const o = h.oneClick(item, f); if (o) onAsk(o); };
  const one = (f: HelpFix, main: boolean) => {
    const no = h.refusal(f);
    return (
      <div key={f.id} className="flex flex-col items-start gap-1.5">
        <Button size="sm" variant={main ? 'default' : 'outline'} disabled={!!no || h.busy} onClick={() => press(f)} className="h-auto min-h-7 whitespace-normal py-1 text-left text-xs">
          {main && <Sparkles className="mr-1 h-3.5 w-3.5 shrink-0" aria-hidden />}{f.label}
        </Button>
        {no && <p className="text-[11px] text-muted-foreground">{no}</p>}
        <FixLine fix={f} />
      </div>
    );
  };
  return (
    <div className="space-y-2">
      <p className="text-[11px] font-medium text-muted-foreground">{item.pick === first.id ? 'Recommended by AI' : 'Recommended'}</p>
      {one(first, true)}
      {others.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-primary">{others.length === 1 ? 'Another answer' : `${others.length} other answers`}</summary>
          <div className="mt-2 space-y-3 border-l pl-3">{others.map((f) => one(f, false))}</div>
        </details>
      )}
    </div>
  );
};

/** 14 Help (docs §58, §59): everything that looks wrongly entered on any step. One press makes the whole correction. */
const HelpStep: React.FC = () => {
  const { isStaff } = useWorkspace();
  const h = useHelp();
  const go = useGoFigure();
  const [level, setLevel] = useState<HelpLevel | null>(null);
  const [opened, setOpened] = useState<HelpOpened | null>(null);
  const [setting, setSetting] = useState<HelpItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [together, setTogether] = useState<Set<string> | null>(null);
  const watch = h?.watch;
  useEffect(() => watch?.(), [watch]);
  const rows = useMemo(() => (h?.items ?? []).flatMap((item) => {
    const fix = h!.best(item);
    return fix && !fix.setOff && !h!.refusal(fix) ? [{ item, fix, settled: h!.settled(item) }] : [];
  }), [h]);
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
        description="The AI chooses the correction and writes the remark for each item below, and looks for what the app’s checks do not see. It runs only when you press the button, and its answer is kept for everyone."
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

      {rows.length > 1 && (
        <SectionCard title={`${rows.length} of ${h.items.length} can be corrected here in one go`}
          actions={<Button size="sm" onClick={() => setTogether(new Set(rows.filter((r) => r.settled).map((r) => r.item.id)))}><Wand2 className="mr-1.5 h-4 w-4" />Correct together</Button>}>
          <p className="text-sm text-muted-foreground">See them all in one list, choose, and correct them together. One Undo takes them all back.</p>
        </SectionCard>
      )}

      {h.done.length > 0 && (
        <SectionCard title="Corrected just now" description="Every change is in the revision history under your name.">
          <ul className="divide-y text-sm">
            {h.done.map((d) => {
              const can = h.undoable(d);
              return (
                <li key={d.id} className="flex items-center gap-3 py-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-success-strong" aria-hidden />
                  <span className="min-w-0 flex-1">{d.label}<span className="text-muted-foreground"> · {d.title}</span>{d.effect && <span className="block text-xs text-muted-foreground">{d.effect}</span>}</span>
                  <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!can || h.busy} title={can ? undefined : 'This was changed again since'} onClick={() => h.undo(d)}><Undo2 className="mr-1 h-3.5 w-3.5" />Undo</Button>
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
                <li key={i.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 space-y-1 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={LEVEL_TONE[i.level]} className="h-5 px-1.5 text-[10px]">{LEVEL_LABEL[i.level]}</Badge>
                      {i.ai && <Badge variant="outline" className="h-5 px-1.5 text-[10px]">Seen by AI</Badge>}
                      <h3 className="font-semibold">{i.title}</h3>
                    </div>
                    <p>{i.what}</p>
                    {i.why && <p className="border-l-2 border-primary/50 pl-2 text-muted-foreground"><span className="font-medium text-foreground">AI:</span> {i.why}</p>}
                  </div>
                  <Corrections item={i} onAsk={setOpened} />
                  <HelpRemark item={i} />
                  <div className="flex flex-wrap items-center gap-2">
                    <HelpGet item={i} />
                    <Button size="sm" variant="ghost" className="h-auto min-h-7 whitespace-normal px-2 py-1 text-left text-xs text-primary" onClick={() => go(target)}>
                      <ArrowUpRight className="mr-1 h-3.5 w-3.5 shrink-0" />Open {target.label}
                    </Button>
                    {i.level !== 'open' && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => { setReason(''); setSetting(i); }}>Not a mistake</Button>}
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
      <Dialog open={!!together} onOpenChange={(o) => { if (!o) setTogether(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>Correct together</DialogTitle><DialogDescription>Those the figures settle are ticked. Tick the others only where you know the answer.</DialogDescription></DialogHeader>
          {together && <CorrectAll rows={rows} ticked={together} onTick={setTogether} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTogether(null)}>Cancel</Button>
            <Button disabled={!together?.size} onClick={() => { h.applyAll(rows.filter((r) => together!.has(r.item.id)).map((r) => ({ id: r.item.id, fix: r.fix.id }))); setTogether(null); }}>Correct {together?.size ?? 0}</Button>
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
