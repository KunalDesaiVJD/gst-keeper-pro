// The total income an uploaded profit and loss account or audit report prints, to offer beside the question (docs/GSTR9_9C_WORKINGS.md §85).
// Pure. Only a line that says "Total income / revenue" counts; the first figure on it is the year's own column. Never used without a person's yes.
import type { PaperPart } from '../papers/papers';

export interface AuditedFound { paper: string; where: string; label: string; amount: number; /** Set when the paper is not in rupees; the amount is multiplied out. */ unit: string | null }

const UNITS: Record<string, number> = { hundred: 100, thousand: 1e3, lakh: 1e5, lac: 1e5, million: 1e6, crore: 1e7 };
const LINE = /^(?:\(?[ivx\d]{1,5}[.)]?\s+)?(total\s+(?:income|revenue)(?:\s+from operations)?)(?![\s-]*tax\b)\b(.*)$/i;
const FIGURE = /\d[\d,]*(?:\.\d+)?/g;

export function auditedFrom(paper: string, parts: PaperPart[]): AuditedFound[] {
  const out: AuditedFound[] = [];
  let unit: string | null = null;
  for (const part of parts) {
    const lines = part.rows ? part.rows.map((r) => r.filter((c) => c !== null && c !== '').map((c) => (typeof c === 'number' ? c.toFixed(2) : c)).join(' ')) : (part.text ?? '').split(/\n/);
    unit = /(?:in|₹|rs\.?|rupees)\s*(?:in\s+)?'?(hundred|thousand|lakh|lac|million|crore)s?\b/i.exec(lines.join('\n'))?.[1].toLowerCase() ?? unit;
    for (const raw of lines) {
      const m = LINE.exec(raw.trim());
      // "(I + II)" and a note number are not the figure.
      const n = m && (m[2].replace(/\([^)]*[+&][^)]*\)/g, ' ').match(FIGURE) ?? []).filter((x) => !unit || /[,.]/.test(x)).map((x) => Number(x.replace(/,/g, ''))).find((x) => x >= (unit ? 1 : 1000));
      if (m && n) out.push({ paper, where: part.title, label: m[1], amount: Math.round(n * (unit ? UNITS[unit] : 1) * 100) / 100, unit: unit && `${unit}s` });
    }
  }
  return out.slice(0, 3);
}
