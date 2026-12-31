import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, Sigma } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import type { FigTarget } from '@/lib/gstr9/figureLinks';
import type { ItcCase } from '@/lib/gstr9/itcCase';
import type { Tax } from '@/lib/gstr9/types';
import { cn } from '@/lib/utils';
import { useGoFigure } from '../figure/FigLink';
import { fmtMoney } from '../grid/money';
import { useWorkspace } from '../WorkspaceContext';
import { amountFinder, FIG_HEADS, itcFigures, splitAmounts, type FigHead, type FigurePart, type ItcFigure } from './figureSources';

/** Click a figure of the ITC table (Kunal, 31 Dec 2026; docs §64): its source opens, or a pop-up shows how it is worked out. */
interface Ctx {
  figures: Map<string, ItcFigure>;
  open: (id: string, head?: FigHead) => void;
  go: (t: FigTarget) => void;
  /** Whether this screen can open the target (the phone has no month grids). */
  can: (t: FigTarget) => boolean;
}
const FiguresContext = createContext<Ctx | null>(null);

const NAME: Record<FigHead, string> = { i: 'IGST', c: 'CGST', s: 'SGST / UTGST', x: 'Cess' };
const total = (t: Tax) => FIG_HEADS.reduce((a, h) => a + t[h], 0);
/** What is taken off, and a minus, in brackets, as on the working papers. */
const signed = (n: number) => (Math.abs(n) < 0.005 ? '—' : n < 0 ? `(${fmtMoney(Math.abs(n))})` : fmtMoney(n));
const firstHead = (t: Tax): FigHead => FIG_HEADS.find((h) => Math.abs(t[h]) > 0.004) ?? 'i';

/** Green: the source, as FigLink. Blue: worked out from several figures. */
const LINK = 'rounded-sm underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const SOURCE = `${LINK} text-success-strong decoration-success-strong/50`;
const WORKED = `${LINK} text-primary decoration-primary/50`;

export const ItcFigures: React.FC<{ itcCase: ItcCase; phone?: boolean; children: React.ReactNode }> = ({ itcCase, phone, children }) => {
  const { docs, workings } = useWorkspace();
  const figures = useMemo(() => itcFigures({ docs, workings, itcCase }), [docs, workings, itcCase]);
  const [stack, setStack] = useState<string[]>([]);
  const goDesk = useGoFigure();
  const [params, setParams] = useSearchParams();

  const can = useCallback((t: FigTarget) => !phone || t.step !== 'itc', [phone]);
  const go = useCallback((t: FigTarget) => {
    setStack([]);
    if (!phone) { goDesk(t); return; }
    const next = new URLSearchParams(params);
    if (t.step === 'payables') next.set('pv', 'payables');
    else if (t.step === 'review') next.set('pv', 'diffs');
    else if (t.step === 'gstr9' || t.step === 'gstr9c') { next.set('pv', 'tables'); next.set('pt', t.step); }
    else { next.set('pv', 'step'); next.set('ps', t.step); }
    setParams(next);
    window.scrollTo({ top: 0 });
  }, [phone, goDesk, params, setParams]);
  const open = useCallback((id: string, head?: FigHead) => {
    const f = figures.get(id);
    if (!f) return;
    if (f.calc) { setStack((s) => [...s, id]); return; }
    const t = f.to?.(head ?? firstHead(f.value));
    if (t && can(t)) go(t);
  }, [figures, can, go]);

  const ctx = useMemo<Ctx>(() => ({ figures, open, go, can }), [figures, open, go, can]);
  // A figure that went away under the pop-up (someone saved) closes it.
  const now = [...stack].reverse().map((id) => figures.get(id)).find((f) => f?.calc);
  const close = () => setStack([]);
  const back = stack.length > 1 ? (
    <button type="button" onClick={() => setStack((s) => s.slice(0, -1))} className={cn('inline-flex w-fit items-center gap-1 text-primary hover:underline', phone ? 'min-h-[44px] text-[15px]' : 'text-xs')}>
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden />Back to {figures.get(stack[stack.length - 2])?.title ?? 'the figure before'}
    </button>
  ) : null;

  return (
    <FiguresContext.Provider value={ctx}>
      {children}
      {phone ? (
        <Drawer shouldScaleBackground={false} open={!!now} onOpenChange={(o) => { if (!o) close(); }}>
          <DrawerContent className="max-h-[92dvh] px-5 pb-[max(20px,env(safe-area-inset-bottom))]">
            {back}
            <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{now?.title}</DrawerTitle>
            <DrawerDescription className="mt-1 text-[14px] text-foreground/75">{now?.calc?.says}</DrawerDescription>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto">{now && <CalcPhone f={now} />}</div>
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={!!now} onOpenChange={(o) => { if (!o) close(); }}>
          <DialogContent className="max-h-[85vh] max-w-4xl gap-3 overflow-y-auto">
            <DialogHeader className="space-y-1 text-left">
              {back}
              <DialogTitle className="flex items-center gap-2 text-base"><Sigma className="h-4 w-4 text-primary" aria-hidden />{now?.title}</DialogTitle>
              <DialogDescription>{now?.calc?.says}</DialogDescription>
            </DialogHeader>
            {now && <CalcTable f={now} />}
          </DialogContent>
        </Dialog>
      )}
    </FiguresContext.Provider>
  );
};

/** What pressing a part does: opens its own calculation, or its source. */
function usePart(p: FigurePart) {
  const { figures, open, go, can } = useContext(FiguresContext)!;
  const inner = p.open ? figures.get(p.open) : undefined;
  const to = p.to ?? inner?.to;
  const at = to?.(firstHead(p.value));
  const worked = !!inner?.calc;
  return {
    worked,
    source: worked ? 'See how it is worked out' : at?.label ?? '',
    press: worked ? () => open(p.open!) : at && can(at) ? (h?: FigHead) => go((h && to!(h)) || at) : undefined,
  };
}

const headsOf = (f: ItcFigure) => {
  const on = FIG_HEADS.filter((h) => Math.abs(f.value[h]) > 0.004 || f.calc!.parts.some((p) => Math.abs(p.value[h]) > 0.004));
  return on.length ? on : (['i'] as FigHead[]);
};

const CalcTable: React.FC<{ f: ItcFigure }> = ({ f }) => {
  const heads = headsOf(f);
  const sum = heads.length > 1;
  return (
    <>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" aria-label={`How ${f.title} is worked out`}>
          <thead className="bg-muted text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-semibold">Made of</th>
              {heads.map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">{NAME[h]}</th>)}
              {sum && <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold">Total tax</th>}
              <th scope="col" className="px-3 py-2 text-left font-semibold">Comes from</th>
            </tr>
          </thead>
          <tbody>{f.calc!.parts.map((p, k) => <CalcRow key={`${p.label}-${k}`} p={p} heads={heads} sum={sum} />)}</tbody>
          <tfoot>
            <tr className="bg-muted font-semibold">
              <th scope="row" className="border-t-2 px-3 py-2 text-left">{f.title}</th>
              {heads.map((h) => <td key={h} className="whitespace-nowrap border-t-2 px-3 py-2 text-right tabular-nums">{signed(f.value[h])}</td>)}
              {sum && <td className="whitespace-nowrap border-t-2 px-3 py-2 text-right tabular-nums">{signed(total(f.value))}</td>}
              <td className="border-t-2" />
            </tr>
          </tfoot>
        </table>
      </div>
      <See f={f} />
    </>
  );
};

const CalcRow: React.FC<{ p: FigurePart; heads: FigHead[]; sum: boolean }> = ({ p, heads, sum }) => {
  const { worked, source, press } = usePart(p);
  const cls = worked ? WORKED : SOURCE;
  return (
    <tr className="border-t">
      <th scope="row" className="px-3 py-2 text-left font-normal">{p.label}</th>
      {heads.map((h) => (
        <td key={h} className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
          {press && Math.abs(p.value[h]) > 0.004
            ? <button type="button" title={worked ? source : `Go to the source: ${source}`} onClick={() => press(h)} className={cls}>{signed(p.sign * p.value[h])}</button>
            : signed(p.sign * p.value[h])}
        </td>
      ))}
      {sum && <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{signed(p.sign * total(p.value))}</td>}
      <td className="px-3 py-2 text-xs">{press ? <button type="button" onClick={() => press()} className={cn(cls, 'text-left')}>{source}</button> : source}</td>
    </tr>
  );
};

const CalcPhone: React.FC<{ f: ItcFigure }> = ({ f }) => {
  const heads = headsOf(f);
  const amounts = (t: Tax, sign: number) => heads.filter((h) => Math.abs(t[h]) > 0.004).map((h) => (
    <span key={h} className="flex justify-between gap-3 tabular-nums"><span className="text-muted-foreground">{NAME[h]}</span><span>{signed(sign * t[h])}</span></span>
  ));
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-2xl border border-border/60 bg-card text-[15px]">
        {f.calc!.parts.map((p, k) => <PhonePart key={`${p.label}-${k}`} p={p}>{amounts(p.value, p.sign)}</PhonePart>)}
        <div className="flex flex-col gap-1 bg-muted px-4 py-3 font-semibold"><span>{f.title}</span>{amounts(f.value, 1)}</div>
      </div>
      <See f={f} phone />
    </div>
  );
};

const PhonePart: React.FC<{ p: FigurePart; children: React.ReactNode }> = ({ p, children }) => {
  const { worked, source, press } = usePart(p);
  const body = (
    <>
      <span className="font-medium">{p.label}</span>
      {children}
      <span className={cn('text-[13px]', press ? (worked ? 'text-primary underline' : 'text-success-strong underline') : 'text-muted-foreground')}>{source}</span>
    </>
  );
  const cls = 'flex min-h-[52px] w-full flex-col gap-1 border-b border-border/60 px-4 py-3 text-left';
  return press ? <button type="button" onClick={() => press()} className={cn(cls, 'active:bg-muted')}>{body}</button> : <div className={cls}>{body}</div>;
};

/** Where else to look: the reason, the table, the register. */
const See: React.FC<{ f: ItcFigure; phone?: boolean }> = ({ f, phone }) => {
  const { go, can } = useContext(FiguresContext)!;
  const see = (f.calc!.see ?? []).filter(can);
  if (!see.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {see.map((t) => (
        <button key={t.label} type="button" onClick={() => go(t)}
          className={cn('inline-flex items-center gap-1 border bg-card font-medium hover:bg-muted', phone ? 'min-h-[44px] rounded-xl px-3.5 text-[15px]' : 'h-8 rounded-md px-3 text-xs')}>
          {t.label}<ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      ))}
    </div>
  );
};

/** An amount that opens its source or its calculation; plain where the table holds no such figure. */
export const FigureAmount: React.FC<{ id: string; head?: FigHead; children: React.ReactNode; className?: string }> = ({ id, head, children, className }) => {
  const ctx = useContext(FiguresContext);
  const f = ctx?.figures.get(id);
  const t = f?.calc ? undefined : f?.to?.(head ?? (f ? firstHead(f.value) : 'i'));
  if (!ctx || !f || (!f.calc && !(t && ctx.can(t)))) return <>{children}</>;
  const title = f.calc ? `How this is worked out: ${f.title}` : `Go to the source: ${t!.label}`;
  return (
    <button type="button" title={title} onClick={(e) => { e.stopPropagation(); ctx.open(id, head); }} className={cn(f.calc ? WORKED : SOURCE, 'tabular-nums', className)}>
      {children}
    </button>
  );
};

/** The phone's button under a row: how it is worked out, or its source; `before` closes the sheet it stands on. */
export const FigureOpen: React.FC<{ id: string; before: () => void }> = ({ id, before }) => {
  const ctx = useContext(FiguresContext);
  const f = ctx?.figures.get(id);
  const t = f?.calc ? undefined : f?.to?.(firstHead(f.value));
  if (!ctx || !f || (!f.calc && !t)) return null;
  if (t && !ctx.can(t)) return <p className="text-[13px] text-muted-foreground">Comes from: {t.label}, on the desktop.</p>;
  return (
    <button type="button" onClick={() => { before(); ctx.open(id); }} className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 text-[15px] font-medium">
      {f.calc ? 'See how it is worked out' : `Open ${t!.label}`}
    </button>
  );
};

/** A sentence whose amounts can be pressed. `first`: the figures it speaks of, before any other holding the same amount. */
export const FigureText: React.FC<{ children: string; first?: string[] }> = ({ children, first }) => {
  const ctx = useContext(FiguresContext);
  const key = first?.join('|') ?? '';
  const find = useMemo(() => (ctx ? amountFinder(ctx.figures, key ? key.split('|') : []) : null), [ctx, key]);
  if (!find) return <>{children}</>;
  return <>{splitAmounts(children, find).map((x, k) => (x.at ? <FigureAmount key={k} id={x.at.id} head={x.at.head}>{x.text}</FigureAmount> : <React.Fragment key={k}>{x.text}</React.Fragment>))}</>;
};

/** Opens a place named by a remark ("record it on Payables"); null where no figures are at hand. */
export const useFigureGo = () => { const c = useContext(FiguresContext); return c ? { go: c.go, can: c.can } : null; };
