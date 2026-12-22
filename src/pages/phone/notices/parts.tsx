// Shared pieces of the Notices & Litigation phone views (Phase 2 of the phone
// app, 19 Dec 2026; boards PNa*, PNb*). The desktop NoticesTopNav is never
// rendered on the phone: the module's sections are a ChipRow here. Writes go
// through the same lib functions the desktop pages use (noticeWorkspace,
// noticeWrites, litigationData); the sheets below only collect the choice.
import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Loader2, Search, UserMinus, UserRound } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer';
import { Badge } from '@/components/gstr9/badge';
import { ChipRow, EmptyState, ListGroup, ListRow } from '@/components/phone';
import { useAuth } from '@/contexts/AuthContext';
import { useStaffList } from '@/hooks/useStaffList';
import { CLOSE_REASONS, STAGES, stageDef, type StageKey } from '@/lib/noticeStages';
import { searchNotices } from '@/lib/noticeCommandCentre';
import { noticeCaseHref } from '@/lib/noticeCases';
import { fmtDate } from '@/lib/noticeFormat';
import { useNoticesLive } from '@/lib/live/noticesLive';
import { cn } from '@/lib/utils';

export type Tone = 'destructive' | 'warning' | 'info' | 'success' | 'secondary';

/** A status said in a word with its tone (never colour alone). */
export const Tag: React.FC<{ tone?: Tone; children: React.ReactNode; className?: string }> = ({ tone = 'secondary', children, className }) => (
  <Badge variant={tone} className={cn('whitespace-nowrap text-[11px] font-semibold', className)}>{children}</Badge>
);

/** Days to a date from today (IST is what the views use; a day either way is fine for words). */
export function daysFrom(today: string | null | undefined, iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = today ? Date.parse(today) : Date.parse(new Date().toISOString().slice(0, 10));
  return Math.round((Date.parse(iso.slice(0, 10)) - t) / 86_400_000);
}

/** "4d late" / "Today" / "18 Dec" with its tone. */
export function dueTag(iso: string | null | undefined, today?: string | null): { text: string; tone: Tone } | null {
  const d = daysFrom(today, iso);
  if (d === null || !iso) return null;
  if (d < 0) return { text: `${-d}d late`, tone: 'destructive' };
  if (d === 0) return { text: 'Today', tone: 'warning' };
  if (d <= 7) return { text: fmtDate(iso).replace(/ \d{4}$/, ''), tone: 'warning' };
  return { text: fmtDate(iso).replace(/ \d{4}$/, ''), tone: 'secondary' };
}

export const DueTag: React.FC<{ iso: string | null | undefined; today?: string | null; none?: string }> = ({ iso, today, none }) => {
  const t = dueTag(iso, today);
  if (!t) return none ? <Tag>{none}</Tag> : null;
  return <Tag tone={t.tone}>{t.text}</Tag>;
};

/** Two letters for a client or person avatar. */
export const Avatar: React.FC<{ name: string | null | undefined; className?: string }> = ({ name, className }) => {
  const parts = (name ?? '').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const txt = ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '·';
  return <span className={cn('flex h-9 w-9 flex-none items-center justify-center rounded-full bg-primary/10 text-[13px] font-semibold text-primary', className)} aria-hidden>{txt}</span>;
};

/** A load that failed: one line and a retry. */
export const PhoneError: React.FC<{ what: string; error: unknown; onRetry?: () => void }> = ({ what, error, onRetry }) => (
  <div role="alert" className="rounded-xl border border-destructive/40 bg-card px-3.5 py-3 text-[13px]">
    <b className="font-semibold">Couldn't load {what}.</b> {error instanceof Error ? error.message : String(error ?? '')}
    {onRetry ? <button type="button" onClick={onRetry} className="ml-1 font-semibold text-primary">Retry</button> : null}
  </div>
);

/** A plain note (not portal work): something that is edited on the desktop. */
export const DeskEditNote: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="rounded-xl bg-muted px-3.5 py-3 text-[13px] leading-snug text-foreground/80">{children}</p>
);

// ── The module's sections, as chips (never the desktop NoticesTopNav) ──────
const SECTIONS = [
  { key: 'home', label: 'Home', to: '/notices-dashboard', paths: ['/notices-dashboard'] },
  { key: 'cases', label: 'Cases', to: '/notices-cases', paths: ['/notices-cases'] },
  { key: 'notices', label: 'Notices', to: '/notices-all', paths: ['/notices-all'] },
  { key: 'calendar', label: 'Calendar', to: '/notices-calendar', paths: ['/notices-calendar'] },
  { key: 'refunds', label: 'Refunds', to: '/refunds-all', paths: ['/refunds-all'] },
  { key: 'clients', label: 'Clients', to: '/notices-company-list', paths: ['/notices-company-list'] },
  { key: 'litigation', label: 'Matters', to: '/litigation', paths: ['/litigation'] },
  { key: 'drc03', label: 'DRC-03', to: '/drc03-all', paths: ['/drc03-all'] },
  { key: 'mis', label: 'MIS', to: '/litigation-mis', paths: ['/litigation-mis'] },
  { key: 'report', label: 'Report', to: '/notices-report', paths: ['/notices-report'] },
  { key: 'sync', label: 'Sync', to: '/notices-portal-sync', paths: ['/notices-portal-sync'] },
  { key: 'autopilot', label: 'Autopilot', to: '/notices-autopilot', paths: ['/notices-autopilot'] },
  { key: 'factory', label: 'Reply Factory', to: '/notices-reply-factory', paths: ['/notices-reply-factory'] },
  { key: 'settings', label: 'Settings', to: '/notices-settings', paths: ['/notices-settings'] },
] as const;

export const NoticesPhoneNav: React.FC<{ className?: string }> = ({ className }) => {
  // On every list screen of the module: what others change shows by itself.
  useNoticesLive();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const on = SECTIONS.find((s) => s.paths.some((p) => pathname === p))?.key ?? 'home';
  return (
    <ChipRow label="Notices and litigation" className={className} value={on}
      chips={SECTIONS.map((s) => ({ key: s.key, label: s.label }))}
      onChange={(k) => { const s = SECTIONS.find((x) => x.key === k); if (s) navigate(s.to); }} />
  );
};

// ── Sheets ─────────────────────────────────────────────────────────────────
export const SheetFrame: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void; title: string; sub?: string; children: React.ReactNode; tall?: boolean }> = ({ open, onOpenChange, title, sub, children, tall }) => (
  <Drawer shouldScaleBackground={false} open={open} onOpenChange={onOpenChange}>
    <DrawerContent className={cn('px-4 pb-[max(16px,env(safe-area-inset-bottom))]', tall && 'h-[88dvh]')}>
      <DrawerTitle className="pt-2 font-heading text-[20px] font-semibold">{title}</DrawerTitle>
      <DrawerDescription className={sub ? 'text-[13px]' : 'sr-only'}>{sub ?? title}</DrawerDescription>
      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">{children}</div>
    </DrawerContent>
  </Drawer>
);

export interface OwnerPick { userId: string; name: string }

/** Assign an owner: Me, the suggestion, Unassign, then the staff list. */
export const AssignSheet: React.FC<{
  open: boolean; onOpenChange: (o: boolean) => void; currentOwnerId?: string | null; what?: string;
  onAssign: (o: OwnerPick | null) => Promise<void> | void;
}> = ({ open, onOpenChange, currentOwnerId, what, onAssign }) => {
  const { user } = useAuth();
  const { staff, loading, error, reload } = useStaffList();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = async (o: OwnerPick | null) => {
    setBusy(true);
    try { await onAssign(o); onOpenChange(false); } finally { setBusy(false); }
  };
  const list = staff.filter((s) => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <SheetFrame open={open} onOpenChange={onOpenChange} title="Assign owner" sub={what} tall>
      <ListGroup>
        {user && user.id !== currentOwnerId ? <ListRow leading={<UserRound className="h-5 w-5 text-primary" />} title={`Me (${user.firstName})`} onClick={() => void pick({ userId: user.id, name: user.firstName })} chevron={false} /> : null}
        {currentOwnerId ? <ListRow leading={<UserMinus className="h-5 w-5 text-muted-foreground" />} title="Unassign" onClick={() => void pick(null)} chevron={false} /> : null}
      </ListGroup>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
        <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search staff" aria-label="Search staff" className="min-w-0 flex-1 bg-transparent text-base outline-none" />
      </label>
      {loading ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading staff</p>
        : error ? <PhoneError what="staff" error={error} onRetry={reload} />
        : (
          <ListGroup>
            {list.map((s) => (
              <ListRow key={s.userId} leading={<Avatar name={s.name} />} title={s.name} sub={s.userId === currentOwnerId ? 'Current owner' : s.email}
                onClick={busy || s.userId === currentOwnerId ? undefined : () => void pick({ userId: s.userId, name: s.name })} chevron={false} />
            ))}
          </ListGroup>
        )}
    </SheetFrame>
  );
};

/** Change the stage; Closed asks for a reason (one of the firm's, a note for Other). */
export const StageSheet: React.FC<{
  open: boolean; onOpenChange: (o: boolean) => void; value: string | null | undefined;
  onChange: (stage: StageKey, reason?: string) => Promise<void> | void;
}> = ({ open, onOpenChange, value, onChange }) => {
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const current = value ? stageDef(value).key : null;
  const apply = async (s: StageKey, r?: string) => {
    setBusy(true);
    try { await onChange(s, r); onOpenChange(false); setClosing(false); setReason(''); setNote(''); } finally { setBusy(false); }
  };
  const closeText = reason === 'Other' ? note.trim() : [reason, note.trim()].filter(Boolean).join(' — ');
  const valid = !!reason && (reason !== 'Other' || !!note.trim());
  return (
    <SheetFrame open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setClosing(false); }} title={closing ? 'Close it' : 'Change stage'}
      sub={closing ? 'Why is it closed?' : `Now: ${stageDef(value).label}`} tall={!closing}>
      {!closing ? (
        <ListGroup>
          {STAGES.map((s) => (
            <ListRow key={s.key} title={s.label} sub={s.description} chevron={false}
              trailing={s.key === current ? <Tag tone="info">Now</Tag> : undefined}
              onClick={busy || s.key === current ? undefined : () => (s.key === 'closed' ? setClosing(true) : void apply(s.key))} />
          ))}
        </ListGroup>
      ) : (
        <>
          <ListGroup>
            {CLOSE_REASONS.map((r) => (
              <ListRow key={r} title={r} chevron={false} onClick={() => setReason(r)} trailing={reason === r ? <Tag tone="info">Chosen</Tag> : undefined} />
            ))}
          </ListGroup>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            Note{reason === 'Other' ? ' (required)' : ''}
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
          </label>
          <div className="flex gap-2.5">
            <button type="button" onClick={() => setClosing(false)} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Back</button>
            <button type="button" disabled={!valid || busy} onClick={() => void apply('closed', closeText)}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-destructive text-base font-semibold text-white disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Close
            </button>
          </div>
        </>
      )}
    </SheetFrame>
  );
};

/** One text field and a Save (a note, a reason). */
export const TextSheet: React.FC<{
  open: boolean; onOpenChange: (o: boolean) => void; title: string; sub?: string; label: string; confirm: string;
  initial?: string; rows?: number; onSave: (text: string) => Promise<void> | void;
}> = ({ open, onOpenChange, title, sub, label, confirm, initial = '', rows = 4, onSave }) => {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  // Filled when it opens; the saved text changing meanwhile never replaces the typing.
  React.useEffect(() => { if (open) setText(initial); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    try { await onSave(text.trim()); onOpenChange(false); } finally { setBusy(false); }
  };
  return (
    <SheetFrame open={open} onOpenChange={onOpenChange} title={title} sub={sub}>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        {label}
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={rows} autoFocus
          className="rounded-xl border border-input bg-card px-3 py-2 text-base font-normal" />
      </label>
      <div className="flex gap-2.5">
        <button type="button" onClick={() => onOpenChange(false)} disabled={busy} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
        <button type="button" disabled={busy || !text.trim()} onClick={() => void save()}
          className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{confirm}
        </button>
      </div>
    </SheetFrame>
  );
};

/** A small form sheet: fields given as children, one confirm. */
export const FormSheet: React.FC<{
  open: boolean; onOpenChange: (o: boolean) => void; title: string; sub?: string; confirm: string; valid: boolean;
  onConfirm: () => Promise<void> | void; children: React.ReactNode;
}> = ({ open, onOpenChange, title, sub, confirm, valid, onConfirm, children }) => {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await onConfirm(); onOpenChange(false); } finally { setBusy(false); }
  };
  return (
    <SheetFrame open={open} onOpenChange={onOpenChange} title={title} sub={sub}>
      {children}
      <div className="flex gap-2.5">
        <button type="button" onClick={() => onOpenChange(false)} disabled={busy} className="h-12 flex-1 rounded-xl border border-input bg-card text-base font-semibold">Cancel</button>
        <button type="button" disabled={busy || !valid} onClick={() => void go()}
          className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{confirm}
        </button>
      </div>
    </SheetFrame>
  );
};

export const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1.5 text-[13px] font-medium">{label}{children}</label>
);
export const inputCls = 'h-11 rounded-xl border border-input bg-card px-3 text-base font-normal';

/** Ctrl K on the phone: one field, results grouped by kind. */
export const SearchSheet: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void }> = ({ open, onOpenChange }) => {
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  const term = q.trim();
  const res = useQuery({ queryKey: ['notices-search', term], queryFn: () => searchNotices(term), enabled: term.length >= 2, staleTime: 30_000 });
  const go = (to: string) => { onOpenChange(false); navigate(to); };
  const clients = res.data?.clients ?? [];
  const notices = res.data?.notices ?? [];
  return (
    <SheetFrame open={open} onOpenChange={onOpenChange} title="Search" sub="Name, GSTIN, reference, ARN, DIN or case ID" tall>
      <label className="flex h-11 items-center gap-2 rounded-xl border border-input bg-card px-3">
        <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
        <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder="Search notices" aria-label="Search notices" className="min-w-0 flex-1 bg-transparent text-base outline-none" />
        {res.isFetching ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}
      </label>
      {term.length < 2 ? <p className="px-1 text-[13px] text-muted-foreground">Type two letters or more.</p>
        : res.error ? <PhoneError what="the search" error={res.error} />
        : res.data && !clients.length && !notices.length ? <EmptyState title="Nothing found" body={`No client or notice matches "${term}".`} />
        : (
          <>
            {clients.length ? (
              <ListGroup label={`Clients · ${clients.length}`}>
                {clients.map((c) => (
                  <ListRow key={c.id} leading={<Avatar name={c.name} />} title={c.name}
                    sub={`${c.gstin ?? 'No GSTIN'} · ${c.open} open${c.overdue ? ` · ${c.overdue} overdue` : ''}`}
                    onClick={() => go(`/notices-company/${c.id}`)} />
                ))}
              </ListGroup>
            ) : null}
            {notices.length ? (
              <ListGroup label={`Notices · ${notices.length}`}>
                {notices.map((n) => (
                  <ListRow key={n.id} title={`${n.form_code ?? 'Notice'} · ${n.client_name}`}
                    sub={`${n.reference_number ?? n.case_id ?? ''}${n.issue_date ? ` · ${fmtDate(n.issue_date)}` : ''}`}
                    trailing={<Tag tone={n.stage === 'closed' ? 'secondary' : 'info'}>{stageDef(n.stage).label}</Tag>}
                    onClick={() => go(noticeCaseHref({ id: n.id, client_id: n.client_id, case_id: n.case_id }))} />
                ))}
              </ListGroup>
            ) : null}
          </>
        )}
    </SheetFrame>
  );
};

/** The round icon button of a large-title header (search, filter, more). */
export const HeadIcon: React.FC<{ label: string; onClick: () => void; children: React.ReactNode }> = ({ label, onClick, children }) => (
  <button type="button" aria-label={label} onClick={onClick}
    className="flex h-11 w-11 flex-none items-center justify-center rounded-full text-primary active:bg-muted">{children}</button>
);

/** A stage word with its tone. */
export const StageTag: React.FC<{ stage: string | null | undefined }> = ({ stage }) => {
  const d = stageDef(stage);
  const tone: Tone = d.tone === 'destructive' ? 'destructive' : d.tone;
  return <Tag tone={tone}>{d.label}</Tag>;
};

/** A labelled search field at the top of a long list. */
export const SearchField: React.FC<{ value: string; onChange: (v: string) => void; placeholder: string }> = ({ value, onChange, placeholder }) => (
  <label className="flex h-11 flex-none items-center gap-2 rounded-xl border border-input bg-card px-3">
    <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
    <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
      className="min-w-0 flex-1 bg-transparent text-base outline-none" />
  </label>
);
