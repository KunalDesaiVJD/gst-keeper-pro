import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBuilderEmbedded, useOpenBuilderProject } from '@/contexts/BuilderWorkspaceContext';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { BuilderSectionHeader } from '@/components/builder/BuilderSectionHeader';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { ContextBar, KpiStrip, TableCard, type KpiItem } from '@/components/page';
import { WS_BTN, WS_CONTROL, WS_FILTER_LABEL, WS_PAGE, WS_TABLE_WRAP } from '@/components/workspace/theme';
import { B_TABLE, B_TD, B_TD_NUM, B_TH, B_TH_NUM, B_TR, B_TR_HEAD } from '@/components/builder/theme';
import { cn } from '@/lib/utils';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { Building, Plus, Loader2, ChevronRight, Pencil, Settings2 } from 'lucide-react';
import { RREP_COMMERCIAL_THRESHOLD, formatPct, formatSqM, testRrep } from '@/utils/builderRates';
import BuilderProjectSettingsDialog, {
  type BuilderProjectFormRow,
} from '@/components/builder/BuilderProjectSettingsDialog';
import { useDevice } from '@/lib/device';
import { useLiveChanges } from '@/lib/live/useLive';
import { useReadChange } from '@/lib/liveForm';
import { BuilderProjectsPhone } from '@/components/phone/views/builder/BuilderPhoneProjects';

type ProjectRow = BuilderProjectFormRow;

interface AreaRow {
  project_id: string;
  residential_sqm: number;
  commercial_sqm: number;
  unit_count: number;
}

/**
 * Projects for the selected builder client, each showing its live 15% test.
 *
 * The RREP result is the project's most consequential fact: it decides whether
 * commercial units are taxed at 7.5% with no credit or at 18% with proportionate
 * credit, so it is surfaced on the list rather than buried in the detail page.
 */
const BuilderProjectsPageDesktop: React.FC = () => {
  const navigate = useNavigate();
  const openProject = useOpenBuilderProject();
  const embedded = useBuilderEmbedded();
  const { canManageBuilderProjects } = useAuth();
  const { selectedClientId, setSelectedClientId } = useClient();

  const [clients, setClients] = useState<{ id: string; name: string; gstin: string | null }[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [areas, setAreas] = useState<Record<string, AreaRow>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectRow | null>(null);
  const [search, setSearch] = useState('');

  const readOnly = !canManageBuilderProjects();

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from('clients')
        .select('id, name, gstin')
        .eq('regular_sub_type', 'Builder')
        .order('name');
      setClients((data || []) as { id: string; name: string; gstin: string | null }[]);
    })();
  }, []);

  const loadSeq = useRef(0);
  const isNew = useReadChange();
  // `quiet`: another person's change. No spinner; a failed read is thrown so it is tried again.
  const load = useCallback(async (clientId: string, quiet = false) => {
    const seq = ++loadSeq.current;
    if (!quiet) setIsLoading(true);
    try {
      const [{ data: proj, error }, { data: area, error: aErr }] = await Promise.all([
        supabase.from('builder_projects').select('*').eq('client_id', clientId).order('name'),
        supabase.from('builder_project_areas').select('*').eq('client_id', clientId),
      ]);
      if (error) throw error;
      if (quiet && aErr) throw aErr;
      if (seq !== loadSeq.current) return;
      if (!isNew([clientId, proj, area]) && quiet) return;
      setProjects((proj || []) as unknown as ProjectRow[]);
      const map: Record<string, AreaRow> = {};
      ((area || []) as unknown as AreaRow[]).forEach((a) => { map[a.project_id] = a; });
      setAreas(map);
    } catch (e) {
      if (quiet) throw e;
      toast.error(`Could not load projects: ${(e as Error).message}`);
    } finally {
      if (seq === loadSeq.current) setIsLoading(false);
    }
  }, [isNew]);

  useEffect(() => {
    if (selectedClientId) void load(selectedClientId);
    else { loadSeq.current++; setProjects([]); setAreas({}); }
  }, [selectedClientId, load]);
  useLiveChanges(['builder_projects', 'builder_units', 'builder_project_area_versions'], { clientId: selectedClientId || undefined, enabled: !!selectedClientId, minGapMs: 4000 },
    () => load(selectedClientId, true));

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (p: ProjectRow) => {
    setEditing(p);
    setDialogOpen(true);
  };

  const stats = projects.reduce(
    (acc, p) => {
      const a = areas[p.id];
      const rrep = testRrep(a?.residential_sqm || 0, a?.commercial_sqm || 0);
      acc.units += a?.unit_count ?? 0;
      if (rrep.isIndeterminate) acc.noArea += 1;
      else if (rrep.isRrep) acc.rrep += 1;
      else acc.rep += 1;
      return acc;
    },
    { units: 0, rrep: 0, rep: 0, noArea: 0 },
  );

  const q = search.trim().toLowerCase();
  const shown = q
    ? projects.filter((p) => [p.name, p.city, p.rera_number].some((v) => (v || '').toLowerCase().includes(q)))
    : projects;
  const activeClient = clients.find((c) => c.id === selectedClientId);

  const tiles: KpiItem[] = [
    { key: 'projects', label: 'Projects', value: projects.length },
    { key: 'units', label: 'Units', value: stats.units },
    { key: 'rrep', label: 'RREP', value: stats.rrep, hint: `Commercial at or under ${formatPct(RREP_COMMERCIAL_THRESHOLD)}`, tone: stats.rrep ? 'ok' : 'neutral' },
    {
      key: 'rep',
      label: 'REP (other than RREP)',
      value: stats.rep,
      hint: stats.noArea ? `${stats.noArea} with no area yet` : `Commercial over ${formatPct(RREP_COMMERCIAL_THRESHOLD)}`,
      tone: stats.rep ? 'warn' : 'neutral',
    },
  ];

  return (
    <div className={WS_PAGE}>
      <BuilderSectionHeader
        compact
        embedded={embedded}
        title="Builder Projects"
        subtitle="RERA projects, their commercial mix, and the 15% RREP test"
        icon={<Building />}
        actions={
          <>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => navigate('/builder-setup')} hidden={embedded}>
              <Settings2 className="h-3.5 w-3.5" /> Client setup
            </Button>
            {selectedClientId && !readOnly && (
              <Button size="sm" className={WS_BTN} onClick={openCreate}>
                <Plus className="h-3.5 w-3.5" /> New project
              </Button>
            )}
          </>
        }
      />

      {!embedded && (
        <ContextBar
          pickers={(
            <label className="w-full min-w-0 space-y-0.5 sm:w-72">
              <span className={WS_FILTER_LABEL}>Builder client</span>
              <SearchableSelect
                options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin || undefined }))}
                value={selectedClientId || ''}
                onValueChange={setSelectedClientId}
                placeholder="Search builder client..."
                searchPlaceholder="Type to search..."
                emptyText="No builder clients found."
                className={WS_CONTROL}
              />
            </label>
          )}
          chips={activeClient?.gstin ? (
            <span className="rounded-full border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground sm:mt-4">{activeClient.gstin}</span>
          ) : undefined}
        />
      )}

      {isLoading && (
        <section className="flex items-center gap-2 rounded-xl border bg-card px-4 py-6 text-sm text-muted-foreground shadow-sm">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading projects…
        </section>
      )}

      {selectedClientId && !isLoading && projects.length > 0 && <KpiStrip items={tiles} />}

      {selectedClientId && !isLoading && (
        <TableCard
          title="Projects"
          count={projects.length}
          description={(
            <>
              RREP while commercial carpet stays at or under {formatPct(RREP_COMMERCIAL_THRESHOLD)} of the total.
              Over it, commercial units move from 7.5% with no credit to 18% with proportionate credit.
            </>
          )}
          search={projects.length > 0 ? { value: search, onChange: setSearch, placeholder: 'Project, city or RERA number', width: 260 } : undefined}
          bodyClassName="px-0 pb-0"
        >
          {projects.length === 0 ? (
            <div className="border-t py-6 text-center text-sm text-muted-foreground">
              <Building className="mx-auto mb-2 h-6 w-6 opacity-40" />
              No projects yet for this client.
            </div>
          ) : shown.length === 0 ? (
            <div className="border-t py-6 text-center text-sm text-muted-foreground">No project matches the search.</div>
          ) : (
            <Table className={B_TABLE} containerClassName={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
              <TableHeader>
                <TableRow className={B_TR_HEAD}>
                  <TableHead className={cn(B_TH, 'sticky left-0 z-20 bg-muted')}>Project</TableHead>
                  <TableHead className={B_TH}>RERA no.</TableHead>
                  <TableHead className={B_TH_NUM}>Units</TableHead>
                  <TableHead className={B_TH_NUM}>Residential</TableHead>
                  <TableHead className={B_TH_NUM}>Commercial</TableHead>
                  <TableHead className={B_TH_NUM}>Commercial %</TableHead>
                  <TableHead className={B_TH}>Classification</TableHead>
                  <TableHead className={B_TH}>Affordable limit</TableHead>
                  <TableHead className={B_TH}>Status</TableHead>
                  <TableHead className={cn(B_TH, 'w-16')} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((p) => {
                  const a = areas[p.id];
                  const rrep = testRrep(a?.residential_sqm || 0, a?.commercial_sqm || 0);
                  return (
                    <TableRow key={p.id} className={cn(B_TR, 'cursor-pointer')} onClick={() => openProject(p.id)}>
                      <TableCell className={cn(B_TD, 'sticky left-0 z-10 bg-card font-medium')}>
                        {p.name}
                        {p.city && <span className="block text-[11px] font-normal text-muted-foreground">{p.city}</span>}
                      </TableCell>
                      <TableCell className={cn(B_TD, 'font-mono text-xs text-muted-foreground')}>{p.rera_number || '—'}</TableCell>
                      <TableCell className={B_TD_NUM}>{a?.unit_count ?? 0}</TableCell>
                      <TableCell className={B_TD_NUM}>{formatSqM(rrep.residentialSqM)}</TableCell>
                      <TableCell className={B_TD_NUM}>{formatSqM(rrep.commercialSqM)}</TableCell>
                      <TableCell className={cn(B_TD_NUM, 'font-medium', !rrep.isIndeterminate && !rrep.isRrep && 'text-warning-strong')}>
                        {rrep.isIndeterminate ? '—' : formatPct(rrep.commercialShare)}
                      </TableCell>
                      <TableCell className={B_TD}>
                        {rrep.isIndeterminate ? (
                          <Badge variant="outline" className="text-[10px] font-medium">No area yet</Badge>
                        ) : rrep.isRrep ? (
                          <Badge variant="success" className="text-[10px] font-medium">RREP</Badge>
                        ) : (
                          <Badge variant="warning" className="text-[10px] font-medium">
                            REP (other than RREP)
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className={B_TD}>{p.is_metro ? '60 sq m' : '90 sq m'}</TableCell>
                      <TableCell className={B_TD}>
                        <Badge variant={p.status === 'Active' ? 'info' : 'outline'} className="text-[10px] font-medium">{p.status}</Badge>
                      </TableCell>
                      <TableCell className={cn(B_TD, 'py-0.5')}>
                        <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                          {!readOnly && (
                            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(p)} aria-label={`Edit ${p.name}`} title="Edit project">
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openProject(p.id)} aria-label={`Open ${p.name}`} title="Open project">
                            <ChevronRight className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </TableCard>
      )}

      <BuilderProjectSettingsDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        clientId={selectedClientId || ''}
        project={editing}
        readOnly={readOnly}
        onSaved={() => selectedClientId && load(selectedClientId)}
      />
    </div>
  );
};

/** Below 768 px the phone view (phone app, phase 4); the desktop page otherwise. */
const BuilderProjectsPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  return isPhoneLayout ? <BuilderProjectsPhone /> : <BuilderProjectsPageDesktop />;
};

export default BuilderProjectsPage;
