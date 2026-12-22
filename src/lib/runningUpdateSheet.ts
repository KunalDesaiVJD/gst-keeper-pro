// The GST update sheet's rows between the screen and the database (pure; the
// reads and writes are in gstRunningUpdateWrites.ts). Before 22 Dec 2026 a
// Save wrote every loaded row, so it put rows that others had changed since
// back to their old values. Now it writes only the rows and columns the
// person changed, each only while the row is as the sheet last read it, and
// what both changed is shown for a choice (editMerge.ts).
import { mergeRows, planRows, sameValue, type RowsMerge, type RowsPlan } from '@/lib/editMerge';

export interface SheetRow {
  id?: string;
  /** A new row's own key until the database gives it an id. */
  tempKey?: string;
  isNew?: boolean;
  client_id: string;
  client_name?: string;
  update_effect_month: string;
  update_in_return: string;
  update_type: string;
  update_instructions_by: string;
  instructions_by_employee_id: string;
  matter_brief: string;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
  interest: number;
  effect_month: string;
  remarks: string;
  remarks_checked: boolean;
  itc_section: string;
  itc_sr_no: string;
  updated_at?: string | null;
}

export const SHEET_FIELDS = [
  'client_id', 'update_effect_month', 'update_in_return', 'update_type', 'update_instructions_by', 'instructions_by_employee_id',
  'matter_brief', 'taxable_value', 'cgst', 'sgst', 'igst', 'interest', 'effect_month', 'remarks', 'itc_section', 'itc_sr_no',
] as const satisfies readonly (keyof SheetRow)[];
/** On screen only: the client's name goes with the client, the tick with the remarks. */
const SCREEN_FIELDS = [...SHEET_FIELDS, 'client_name', 'remarks_checked'] as const satisfies readonly (keyof SheetRow)[];

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A database row (with clients(name)) as the sheet holds it: no nulls. */
export function toSheetRow(d: Record<string, unknown>): SheetRow {
  const remarks = text(d.remarks);
  return {
    id: d.id as string,
    client_id: d.client_id as string,
    client_name: text((d.clients as { name?: string } | null | undefined)?.name),
    update_effect_month: text(d.update_effect_month),
    update_in_return: text(d.update_in_return),
    update_type: text(d.update_type),
    update_instructions_by: text(d.update_instructions_by),
    instructions_by_employee_id: text(d.instructions_by_employee_id),
    matter_brief: text(d.matter_brief),
    taxable_value: Number(d.taxable_value) || 0,
    cgst: Number(d.cgst) || 0,
    sgst: Number(d.sgst) || 0,
    igst: Number(d.igst) || 0,
    interest: Number(d.interest) || 0,
    effect_month: text(d.effect_month),
    remarks,
    remarks_checked: remarks.trim().length > 0,
    itc_section: text(d.itc_section),
    itc_sr_no: text(d.itc_sr_no),
    updated_at: (d.updated_at as string | null) ?? null,
  };
}

/** The columns of a row as the database takes them (the old name 'RCM' as RCM Liability). */
export function sheetColumns(r: SheetRow, fields: readonly (keyof SheetRow & string)[] = SHEET_FIELDS): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of fields) {
    if (k === 'update_type') out[k] = r.update_type === 'RCM' ? 'RCM Liability' : r.update_type;
    else if (k === 'instructions_by_employee_id' || k === 'itc_section' || k === 'itc_sr_no') out[k] = r[k] || null;
    else out[k] = r[k];
  }
  if (r.update_type === 'RCM') out.update_type = 'RCM Liability';
  return out;
}

export function mergeSheet(base: readonly SheetRow[], mine: readonly SheetRow[], theirs: readonly SheetRow[], open: ReadonlySet<string>): RowsMerge<SheetRow> {
  const m = mergeRows(base, mine, theirs, SCREEN_FIELDS, open);
  const conflicts = new Set([...m.conflicts].filter((k) => !k.endsWith(':client_name') && !k.endsWith(':remarks_checked')));
  // The tick follows the remarks it is about, unless the person is typing in them.
  const theirsById = new Map(theirs.map((r) => [r.id, r]));
  const baseById = new Map(base.map((r) => [r.id, r]));
  const rows = m.rows.map((r) => {
    const t = r.id ? theirsById.get(r.id) : undefined;
    const b = r.id ? baseById.get(r.id) : undefined;
    return t && b && !sameValue(t.remarks, b.remarks) && sameValue(r.remarks, t.remarks) ? { ...r, remarks_checked: t.remarks_checked } : r;
  });
  return { ...m, rows, conflicts };
}

export const planSheet = (base: readonly SheetRow[], rows: readonly SheetRow[]): RowsPlan<SheetRow> => planRows(base, rows, SHEET_FIELDS);

/** Whether the sheet shows anything not saved (a tick alone counts, as before). */
export function sheetUnsaved(base: readonly SheetRow[], rows: readonly SheetRow[]): boolean {
  const p = planRows(base, rows, SCREEN_FIELDS);
  return p.inserts.length + p.updates.length + p.deletes.length + goneRows(base, rows).length > 0;
}

/** Rows edited here that someone deleted: they wait for a choice. */
export function goneRows(base: readonly SheetRow[], rows: readonly SheetRow[]): SheetRow[] {
  const ids = new Set(base.map((b) => b.id));
  return rows.filter((r) => r.id && !ids.has(r.id));
}

export const FIELD_LABEL: Record<(typeof SHEET_FIELDS)[number], string> = {
  client_id: 'Client', update_effect_month: 'Update effect month', update_in_return: 'Update in', update_type: 'Correction type',
  update_instructions_by: 'Instructions by', instructions_by_employee_id: 'Instructions by', matter_brief: 'Matter brief',
  taxable_value: 'Taxable value', cgst: 'CGST', sgst: 'SGST', igst: 'IGST', interest: 'Interest', effect_month: 'Mistake month',
  remarks: 'Remarks', itc_section: 'ITC section', itc_sr_no: 'ITC Sr No.',
};

export const rowName = (r: SheetRow): string =>
  [r.client_name || 'A row', r.update_type, r.update_effect_month, r.matter_brief].filter(Boolean).join(', ').slice(0, 140);

/** The person's choice for one row: their typing (mine), or the saved values for everything both changed. */
export function takeTheirs(row: SheetRow, base: SheetRow, conflicts: ReadonlySet<string>): SheetRow {
  const next = { ...row } as Record<string, unknown>;
  const b = base as unknown as Record<string, unknown>;
  for (const k of SHEET_FIELDS) {
    if (!conflicts.has(`${row.id}:${k}`)) continue;
    next[k] = b[k];
    if (k === 'client_id') next.client_name = b.client_name;
    if (k === 'remarks') next.remarks_checked = b.remarks_checked;
  }
  return next as unknown as SheetRow;
}
