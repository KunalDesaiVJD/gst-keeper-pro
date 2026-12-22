/** Whether two JSON values hold the same, whatever the order of their keys (the database keeps its own order). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => sameJson(v, (b as unknown[])[i]));
  const A = a as Record<string, unknown>;
  const B = b as Record<string, unknown>;
  return [...new Set([...Object.keys(A), ...Object.keys(B)])].every((k) => sameJson(A[k], B[k]));
}
