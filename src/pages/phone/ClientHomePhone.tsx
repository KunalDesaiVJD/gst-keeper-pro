// A client login's Home on the phone (Phase 1, board PShClient 1): the one
// thing to do first (documents the firm asked for, overdue first), this
// period's returns as words, then the months before, and the client's own
// details. The figures are ClientDashboard's own, handed in.
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, FileUp, Mail, Phone } from 'lucide-react';
import { ActionBar, KeyValueCard, KpiTile, ListGroup, ListRow, PhonePage } from '@/components/phone';
import { periodLabel } from '@/components/phone/shell/ClientPeriodSheet';
import ClientPasswordResetRequest from '@/components/clients/ClientPasswordResetRequest';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveQueries } from '@/lib/live/useLive';
import { neededByWords, useClientDocRequests } from '@/lib/replyFactory';
import { cn } from '@/lib/utils';

const Word: React.FC<{ filed: boolean }> = ({ filed }) => (
  <span className={cn('rounded-md px-2 py-0.5 text-[12px] font-semibold', filed ? 'bg-success/10 text-success-strong' : 'bg-warning/15 text-foreground')}>
    {filed ? 'Filed' : 'Not filed'}
  </span>
);

export const ClientHomePhone: React.FC<{
  client: { name: string; gstin: string; registration_type: string; mobile: string | null; email: string | null };
  returns: string[];
  months: string[];
  statusOf: (returnType: string, month: string) => string;
  einvoiceNote: string | null;
}> = ({ client, returns, months, statusOf, einvoiceNote }) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const docs = useClientDocRequests(user?.id ?? null);
  useLiveQueries(['notice_doc_requests'], [['client-doc-requests', user?.id ?? null]], { clientId: user?.id, own: true });
  const open = (docs.data ?? []).filter((r) => r.status === 'requested')
    .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'));
  const first = open[0];
  const firstDue = first ? neededByWords(first.due_date) : null;
  const [month, setMonth] = useState<string | null>(null);
  const latest = months[0];
  const filedInLatest = latest ? returns.filter((r) => statusOf(r, latest) === 'Filed').length : 0;
  const filedAll = months.reduce((n, m) => n + returns.filter((r) => statusOf(r, m) === 'Filed').length, 0);

  if (month) {
    return (
      <PhonePage title={periodLabel(month)} back={true}>
        <ListGroup label="Returns">
          {returns.map((r) => <ListRow key={r} title={r} trailing={<Word filed={statusOf(r, month) === 'Filed'} />} chevron={false} />)}
        </ListGroup>
        <button type="button" onClick={() => setMonth(null)} className="h-12 rounded-xl border border-input bg-card text-base font-semibold">All months</button>
      </PhonePage>
    );
  }

  return (
    <PhonePage title="Home" subtitle={`${client.name} · ${client.gstin}`}
      actionBar={first ? <ActionBar primary={{ label: `Upload ${open.length === 1 ? 'the document' : `${open.length} documents`}`, icon: <FileUp className="h-5 w-5" aria-hidden />, onClick: () => navigate('/client-documents') }} /> : undefined}>
      {first && firstDue ? (
        <button type="button" onClick={() => navigate('/client-documents')}
          className={cn('flex flex-col gap-1 rounded-2xl border px-4 py-3.5 text-left', firstDue.overdue ? 'border-destructive/40 bg-destructive/5' : 'border-warning/40 bg-warning/10')}>
          <span className="text-[15px] font-semibold">{first.item}</span>
          <span className="text-[13px] text-foreground/80">For {first.notice_label ?? 'a notice'} · {firstDue.text}</span>
          {open.length > 1 ? <span className="text-xs text-muted-foreground">And {open.length - 1} more asked for</span> : null}
        </button>
      ) : null}

      {einvoiceNote ? (
        <p role="note" className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3 text-[13px]">
          <b className="font-semibold">E-invoicing: </b>{einvoiceNote}
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-2.5">
        <KpiTile label={latest ? periodLabel(latest) : 'This period'} value={`${filedInLatest} / ${returns.length}`} sub="returns filed" />
        <KpiTile label="Filed, last 12 months" value={filedAll} sub={`of ${returns.length * months.length}`} />
      </div>

      {latest ? (
        <ListGroup label={periodLabel(latest)}>
          {returns.length ? returns.map((r) => <ListRow key={r} title={r} trailing={<Word filed={statusOf(r, latest) === 'Filed'} />} chevron={false} />)
            : <ListRow title="No return types assigned" chevron={false} />}
        </ListGroup>
      ) : null}

      {months.length > 1 ? (
        <ListGroup label="Earlier months">
          {months.slice(1).map((m) => {
            const filed = returns.filter((r) => statusOf(r, m) === 'Filed').length;
            return <ListRow key={m} onClick={() => setMonth(m)} title={periodLabel(m)} sub={`${filed} of ${returns.length} filed`}
              trailing={<Word filed={filed === returns.length && returns.length > 0} />} />;
          })}
        </ListGroup>
      ) : null}

      <KeyValueCard title={<span className="flex items-center gap-2"><Building2 className="h-4 w-4 text-primary" aria-hidden />Your registration</span>} rows={[
        { label: 'GSTIN', value: <span className="font-mono text-[13px]">{client.gstin}</span> },
        { label: 'Type', value: client.registration_type },
        ...(client.mobile ? [{ label: <Phone className="h-4 w-4" aria-label="Mobile" />, value: client.mobile }] : []),
        ...(client.email ? [{ label: <Mail className="h-4 w-4" aria-label="E-mail" />, value: <span className="break-all">{client.email}</span> }] : []),
      ]} />

      <ClientPasswordResetRequest />
    </PhonePage>
  );
};
