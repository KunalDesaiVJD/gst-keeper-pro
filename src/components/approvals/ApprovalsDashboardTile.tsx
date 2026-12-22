import React, { useCallback, useEffect, useState } from 'react';
import { APPROVAL_TABLES } from '@/lib/live/approvalTables';
import { useLiveChanges } from '@/lib/live/useLive';
import { useNavigate } from 'react-router-dom';
import { CheckCheck } from 'lucide-react';
import { SectionCard, KpiTile } from '@/components/gstr9/ui';
import { loadApprovalInbox, countToDecide } from '@/lib/approvals';

/**
 * The Dashboard's Approvals tile: how many requests wait for the signed-in
 * person's decision (and how many are overdue), and their own requests still
 * waiting. Opens /approvals. Hidden while the inbox cannot be read.
 */
const ApprovalsDashboardTile: React.FC = () => {
  const navigate = useNavigate();
  const [c, setC] = useState<ReturnType<typeof countToDecide> | null>(null);

  const load = useCallback(async () => {
    try {
      setC(countToDecide(await loadApprovalInbox()));
    } catch {
      setC(null);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useLiveChanges(APPROVAL_TABLES, { minGapMs: 5_000 }, async () => { setC(countToDecide(await loadApprovalInbox())); });

  if (!c) return null;
  const open = () => navigate('/approvals');
  return (
    <SectionCard
      title={<span className="flex items-center gap-2"><CheckCheck className="h-4 w-4 text-primary" />Approvals</span>}
      description="Requests waiting for your decision, and your own requests still waiting"
    >
      <div className="grid grid-cols-3 gap-2">
        {([
          ['To decide', c.toDecide, c.toDecide ? 'warn' : 'neutral'],
          ['Overdue', c.overdue, c.overdue ? 'error' : 'neutral'],
          ['My requests waiting', c.mineWaiting, 'neutral'],
        ] as const).map(([label, value, tone]) => (
          <button key={label} type="button" onClick={open} title="Open Approvals"
            className="rounded-lg text-left transition-shadow hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&>div]:h-full [&>div]:hover:bg-muted/30">
            <KpiTile label={label} value={value} tone={tone} />
          </button>
        ))}
      </div>
    </SectionCard>
  );
};

export default ApprovalsDashboardTile;
