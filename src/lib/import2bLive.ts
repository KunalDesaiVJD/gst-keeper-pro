// Import 2B read again behind what the user is doing (docs/LIVE_UPDATES.md,
// docs/2B_RECONCILIATION_FLOW.md §15): what happens to a treatment picked but
// not saved, and to a books row being typed in, when another person changed
// the same row meanwhile. The saves keep their own guards
// (src/lib/import2bGuardedSaves.ts); these only decide what the page shows.
// Pure, checked by scripts/verify-edit-merge.mjs.
import { sameBookRow } from '@/lib/import2bGuardedSaves';

interface DocLite { id: string; itc_action: string | null }

/**
 * The staged picks that need a choice before Save: the document was given
 * another treatment, or evidences another reclaim, since the user picked.
 * Save is guarded by the treatment the page shows, so without the choice a
 * refresh would let it replace the other person's. `gone`: staged, but no
 * longer in the month.
 */
export function stagedDocConflicts(o: {
  shown: readonly DocLite[]; read: readonly DocLite[]; staged: Readonly<Record<string, string>>; open: ReadonlySet<string>;
}): { open: Set<string>; gone: string[] } {
  const was = new Map(o.shown.map((d) => [d.id, d]));
  const now = new Map(o.read.map((d) => [d.id, d]));
  const open = new Set<string>();
  const gone: string[] = [];
  for (const [id, pick] of Object.entries(o.staged)) {
    const n = now.get(id);
    const w = was.get(id);
    if (!n) { if (w) gone.push(id); continue; }
    if (n.itc_action !== pick && (o.open.has(id) || (w && w.itc_action !== n.itc_action))) open.add(id);
  }
  return { open, gone };
}

/** Staged documents whose recorded reclaim (the entry they evidence) is no longer the one shown. */
export function stagedEvidenceChanged(
  before: ReadonlyMap<string, { id: string }>, now: ReadonlyMap<string, { id: string }>, staged: Readonly<Record<string, string>>,
): string[] {
  return Object.keys(staged).filter((id) => (before.get(id)?.id ?? null) !== (now.get(id)?.id ?? null));
}

/**
 * The books rows as read, with the rows being typed in (or being saved) kept
 * as they are, together with the copy their save is guarded by: it then goes
 * through only while nobody else changed the row, and otherwise says so.
 */
export function mergeBooks<T extends { id: string }>(o: {
  shown: readonly T[]; loaded: ReadonlyMap<string, T>; read: readonly T[]; saving: (id: string) => boolean;
}): { rows: T[]; loaded: Map<string, T> } {
  const here = new Map(o.shown.map((r) => [r.id, r]));
  const inHand = (r: T) => {
    const base = o.loaded.get(r.id);
    return !!base && (o.saving(r.id) || !sameBookRow(r, base));
  };
  const rows: T[] = [];
  const loaded = new Map<string, T>();
  const seen = new Set<string>();
  for (const r of o.read) {
    const s = here.get(r.id);
    seen.add(r.id);
    const keep = !!s && inHand(s);
    rows.push(keep ? s : r);
    loaded.set(r.id, keep ? o.loaded.get(r.id) as T : r);
  }
  // Deleted elsewhere while typed in here: kept, and its save says it is gone.
  for (const s of o.shown) if (!seen.has(s.id) && inHand(s)) { rows.push(s); loaded.set(s.id, o.loaded.get(s.id) as T); }
  return { rows, loaded };
}
