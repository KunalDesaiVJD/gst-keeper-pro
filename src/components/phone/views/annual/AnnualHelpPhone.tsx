// 14 Help on the phone (docs/GSTR9_9C_WORKINGS.md §58, §59): the same list, corrections, undo and marks as the desktop step.
// Nothing here pulls from or pushes to the portal; the bulk grids a finding names are opened on the desktop.
import React, { useEffect, useMemo, useState } from 'react';
import { ListGroup, ListRow, PhonePage, SkeletonList } from '@/components/phone';
import { CorrectAll, FixLine, FixPreview, HelpRemark } from '@/components/gstr9/help/HelpBits';
import { useHelp, type HelpOpened } from '@/components/gstr9/help/HelpProvider';
import { fmtWhen, STEP_META, stepMeta } from '@/components/gstr9/overview/steps';
import { LEVEL_LABEL, type HelpLevel } from '@/lib/gstr9/help';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { NoteField, PhoneSheet, SheetButtons, ToneBadge, type Tone } from '../phase4Ui';

const TONE: Record<HelpLevel, Tone> = { open: 'bad', wrong: 'warn', check: 'info' };
const BTN = 'min-h-[48px] w-full rounded-xl border border-border bg-card px-3 py-2 text-[15px] font-medium disabled:opacity-50';

export const AnnualHelpPhone: React.FC = () => {
  const h = useHelp();
  const [id, setId] = useState<string | null>(null);
  const [opened, setOpened] = useState<HelpOpened | null>(null);
  const [setting, setSetting] = useState<HelpItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [together, setTogether] = useState<Set<string> | null>(null);
  const watch = h?.watch;
  useEffect(() => watch?.(), [watch]);
  const rows = useMemo(() => (h?.items ?? []).flatMap((i) => {
    const fix = h!.best(i);
    return fix && !fix.setOff && !h!.refusal(fix) ? [{ item: i, fix, settled: h!.settled(i) }] : [];
  }), [h]);
  if (!h) return null;
  const item = h.items.find((i) => i.id === id) ?? null;
  const groups = STEP_META.map((s) => ({ s, items: h.items.filter((i) => i.step === s.key) })).filter((g) => g.items.length);
  return (
    <PhonePage title={`${stepMeta('help').n}. Help`} back>
      <p className="-mt-1 text-[13px] text-muted-foreground">Suggestions only. Nothing here stops the sign-off, the lock or the filing.</p>
      <section className="flex flex-col gap-2.5 rounded-2xl border border-border/60 bg-card px-4 py-3.5">
        <h2 className="text-[15px] font-semibold">AI review of every step</h2>
        <p role="status" className="text-[14px] leading-snug">{h.asking ? 'The AI is reading all steps. This takes up to a minute.' : h.saved ? h.saved.answer.summary : 'Not checked with AI yet. The list below is the app’s own.'}</p>
        {h.saved && !h.asking ? <p className="text-xs text-muted-foreground">Checked {fmtWhen(h.saved.at)}{h.saved.by ? ` by ${h.saved.by}` : ''}.{h.stale ? ' The working has changed since.' : ''}</p> : null}
        {h.error ? <p className="text-[13px] text-destructive">{h.error}</p> : null}
        <button type="button" disabled={!h.ask} onClick={() => h.ask?.()} className="h-12 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">{h.asking ? 'Checking…' : h.saved ? 'Check again with AI' : 'Check with AI'}</button>
      </section>
      {rows.length > 1 ? <button type="button" className={BTN} onClick={() => setTogether(new Set(rows.filter((r) => r.settled).map((r) => r.item.id)))}>Correct together ({rows.length})</button> : null}
      {h.done.length ? (
        <ListGroup label="Corrected just now">
          {h.done.map((d) => <ListRow key={d.id} title={d.label} sub={d.title} trailing={<button type="button" disabled={!h.undoable(d) || h.busy} onClick={() => h.undo(d)} className="h-11 px-2 text-[15px] font-medium text-primary disabled:opacity-50">Undo</button>} />)}
        </ListGroup>
      ) : null}
      {h.loading ? <SkeletonList rows={4} /> : null}
      {!h.loading && !groups.length ? <ListGroup label="To look at · 0"><ListRow title="Nothing looks wrongly entered" sub="By the app’s own checks" /></ListGroup> : null}
      {groups.map(({ s, items }) => (
        <ListGroup key={s.key} label={`${s.n}. ${s.label} · ${items.length}`}>
          {items.map((i) => (
            <ListRow key={i.id} onClick={() => setId(i.id)} title={<span className="block whitespace-normal leading-snug">{i.title}</span>}
              sub={<span className="line-clamp-2 whitespace-normal">{i.what}</span>} trailing={<ToneBadge tone={TONE[i.level]}>{LEVEL_LABEL[i.level]}</ToneBadge>} />
          ))}
        </ListGroup>
      ))}
      {h.aside.length ? (
        <ListGroup label="Marked not a mistake">
          {h.aside.map(({ item: a, mark }) => <ListRow key={a.id} title={a.title} sub={mark.reason} trailing={<button type="button" onClick={() => void h.mark(a, null)} className="h-11 px-2 text-[15px] font-medium text-primary">Put back</button>} />)}
        </ListGroup>
      ) : null}

      <PhoneSheet open={!!item && !opened && !setting} onOpenChange={(o) => { if (!o) setId(null); }} title={item?.title ?? ''}>
        {item ? (
          <div className="flex flex-col gap-3 text-[15px] leading-snug">
            <p>{item.what}</p>
            {item.why ? <p className="rounded-xl bg-muted px-3.5 py-3 text-[14px]"><b>AI:</b> {item.why}</p> : null}
            {[...item.fixes].sort((x, y) => Number(y === h.best(item)) - Number(x === h.best(item))).map((f, k) => {
              const no = h.refusal(f);
              return (
                <div key={f.id} className="flex flex-col gap-1.5">
                  {k < 2 ? <p className="text-xs font-medium text-muted-foreground">{k ? 'Other answers' : item.pick === f.id ? 'Recommended by AI' : 'Recommended'}</p> : null}
                  <button type="button" disabled={!!no || h.busy} onClick={() => { const o = h.oneClick(item, f); if (o) setOpened(o); else setId(null); }}
                    className={k ? BTN : 'min-h-[48px] w-full rounded-xl bg-primary px-3 py-2 text-[15px] font-semibold text-primary-foreground disabled:opacity-50'}>{f.label}</button>
                  {no ? <p className="text-xs text-muted-foreground">{no}</p> : null}
                  <FixLine fix={f} phone />
                </div>
              );
            })}
            <HelpRemark item={item} phone />
            <p className="text-[13px] text-muted-foreground">Where: {stepMeta(item.step).n}. {h.targetOf(item).label}</p>
            {item.level !== 'open' ? <button type="button" className={BTN} onClick={() => { setReason(''); setSetting(item); }}>Not a mistake</button> : null}
          </div>
        ) : null}
      </PhoneSheet>
      <PhoneSheet open={!!opened} onOpenChange={(o) => { if (!o) setOpened(null); }} title={opened?.fix.label ?? ''} description={opened?.item.title}
        footer={<SheetButtons onCancel={() => setOpened(null)} confirmLabel="Make change" onConfirm={() => { if (opened) h.applyFix(opened); setOpened(null); setId(null); }} />}>
        {opened ? <FixPreview opened={opened} phone /> : null}
      </PhoneSheet>
      <PhoneSheet open={!!together} onOpenChange={(o) => { if (!o) setTogether(null); }} title="Correct together" description="Those the figures settle are ticked. Tick the others only where you know the answer."
        footer={<SheetButtons onCancel={() => setTogether(null)} confirmLabel={`Correct ${together?.size ?? 0}`} disabled={!together?.size}
          onConfirm={() => { h.applyAll(rows.filter((r) => together!.has(r.item.id)).map((r) => ({ id: r.item.id, fix: r.fix.id }))); setTogether(null); }} />}>
        {together ? <CorrectAll rows={rows} ticked={together} onTick={setTogether} phone /> : null}
      </PhoneSheet>
      <PhoneSheet open={!!setting} busy={busy} onOpenChange={(o) => { if (!o) setSetting(null); }} title="Not a mistake?" description={setting?.title}
        footer={<SheetButtons onCancel={() => setSetting(null)} confirmLabel="Set aside" busy={busy} disabled={reason.trim().length < 5}
          onConfirm={async () => { setBusy(true); const ok = await h.mark(setting!, reason.trim()); setBusy(false); if (ok) { setSetting(null); setId(null); } }} />}>
        <NoteField label="Why it is not a mistake" value={reason} onChange={setReason} />
      </PhoneSheet>
    </PhonePage>
  );
};
