// Demands with no work recorded (P3 of the law audit, 26 Oct 2026;
// notice_stale_demands, 20261027100000): an open demand still at New after
// its date has passed, of at least the amount set in Law rules
// (escalate_demand_rs). Shown to GST Managers and the Firm Admin on Home every
// day; nothing is e-mailed.
import React from 'react';
import { Link } from 'react-router-dom';
import { useStaleDemands } from '@/components/notices/v3/A/staleDemands';
import { Panel } from '@/components/notices/ui/Panel';
import { noticeCaseHref } from '@/lib/noticeCases';
import { fmtDate, fmtInr } from '@/lib/noticeFormat';


export const StaleDemands: React.FC = () => {
  const q = useStaleDemands();
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return (
    <Panel
      title={<span className="inline-flex items-center gap-1.5">Demands with no work recorded <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">{rows.length}</span></span>}
      info="Open demands still at New after their date has passed, of at least the amount set in Notices · Settings → Law rules (escalate_demand_rs). Either the work is happening outside the system, or it has been missed: move each to its stage, or reply.">
      <p className="-mt-1 pb-1 text-xs text-muted-foreground">Orders with tax due and nothing logged</p>
      <ul className="divide-y">
        {rows.slice(0, 10).map((r) => (
          <li key={r.id}>
            <Link to={noticeCaseHref({ id: r.id })} className="flex flex-col gap-0.5 py-2 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-semibold">{r.client_name ?? 'Client'}</span>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{r.amount_of_demand ? fmtInr(r.amount_of_demand) : ''}</span>
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {r.form_code ?? 'Notice'}{r.financial_year ? ` · FY ${r.financial_year}` : ''}
                {r.reference_number && <> · <span className="font-mono text-[11px]">{r.reference_number}</span></>}
              </span>
              <span className="text-xs text-destructive-strong">Due {r.effective_due ? fmtDate(r.effective_due) : '?'}, {r.days_overdue} days ago</span>
              {r.due_basis_note && <span className="text-[11px] text-muted-foreground">{r.due_basis_note}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {rows.length > 10 && <p className="pt-1 text-[11px] text-muted-foreground">and {rows.length - 10} more</p>}
    </Panel>
  );
};

export default StaleDemands;
