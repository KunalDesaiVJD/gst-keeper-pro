// Annual return › Portal data on the phone: the books read from Tally (docs/GSTR9_9C_WORKINGS.md §82), to read.
// Matching and reading Tally start only on the desktop, where Tally and the Helper are.
import React, { useState } from 'react';
import { KeyValueCard, ListGroup, ListRow } from '@/components/phone';
import { useBooks } from '@/components/gstr9/books/useBooks';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import { booksMonths, booksPoints, monthWords, STATUS_WORDS, type BooksLedger } from '@/lib/gstr9/books/books';
import { dayText, inr, PhoneSheet, ToneBadge } from '../phase4Ui';

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

export const AnnualBooksPhone: React.FC = () => {
  const { financialYear } = useWorkspace();
  const { state, ledgers } = useBooks();
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<BooksLedger | null>(null);
  const read = state.data?.read;
  if (!state.data) return null;
  if (!read) return <KeyValueCard title="Books from Tally" rows={[{ label: 'Status', value: 'Not read yet' }, { label: 'Read them', value: 'On the desktop, with Tally open' }]} />;
  const q = find.trim().toLowerCase();
  const rows = (ledgers.data ?? []).filter((l) => (l.closing || sum(l.debits) || sum(l.credits)) && (!q || `${l.name} ${l.path.join(' ')}`.toLowerCase().includes(q)));
  return (
    <>
      <KeyValueCard title="Books from Tally" rows={[
        { label: 'Status', value: <ToneBadge tone={read.status === 'complete' ? 'ok' : 'warn'}>{STATUS_WORDS[read.status]}</ToneBadge> },
        { label: 'Company', value: read.companyName },
        { label: 'Entries', value: read.entries.toLocaleString('en-IN') },
        { label: 'Read', value: `${read.by ?? 'Staff'}, ${dayText(read.finishedAt ?? read.startedAt)}` },
      ]} />
      {booksPoints(read).map((p) => <div key={p.key} role="note" className={`rounded-xl px-3.5 py-3 text-[13px] ${p.stop ? 'bg-warning/20' : 'bg-muted'}`}><b>{p.short}.</b> {p.text}</div>)}
      <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a ledger or group" aria-label="Find a ledger or group" className="h-12 rounded-xl border border-input bg-card px-3 text-base" />
      <ListGroup label={`Trial balance · ${rows.length.toLocaleString('en-IN')}`}>
        {rows.slice(0, 60).map((l) => <ListRow key={l.name} title={l.name} sub={l.path.join(' › ')} trailing={`${inr(Math.abs(l.closing), true)} ${l.closing < 0 ? 'Cr' : 'Dr'}`} onClick={() => setOpen(l)} />)}
        {rows.length > 60 ? <ListRow title={`${(rows.length - 60).toLocaleString('en-IN')} more`} sub="Type a name to find them" /> : null}
      </ListGroup>
      <PhoneSheet open={!!open} onOpenChange={(o) => { if (!o) setOpen(null); }} title={open?.name ?? ''} description={open?.path.join(' › ')}>
        {open ? <KeyValueCard rows={[
          { label: 'Opening', value: inr(open.opening, true), numeric: true },
          ...booksMonths(financialYear).flatMap((m, i) => (open.debits[i] || open.credits[i] ? [{ label: monthWords(m), value: `Dr ${inr(open.debits[i], true)} · Cr ${inr(open.credits[i], true)}`, numeric: true }] : [])),
          { label: 'Closing', value: inr(open.closing, true), numeric: true },
        ]} /> : null}
      </PhoneSheet>
    </>
  );
};
