import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { Loader2, Plus, Trash2 } from 'lucide-react';

/**
 * Dated carpet areas of a project for the Partial ITC carpet-area Rule 42 / 43 working
 * (builder_project_area_versions, 20261219210000). A version applies from its month until the
 * next one; months before the first version use the project's carpet from the unit master.
 * Versions are never edited: a change is a new version with a reason (or delete and add again).
 */

interface VersionRow {
  id: string;
  effective_from: string;
  residential_sqm: number;
  commercial_sqm: number;
  retained_commercial_sqm: number;
  reason: string;
  created_at: string;
}

const blank = { effective_from: '', residential_sqm: '', commercial_sqm: '', retained_commercial_sqm: '', reason: '' };

const BuilderCarpetVersions: React.FC<{ clientId: string; projectId: string; readOnly?: boolean }> = ({ clientId, projectId, readOnly }) => {
  const { can } = useAuth();
  const canEdit = !readOnly && can('manage_builder_projects', clientId);
  const [rows, setRows] = useState<VersionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(blank);

  // `quiet`: another person's change; a failed read is thrown so it is tried again.
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    const { data, error } = await supabase
      .from('builder_project_area_versions' as never)
      .select('id, effective_from, residential_sqm, commercial_sqm, retained_commercial_sqm, reason, created_at')
      .eq('project_id', projectId)
      .order('effective_from');
    if (quiet && error) throw error;
    if (error) toast.error('Could not load carpet versions: ' + error.message);
    setRows(((data || []) as unknown) as VersionRow[]);
    setLoading(false);
  }, [projectId]);
  useEffect(() => { void load(); }, [load]);
  useLiveChanges(['builder_project_area_versions'], { clientId }, () => load(true));

  const add = async () => {
    const res = parseFloat(form.residential_sqm) || 0;
    const com = parseFloat(form.commercial_sqm) || 0;
    const ret = parseFloat(form.retained_commercial_sqm) || 0;
    if (!form.effective_from) { toast.error('Give the month the areas apply from'); return; }
    if (res + com <= 0) { toast.error('Give the residential and commercial carpet'); return; }
    if (ret > com) { toast.error('Commercial kept for sale after completion cannot exceed the commercial carpet'); return; }
    if (form.reason.trim().length < 5) { toast.error('Give a reason (e.g. revised RERA plan)'); return; }
    setSaving(true);
    const { error } = await supabase.from('builder_project_area_versions' as never).insert({
      client_id: clientId,
      project_id: projectId,
      effective_from: `${form.effective_from}-01`,
      residential_sqm: res,
      commercial_sqm: com,
      retained_commercial_sqm: ret,
      reason: form.reason.trim(),
    } as never);
    setSaving(false);
    if (error) { toast.error('Could not save: ' + error.message); return; }
    setForm(blank);
    toast.success('Carpet areas saved from ' + form.effective_from);
    await load();
  };

  const remove = async (id: string) => {
    const { error } = await supabase.from('builder_project_area_versions' as never).delete().eq('id', id);
    if (error) { toast.error('Could not delete: ' + error.message); return; }
    await load();
  };

  return (
    <div className="rounded-md border p-3 space-y-2">
      <div>
        <p className="text-sm font-medium">Carpet areas by date (Rule 42 / 43, Partial ITC)</p>
        <p className="text-xs text-muted-foreground">
          Each version applies from its month until the next. Before the first, the unit master's carpet is used.
          Commercial kept for sale after completion counts in the exempt carpet (E) under Rule 42(1).
        </p>
      </div>
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">No dated versions yet.</p>
      ) : (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-1">From</th><th className="text-right">Residential</th><th className="text-right">Commercial</th>
              <th className="text-right">Kept after CC</th><th className="pl-3">Reason</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t">
                <td className="py-1">{r.effective_from.slice(0, 7)}</td>
                <td className="text-right tabular-nums">{Number(r.residential_sqm).toFixed(2)}</td>
                <td className="text-right tabular-nums">{Number(r.commercial_sqm).toFixed(2)}</td>
                <td className="text-right tabular-nums">{Number(r.retained_commercial_sqm).toFixed(2)}</td>
                <td className="pl-3">{r.reason}</td>
                <td className="text-right">
                  {canEdit && (
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => void remove(r.id)} title="Delete this version">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canEdit && (
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end">
          <div><Label className="text-xs">From month</Label><Input type="month" value={form.effective_from} onChange={(e) => setForm({ ...form, effective_from: e.target.value })} /></div>
          <div><Label className="text-xs">Residential (sq m)</Label><Input inputMode="decimal" value={form.residential_sqm} onChange={(e) => setForm({ ...form, residential_sqm: e.target.value })} /></div>
          <div><Label className="text-xs">Commercial (sq m)</Label><Input inputMode="decimal" value={form.commercial_sqm} onChange={(e) => setForm({ ...form, commercial_sqm: e.target.value })} /></div>
          <div><Label className="text-xs">Kept after CC (sq m)</Label><Input inputMode="decimal" value={form.retained_commercial_sqm} onChange={(e) => setForm({ ...form, retained_commercial_sqm: e.target.value })} /></div>
          <div><Label className="text-xs">Reason</Label><Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></div>
          <Button size="sm" onClick={() => void add()} disabled={saving}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Add
          </Button>
        </div>
      )}
    </div>
  );
};

export default BuilderCarpetVersions;
