/**
 * Checks on a DRC-03 imported by uploading its copy (Payables › Record a set-off).
 *
 * A DRC-03 ARN is 15 characters: "AD", the 2-digit state code of the GSTIN,
 * the month it was generated (MMYY), a 6-digit serial and one check character,
 * e.g. AD240826035449R. The database (add_annual_return_setoff,
 * 20261218140000) refuses the same things; this gives the reason before Save.
 *
 *  - the ARN must have that shape and the client's state code;
 *  - the DRC-03 date must fall in the ARN's month or the month after (the portal
 *    dates a few DRC-03s in the next month; never earlier, never later);
 *  - an ARN differing only in its last character from a DRC-03 already on record
 *    for the client (synced, or used in a set-off) is that same DRC-03 mistyped:
 *    a serial is never issued twice in a state and month.
 */

export const DRC03_ARN_RE = /^AD\d{2}\d{4}\d{6}[0-9A-Z]$/;

const norm = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

/** "YYYY-MM" of the month the ARN was generated, or null. */
export function drc03ArnMonth(arn: string): string | null {
  const a = norm(arn);
  if (!DRC03_ARN_RE.test(a)) return null;
  const mm = Number(a.slice(4, 6));
  const yy = Number(a.slice(6, 8));
  if (mm < 1 || mm > 12) return null;
  return `${2000 + yy}-${String(mm).padStart(2, '0')}`;
}

const addMonth = (ym: string): string => {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

const monthLabel = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

/** Problems with an uploaded DRC-03's ARN and date; empty when it may be saved. */
export function drc03UploadProblems(
  arn: string,
  docDate: string,
  gstin: string,
  knownArns: Array<string | null | undefined>,
): string[] {
  const a = norm(arn);
  if (!a) return [];
  const out: string[] = [];
  if (!DRC03_ARN_RE.test(a) || !drc03ArnMonth(a)) {
    out.push(`${a} is not a DRC-03 ARN: it is 15 characters, "AD", the state code, the month (MMYY), six digits and one check character (e.g. AD240826035449R).`);
    return out;
  }
  const state = norm(gstin).slice(0, 2);
  if (/^\d{2}$/.test(state) && a.slice(2, 4) !== state) {
    out.push(`ARN ${a} is of state ${a.slice(2, 4)}; this client's GSTIN is of state ${state}. Check the ARN on the copy.`);
  }
  const month = drc03ArnMonth(a)!;
  if (docDate) {
    const d = docDate.slice(0, 7);
    if (d !== month && d !== addMonth(month)) {
      out.push(`ARN ${a} was generated in ${monthLabel(month)}, so the DRC-03 date cannot be ${docDate.split('-').reverse().join('-')}. Check the date and the ARN on the copy.`);
    }
  }
  const twin = knownArns.map(norm).find((k) => k && k !== a && k.length === 15 && k.slice(0, 14) === a.slice(0, 14));
  if (twin) {
    out.push(`ARN ${a} differs only in its last character from DRC-03 ${twin}, already on record for this client: it is the same DRC-03. Pick it under "Synced from the portal" (or use its ARN), so what it paid is not counted twice.`);
  }
  return out;
}
