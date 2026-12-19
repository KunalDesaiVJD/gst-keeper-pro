// Loads a builder client's projects, their dated carpet areas and the client profile areas for
// the carpet-area Rule 42 / 43 working (builderCarpet.ts). Read-only.

import { supabase } from '@/integrations/supabase/client';
import type { BuilderCarpetData, CarpetAreaVersion, CarpetProject, CarpetScheme } from './builderCarpet';

type Row = Record<string, unknown>;
const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const SCHEMES: CarpetScheme[] = ['NEW_REP', 'TRANSITIONED_REP', 'OLD_RATES', 'RREP', 'COMMERCIAL'];

export async function loadBuilderCarpet(clientId: string): Promise<BuilderCarpetData> {
  const [proj, areas, units, versions, client] = await Promise.all([
    supabase.from('builder_projects' as never).select('id, name, status, itc_scheme').eq('client_id', clientId),
    supabase.from('builder_project_areas' as never).select('project_id, residential_sqm, commercial_sqm').eq('client_id', clientId),
    supabase.from('builder_units' as never).select('project_id, carpet_area_sqm, unit_type, status, builder_projects!inner(client_id)')
      .eq('sell_after_completion', true).eq('builder_projects.client_id', clientId),
    supabase.from('builder_project_area_versions' as never)
      .select('project_id, effective_from, residential_sqm, commercial_sqm, retained_commercial_sqm, reason').eq('client_id', clientId),
    supabase.from('clients').select('commercial_area, residential_area').eq('id', clientId).maybeSingle(),
  ]);
  for (const r of [proj, areas, units, versions, client]) if (r.error) throw r.error;
  const projRows = (proj.data ?? []) as Row[];
  const ids = new Set(projRows.map((p) => String(p.id)));
  const areaBy = new Map(((areas.data ?? []) as Row[]).map((a) => [String(a.project_id), a]));
  const kept = new Map<string, number>();
  for (const u of (units.data ?? []) as Row[]) {
    const pid = String(u.project_id);
    if (!ids.has(pid) || u.unit_type !== 'Commercial' || u.status === 'Cancelled') continue;
    kept.set(pid, (kept.get(pid) ?? 0) + n(u.carpet_area_sqm));
  }
  const verBy = new Map<string, CarpetAreaVersion[]>();
  for (const v of (versions.data ?? []) as Row[]) {
    const pid = String(v.project_id);
    const list = verBy.get(pid) ?? [];
    list.push({
      from: String(v.effective_from).slice(0, 10),
      residential: n(v.residential_sqm), commercial: n(v.commercial_sqm), retained: n(v.retained_commercial_sqm),
      reason: v.reason ? String(v.reason) : undefined,
    });
    verBy.set(pid, list);
  }
  const projects: CarpetProject[] = projRows.map((p) => {
    const id = String(p.id);
    const a = areaBy.get(id);
    const scheme = SCHEMES.includes(p.itc_scheme as CarpetScheme) ? (p.itc_scheme as CarpetScheme) : null;
    return {
      id, name: String(p.name ?? 'Project'), scheme, status: p.status ? String(p.status) : null,
      current: { residential: n(a?.residential_sqm), commercial: n(a?.commercial_sqm), retained: kept.get(id) ?? 0 },
      versions: verBy.get(id) ?? [],
    };
  });
  const c = (client.data ?? null) as Row | null;
  const profile = c ? { residential: n(c.residential_area), commercial: n(c.commercial_area) } : null;
  return { projects, profile };
}
