// Settings → AI Assistant (23 Nov 2026): the switch, and every user's tokens.
// Firm Admin and GST Manager switch the assistant and its filling of figures
// on or off and see every user's tokens; an employee sees their own. The
// tokens are what the Edge Function gst-assistant recorded for each request
// (assistant_usage, which the app can only read). Downloads are the Reports
// Hub's Big4 working papers.
import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Download, FileText, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SectionCard } from '@/components/gstr9/ui';
import { KpiStrip, TableCard } from '@/components/page';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR, WS_TR_TOTAL } from '@/components/workspace/theme';
import { useAuth } from '@/contexts/AuthContext';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { supabase } from '@/integrations/supabase/client';
import { renderReportToExcel, type ReportTable } from '@/utils/allClientsReports';
import { downloadReportPdf } from '@/lib/reportExport/pdf';

interface UsageRow {
  month: string; user_id: string; user_name: string | null; user_role: string | null;
  requests: number; calls: number; input_tokens: number; output_tokens: number;
  cache_read_tokens: number; cache_write_tokens: number; total_tokens: number; last_used_at: string;
}

// The model every request uses (src/lib/aiModel.ts: AI_MODEL at AI_EFFORT).
const AI_MODEL_LABEL = 'Claude Sonnet 5.5 at medium effort';
const fmt = (n: number) => Number(n || 0).toLocaleString('en-IN');
const ROLE: Record<string, string> = { firm_admin: 'Firm Admin', gst_manager: 'GST Manager', employee: 'Employee' };
const monthLabel = (m: string) => {
  const [y, mm] = m.split('-').map(Number);
  return new Date(y, mm - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
};

const AssistantSettings: React.FC = () => {
  const { user, can } = useAuth();
  const isAdmin = can('manage_assistant_settings');
  const [settings, setSettings] = useState<{ enabled: boolean; allow_fill: boolean } | null>(null);
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [knowledge, setKnowledge] = useState<{ commit?: string; loaded_at?: string; docs?: number } | null>(null);
  const [month, setMonth] = useState<string>('all');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    (async () => {
      const [s, u, k] = await Promise.all([
        supabase.from('assistant_settings' as never).select('enabled, allow_fill').maybeSingle(),
        (() => {
          let q = supabase.from('assistant_usage_monthly' as never).select('*').order('month' as never, { ascending: false });
          if (!isAdmin && user?.userId) q = q.eq('user_id' as never, user.userId as never);
          return q.limit(2000);
        })(),
        supabase.rpc('assistant_knowledge_status' as never),
      ]);
      if (!live) return;
      setSettings((s.data as { enabled: boolean; allow_fill: boolean } | null) ?? { enabled: true, allow_fill: true });
      setRows(((u.data ?? []) as unknown) as UsageRow[]);
      setKnowledge((k.data as { commit?: string; loaded_at?: string; docs?: number } | null) ?? null);
      setLoading(false);
    })();
    return () => { live = false; };
  }, [isAdmin, user?.userId]);

  useLiveChanges(['assistant_settings'], {}, async (e) => {
    const { data, error } = await supabase.from('assistant_settings' as never).select('enabled, allow_fill').maybeSingle();
    if (error) throw error;
    if (data) setSettings(data as { enabled: boolean; allow_fill: boolean });
    noteLiveUpdate(e, 'Assistant settings');
  });

  const months = useMemo(() => [...new Set(rows.map((r) => r.month))].sort().reverse(), [rows]);
  const shown = useMemo(() => {
    const pick = month === 'all' ? rows : rows.filter((r) => r.month === month);
    // One line per user over the months shown.
    const by = new Map<string, UsageRow>();
    for (const r of pick) {
      const p = by.get(r.user_id);
      if (!p) { by.set(r.user_id, { ...r }); continue; }
      p.requests += r.requests; p.calls += r.calls; p.input_tokens += Number(r.input_tokens); p.output_tokens += Number(r.output_tokens);
      p.cache_read_tokens += Number(r.cache_read_tokens); p.cache_write_tokens += Number(r.cache_write_tokens); p.total_tokens += Number(r.total_tokens);
      if (r.last_used_at > p.last_used_at) p.last_used_at = r.last_used_at;
    }
    return [...by.values()].sort((a, b) => Number(b.total_tokens) - Number(a.total_tokens));
  }, [rows, month]);
  const totals = useMemo(() => shown.reduce((t, r) => ({
    requests: t.requests + r.requests, input: t.input + Number(r.input_tokens), output: t.output + Number(r.output_tokens),
    cacheRead: t.cacheRead + Number(r.cache_read_tokens), cacheWrite: t.cacheWrite + Number(r.cache_write_tokens), total: t.total + Number(r.total_tokens),
  }), { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }), [shown]);

  const save = async (patch: Partial<{ enabled: boolean; allow_fill: boolean }>) => {
    const next = { ...(settings ?? { enabled: true, allow_fill: true }), ...patch };
    setSettings(next);
    const { error } = await supabase.from('assistant_settings' as never).update({ ...patch, updated_at: new Date().toISOString(), updated_by: user?.userId ?? null } as never).eq('id' as never, true as never);
    if (error) { toast.error(`Not saved: ${error.message}`); setSettings(settings); } else toast.success('Saved');
  };

  const table = (): ReportTable => ({
    title: 'GST Assistant: tokens by user',
    subtitle: `Period: ${month === 'all' ? 'All months' : monthLabel(month)} | Model: ${AI_MODEL_LABEL}`,
    headers: ['User', 'Level', 'Requests', 'Input tokens', 'Cache read tokens', 'Cache write tokens', 'Output tokens', 'Total tokens', 'Last used'],
    rows: [
      ...shown.map((r) => [r.user_name ?? r.user_id, ROLE[r.user_role ?? ''] ?? (r.user_role ?? ''), r.requests, Number(r.input_tokens), Number(r.cache_read_tokens), Number(r.cache_write_tokens), Number(r.output_tokens), Number(r.total_tokens), new Date(r.last_used_at).toLocaleString('en-IN')]),
      ['TOTAL', '', totals.requests, totals.input, totals.cacheRead, totals.cacheWrite, totals.output, totals.total, ''],
    ],
    fileNameBase: `GST_Assistant_Tokens_${month === 'all' ? 'All' : month}`,
    columnWidths: [26, 14, 11, 15, 17, 17, 15, 15, 20],
  });

  if (loading) return <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>;

  return (
    <div className="space-y-3">
      <SectionCard
        title="GST Assistant"
        description={`The assistant on every staff screen (Ctrl J). Every answer is ${AI_MODEL_LABEL} on the Claude API, and every request's tokens are recorded below.`}
        actions={isAdmin ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check className="h-3.5 w-3.5" />Saved as you switch</span> : undefined}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <Label className="text-sm">Assistant on</Label>
              <p className="text-xs text-muted-foreground">Off hides it for everyone.</p>
            </div>
            <Switch checked={!!settings?.enabled} disabled={!isAdmin} onCheckedChange={(v) => void save({ enabled: v })} />
          </div>
          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <Label className="text-sm">May fill figures</Label>
              <p className="text-xs text-muted-foreground">Fills a screen's own fields after the user approves; the screen's Save stores them.</p>
            </div>
            <Switch checked={!!settings?.allow_fill} disabled={!isAdmin} onCheckedChange={(v) => void save({ allow_fill: v })} />
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          The firm's notes: {knowledge?.docs ? `${knowledge.docs} sections from main (commit ${knowledge.commit ?? 'unknown'}, loaded ${knowledge.loaded_at ? new Date(knowledge.loaded_at).toLocaleString('en-IN') : 'unknown'}).` : 'not loaded yet. They load on the next push to main once the repository secret SUPABASE_ACCESS_TOKEN is set.'} Screens are read from each deploy and from the live page.
          {!isAdmin && ' Only someone with the duty GST Assistant settings changes these switches.'}
        </p>
      </SectionCard>

      {shown.length > 0 && (
        <KpiStrip
          items={[
            { key: 'requests', label: 'Requests', value: fmt(totals.requests), hint: `${shown.length} user${shown.length === 1 ? '' : 's'} · ${month === 'all' ? 'all months' : monthLabel(month)}` },
            { key: 'total', label: 'Total tokens', value: fmt(totals.total), hint: 'input incl. cache read and write' },
            { key: 'output', label: 'Output tokens', value: fmt(totals.output), hint: totals.total ? `${((totals.output / totals.total) * 100).toFixed(1)}% of the total` : undefined },
            ...(isAdmin && shown[0] ? [{
              key: 'top', label: 'Most active', value: shown.reduce((m, r) => (r.requests > m.requests ? r : m), shown[0]).user_name ?? '—',
              hint: (() => { const t = shown.reduce((m, r) => (r.requests > m.requests ? r : m), shown[0]); return `${fmt(t.requests)} requests · last ${new Date(t.last_used_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`; })(),
            }] : []),
          ]}
        />
      )}

      <TableCard
        title={isAdmin ? 'Tokens by user' : 'My tokens'}
        description="Input includes cache reads and writes in the total."
        filters={(
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="h-9 w-40 text-sm" aria-label="Month"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All months</SelectItem>
              {months.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        actions={(
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 gap-1.5" disabled={!shown.length}>
                <Download className="h-3.5 w-3.5" /> Export <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="gap-2" onSelect={() => void renderReportToExcel(table())}><Download className="h-4 w-4" />Excel</DropdownMenuItem>
              <DropdownMenuItem className="gap-2" onSelect={() => void downloadReportPdf(table())}><FileText className="h-4 w-4" />PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        bodyClassName="px-0 pb-0"
      >
        <div className={`${WS_TABLE_WRAP} rounded-none border-x-0 border-b-0`}>
          <table className={`${WS_TABLE} min-w-[820px]`}>
            <thead>
              <tr>
                <th className={WS_TH}>User</th>
                <th className={`${WS_TH} text-right`}>Requests</th><th className={`${WS_TH} text-right`}>Input</th>
                <th className={`${WS_TH} text-right`}>Cache read</th><th className={`${WS_TH} text-right`}>Cache write</th>
                <th className={`${WS_TH} text-right`}>Output</th><th className={`${WS_TH} text-right`}>Total</th><th className={`${WS_TH} border-r-0`}>Last used</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td className={`${WS_TD} border-r-0`} colSpan={8}><span className="text-muted-foreground">No use recorded yet.</span></td></tr>}
              {shown.map((r) => (
                <tr key={r.user_id} className={WS_TR}>
                  <td className={WS_TD}>
                    <span className="block font-medium">{r.user_name ?? r.user_id}</span>
                    <span className="block text-xs text-muted-foreground">{ROLE[r.user_role ?? ''] ?? r.user_role}</span>
                  </td>
                  <td className={WS_TD_NUM}>{fmt(r.requests)}</td>
                  <td className={WS_TD_NUM}>{fmt(Number(r.input_tokens))}</td>
                  <td className={WS_TD_NUM}>{fmt(Number(r.cache_read_tokens))}</td>
                  <td className={WS_TD_NUM}>{fmt(Number(r.cache_write_tokens))}</td>
                  <td className={WS_TD_NUM}>{fmt(Number(r.output_tokens))}</td>
                  <td className={`${WS_TD_NUM} font-semibold`}>{fmt(Number(r.total_tokens))}</td>
                  <td className={`${WS_TD} whitespace-nowrap border-r-0 text-xs`}>{new Date(r.last_used_at).toLocaleString('en-IN')}</td>
                </tr>
              ))}
            </tbody>
            {shown.length > 0 && (
              <tfoot>
                <tr className={WS_TR_TOTAL}>
                  <td className={WS_TD}>Total · {shown.length} user{shown.length === 1 ? '' : 's'}</td>
                  <td className={WS_TD_NUM}>{fmt(totals.requests)}</td><td className={WS_TD_NUM}>{fmt(totals.input)}</td>
                  <td className={WS_TD_NUM}>{fmt(totals.cacheRead)}</td><td className={WS_TD_NUM}>{fmt(totals.cacheWrite)}</td>
                  <td className={WS_TD_NUM}>{fmt(totals.output)}</td><td className={WS_TD_NUM}>{fmt(totals.total)}</td><td className={`${WS_TD} border-r-0`} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </TableCard>
    </div>
  );
};

export default AssistantSettings;
