// Which pointers of the portal bridge (portalBridge.ts) say something about this working (§71).
//
// A pointer explains why two figures may differ. Where the figures it explains agree, or nothing is payable for it,
// it only fills the screen, so it is left out there and on the B7 paper. Portal data's own pointers always stand,
// and so does every pointer that asks for a check (a GSTR-1A filed, an earlier year's invoice).
import type { DiffLine, Workings } from './engine';
import type { BridgeFinding } from './portalBridge';

/** The line's difference is above the tolerance on any head it counts. */
const differs = (d: DiffLine, tol: number): boolean =>
  (d.hasTaxable && Math.abs(d.diff.t) > tol) || (d.hasTax && [d.diff.i, d.diff.c, d.diff.s, d.diff.x].some((v) => Math.abs(v) > tol));

export function relevantFindings(findings: BridgeFinding[], w: Pick<Workings, 'diffs' | 'tolerance' | 'payables' | 'g9'>): BridgeFinding[] {
  const tol = Math.max(w.tolerance, 0.005);
  const any = (test: (d: DiffLine) => boolean) => w.diffs.some((d) => test(d) && differs(d, tol));
  const applies = (f: BridgeFinding): boolean => {
    if (f.id.startsWith('row.t4.')) return any((d) => d.step === 'outward');
    if (f.id.startsWith('row.t5.')) return any((d) => d.key.startsWith('g9.t5.'));
    switch (f.id) {
      // The year's short tax is a matter for Payables only when output tax is payable.
      case 'months.payables': { const p = w.payables.output.payable; return p.i + p.c + p.s + p.x > tol; }
      case 'gstr9.t9': return any((d) => d.key === 'g9.4n9');
      case 'itc.8a': { const d = w.g9.t8.D; return [d.i, d.c, d.s, d.x].some((v) => Math.abs(v) > tol); }
      case 'rcm.src': return any((d) => d.step === 'rcm');
      default: return true;
    }
  };
  return findings.filter(applies);
}
