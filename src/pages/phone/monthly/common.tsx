// Shared bits of the monthly GST phone screens (Phase 3, 19 Dec 2026): money
// in ₹ with Indian grouping, a status word with a tone, the "choose a client"
// state, and the selected client's own row (named columns, never '*').
import React, { useEffect, useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useLiveChanges } from '@/lib/live/useLive';
import { cn } from '@/lib/utils';
import { EmptyState } from '@/components/phone';

const INR2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INR0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** ₹1,23,456 (whole rupees) or ₹1,23,456.78 with `paise`; a negative in brackets. */
export function rupee(n: number | null | undefined, paise = false): string {
  const v = Number(n) || 0;
  const abs = Math.abs(v) < 0.005 ? 0 : Math.abs(v);
  const s = `₹${(paise ? INR2 : INR0).format(paise ? abs : Math.round(abs))}`;
  return v < -0.004 ? `(${s})` : s;
}

/** A plain figure with Indian grouping (no ₹), for table cells. */
export function figure(n: number | null | undefined, paise = false): string {
  const v = Number(n) || 0;
  const abs = Math.abs(v) < 0.005 ? 0 : Math.abs(v);
  const s = (paise ? INR2 : INR0).format(paise ? abs : Math.round(abs));
  return v < -0.004 ? `(${s})` : s;
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

const TONE: Record<Tone, string> = {
  ok: 'border-success/50 bg-success/15',
  warn: 'border-warning/60 bg-warning/20',
  bad: 'border-destructive/60 bg-destructive/10',
  info: 'border-info/50 bg-info/15',
  neutral: 'border-border bg-muted',
};

/** A status as a word with a tone (never colour alone). */
export const Pill: React.FC<{ tone: Tone; children: React.ReactNode; className?: string }> = ({ tone, children, className }) => (
  <span className={cn('inline-flex h-6 items-center whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold text-foreground', TONE[tone], className)}>{children}</span>
);

/** Initials in a round avatar, for client rows. */
export const Initials: React.FC<{ name: string }> = ({ name }) => {
  const parts = (name || '?').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/);
  const txt = ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
  return <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-[13px] font-semibold text-primary" aria-hidden>{txt}</span>;
};

/** Nothing chosen yet: the client chip in the top bar chooses one. */
export const ChooseClient: React.FC<{ what?: string }> = ({ what = 'this screen' }) => (
  <EmptyState icon={<Users className="h-6 w-6" />} title="Choose a client"
    body={`Tap the client chip at the top to choose the client and period for ${what}.`} />
);

export interface PhoneClient {
  id: string;
  name: string;
  gstin: string;
  registration_type: string | null;
  regular_sub_type: string | null;
  builder_itc_type: string | null;
  liberal_2b_reconciliation: boolean | null;
}

/** The selected client's row (RLS decides whether it is visible). */
export function usePhoneClient(clientId: string | null | undefined): { client: PhoneClient | null; loading: boolean } {
  const [state, setState] = useState<{ id: string | null; client: PhoneClient | null }>({ id: null, client: null });
  const wanted = useRef(clientId);
  wanted.current = clientId;
  const load = async (quiet: boolean) => {
    if (!clientId) { setState({ id: null, client: null }); return; }
    const { data, error } = await supabase.from('clients')
      .select('id, name, gstin, registration_type, regular_sub_type, builder_itc_type, liberal_2b_reconciliation')
      .eq('id', clientId).maybeSingle();
    if (quiet && error) throw error;
    if (wanted.current !== clientId) return;
    const next = { id: clientId, client: (data as PhoneClient | null) ?? null };
    // The same details stay the same object, so what is loaded for them is not loaded again.
    setState((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the client decides
  useEffect(() => { void load(false); }, [clientId]);
  useLiveChanges(['clients'], { clientId, enabled: !!clientId }, () => load(true));
  return { client: state.id === clientId ? state.client : null, loading: !!clientId && state.id !== clientId };
}

/** "11/2026" → "Nov-26" (gstr1_data, rcm_data). */
export function shortMonth(mmYyyy: string): string {
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [mm, yyyy] = (mmYyyy || '').split('/');
  return mm && yyyy ? `${M[Number(mm) - 1]}-${yyyy.slice(-2)}` : '';
}

/** "2026-12-11" or an ISO time → "11 Dec 2026". */
export function dayLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** An ISO time → "11 Dec, 10:42" (IST). */
export function whenLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
}

/** Three heads as a small grid (IGST / CGST / SGST [/ Cess]). */
export const HeadsGrid: React.FC<{ heads: { igst: number; cgst: number; sgst: number; cess?: number }; paise?: boolean; className?: string }> = ({ heads, paise, className }) => {
  const cells: [string, number][] = [['IGST', heads.igst], ['CGST', heads.cgst], ['SGST', heads.sgst]];
  if (heads.cess !== undefined) cells.push(['Cess', heads.cess]);
  return (
    <div className={cn('grid gap-2', cells.length === 4 ? 'grid-cols-4' : 'grid-cols-3', className)}>
      {cells.map(([k, v]) => (
        <div key={k} className="flex min-w-0 flex-col rounded-lg bg-muted/60 px-2 py-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">{k}</span>
          <span className="truncate text-[13px] font-semibold tabular-nums">{figure(v, paise)}</span>
        </div>
      ))}
    </div>
  );
};
