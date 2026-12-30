import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { newId } from '@/lib/gstr9/defaults';
import { hsnFillPlan, hsnPortalMeta, hsnPullNewer, readPortalHsn } from '@/lib/gstr9/portalHsn';
import type { HsnKey, PortalHsnRead } from '@/lib/gstr9/portalHsn';
import type { AsFiledReturn } from '@/lib/gstr9/store';
import { useWorkspace } from '../WorkspaceContext';

const TABLE_NO: Record<HsnKey, string> = { t17: '17', t18: '18' };

/**
 * Saves the portal's auto-populated HSN summary (GSTR-9 Tables 17 / 18, pulled with the
 * system-computed figures) into the working (portalHsn.ts). `fromPull` writes a table by itself
 * only while it is empty or still holds an earlier pull's rows untouched; `replace` is the
 * person's own choice to take the portal's rows over what the table holds. Both are ordinary
 * saves of the working, so every figure is in the change log as any edit is.
 */
export function usePortalHsn() {
  const { docs, update, readOnly, canEditHsn } = useWorkspace();
  const docsRef = useRef(docs);
  useEffect(() => { docsRef.current = docs; }, [docs]);

  const write = useCallback(
    (reads: Array<{ key: HsnKey; read: PortalHsnRead }>, pulledAt: string | null, action: string) => {
      const at = new Date().toISOString();
      update('gstr9', (d) => {
        const next = { ...d, hsnPortal: { ...(d.hsnPortal ?? {}) } };
        for (const { key, read } of reads) {
          next[key] = read.rows;
          next.hsnPortal[key] = hsnPortalMeta(read, pulledAt, at);
        }
        return next;
      }, { action });
    },
    [update],
  );

  /** After a pull lands (or the page finds a pull newer than the table): fill what may be filled; say what was left. */
  const fromPull = useCallback(
    (row: AsFiledReturn | null, opts: { quiet?: boolean } = {}) => {
      // Never by itself on a signed-off working, even for a holder of Edit HSN after sign-off: there only Replace writes.
      if (!row || readOnly) return;
      const g9 = docsRef.current.gstr9;
      const fill: Array<{ key: HsnKey; read: PortalHsnRead }> = [];
      const left: string[] = [];
      const notRead: string[] = [];
      for (const key of ['t17', 't18'] as HsnKey[]) {
        if (!hsnPullNewer(row.updatedAt, g9.hsnPortal?.[key])) continue;
        const read = readPortalHsn(row.summary, key, newId);
        if (!read.read) { notRead.push(TABLE_NO[key]); continue; }
        const plan = hsnFillPlan(g9[key] ?? [], read);
        if (plan.kind === 'fill' || plan.kind === 'same') fill.push({ key, read });
        else if (plan.kind === 'offer') left.push(`Table ${TABLE_NO[key]} (${read.rows.length} portal row${read.rows.length === 1 ? '' : 's'})`);
      }
      if (fill.length) {
        write(fill, row.updatedAt, `Saved the portal's HSN summary into Table${fill.length > 1 ? 's' : ''} ${fill.map((f) => TABLE_NO[f.key]).join(' and ')}`);
        const n = fill.reduce((a, f) => a + f.read.rows.length, 0);
        if (n && !opts.quiet) toast.success(`HSN summary from the portal saved: ${fill.map((f) => `Table ${TABLE_NO[f.key]} ${f.read.rows.length} row${f.read.rows.length === 1 ? '' : 's'}`).join(', ')}. The rows stay editable on the GSTR-9 step.`);
      }
      if (left.length && !opts.quiet) {
        toast.info(`${left.join(' and ')}: the table already holds rows typed, imported or edited here, so they were kept. Use "Replace with portal HSN" on the GSTR-9 step to take the portal's rows.`, { duration: 12000 });
      }
      if (notRead.length && !opts.quiet) {
        toast.warning(`The HSN summary (Table ${notRead.join(' / ')}) did not come with this pull. Update the GST Keeper Helper, then pull again, or use Import template on the GSTR-9 step.`, { duration: 12000 });
      }
    },
    [readOnly, write],
  );

  const replace = useCallback(
    (row: AsFiledReturn, key: HsnKey) => {
      if (!canEditHsn) return;
      const read = readPortalHsn(row.summary, key, newId);
      if (!read.read) return;
      write([{ key, read }], row.updatedAt, `Replaced Table ${TABLE_NO[key]} with the portal's HSN summary`);
      toast.success(`Table ${TABLE_NO[key]}: ${read.rows.length} row${read.rows.length === 1 ? '' : 's'} from the portal.`);
    },
    [canEditHsn, write],
  );

  return { fromPull, replace };
}
