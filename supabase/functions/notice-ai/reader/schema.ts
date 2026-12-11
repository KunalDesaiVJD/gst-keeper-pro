// Ported from agent/src/read/schema.ts for the notice-ai Edge Function (Deno);
// keep the two in step, except the schema itself (flat since 1.9.0, see
// buildSchema). The Edge copy also asks for each issue's paragraph
// text (issues[].text), which the assistant learns from.
// What the notice reader asks the Claude API to return, as a JSON schema for
// structured outputs (output_config.format), built once. The API limits union
// types (anyOf, ["string","null"]) to 16 a request, so nothing here is
// nullable: a value the notice does not state comes back as "" / 0 / page 0,
// and coerceReading() below turns that into "absent". No min/max/length
// constraints (structured outputs do not support them); limits such as the
// 200-character quote are in the instructions and checked in code.

export interface FieldOut {
  value: string;
  page: number;
  quote: string;
}
export interface HeadOut {
  tax: number;
  interest: number;
  penalty: number;
  fee: number;
  others: number;
}
export interface HeadsOut {
  igst: HeadOut;
  cgst: HeadOut;
  sgst: HeadOut;
  cess: HeadOut;
}
export interface DemandOut extends HeadsOut {
  stated: boolean;
  page: number;
  quote: string;
}
export interface IssueOut {
  issue_code: string;
  title: string;
  detail: string;
  period_from: string;
  period_to: string;
  demand: HeadsOut;
  amount: number;
  page: number;
  para: string;
  quote: string;
  text: string;
}

export const FIELD_KEYS = [
  'gstin', 'form_code', 'reference_number', 'din', 'issue_date', 'section_of_law', 'financial_year',
  'period_from', 'period_to', 'due_date', 'hearing_date', 'hearing_time', 'hearing_venue', 'officer',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export type ReadingOut = Record<FieldKey, FieldOut> & {
  demand: DemandOut;
  issues: IssueOut[];
  documents_asked: string[];
  summary: string;
};

export const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
export type Head = (typeof HEADS)[number];
export const COMPONENTS = ['tax', 'interest', 'penalty', 'fee', 'others'] as const;
export type Component = (typeof COMPONENTS)[number];

const FIELD_HINTS: Record<FieldKey, string> = {
  gstin: 'GSTIN of the taxpayer the notice is addressed to',
  form_code: 'Form of the notice as printed, e.g. FORM GST DRC-01',
  reference_number: 'Reference number of the notice as printed',
  din: 'Document Identification Number (DIN) as printed',
  issue_date: 'Date of the notice, YYYY-MM-DD',
  section_of_law: 'Section of the Act the notice is issued under, as printed',
  financial_year: 'Financial year as printed',
  period_from: 'First day of the tax period covered, YYYY-MM-DD',
  period_to: 'Last day of the tax period covered, YYYY-MM-DD',
  due_date: 'Last date to reply or pay, YYYY-MM-DD',
  hearing_date: 'Date of the personal hearing, YYYY-MM-DD',
  hearing_time: 'Time of the personal hearing as printed',
  hearing_venue: 'Place of the personal hearing as printed',
  officer: 'Name and designation of the issuing officer as printed',
};

// The schema the API compiles into a grammar. Since 27 November 2026 the API
// refused the first shape (fourteen field objects, and the demand and every
// issue as four taxes of five numbers each: 122 properties, 57 numbers) with
// 400 "The compiled grammar is too large", so every notice read on the API
// failed. The shape is now flat and repetitive: the fields one list of
// {key, value, page, quote}, the amounts one list of {head, component, amount}
// lines (non-zero amounts only), no enums, no unions. coerceReading() turns it
// back into the ReadingOut the checks and notice_read_finish have always had.
// SCHEMA_BUDGET is what the test holds it to.
export const SCHEMA_BUDGET = { properties: 40, numbers: 8, depth: 5, unions: 0 } as const;

const S = { type: 'string' } as const;
const INT = { type: 'integer' } as const;
const NUM = { type: 'number' } as const;

function strictObject(properties: Record<string, unknown>, description?: string) {
  return {
    type: 'object',
    ...(description ? { description } : {}),
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}

function amountLines(description: string) {
  return {
    type: 'array',
    description,
    items: strictObject({ head: S, component: S, amount: NUM }),
  };
}

function buildSchema(): Record<string, unknown> {
  return strictObject({
    fields: {
      type: 'array',
      description: `One entry per field the notice states; key one of: ${FIELD_KEYS.join(', ')}`,
      items: strictObject({ key: S, value: S, page: INT, quote: S }),
    },
    demand: strictObject({
      stated: { type: 'boolean' },
      lines: amountLines('The total demand: one line per non-zero amount; head igst, cgst, sgst or cess; component tax, interest, penalty, fee or others'),
      page: INT,
      quote: S,
    }, 'Total demand in the notice, in rupees'),
    issues: {
      type: 'array',
      items: strictObject({
        issue_code: S,
        title: S,
        detail: S,
        period_from: S,
        period_to: S,
        lines: amountLines('This issue\'s non-zero amounts, as for the demand'),
        amount: NUM,
        page: INT,
        para: S,
        quote: S,
        text: S,
      }),
    },
    documents_asked: { type: 'array', items: S },
    summary: S,
  });
}

export const OUTPUT_SCHEMA: Record<string, unknown> = buildSchema();

/** The size of a schema as the grammar sees it: properties, numeric leaves, nesting. */
export function schemaSize(schema: unknown): { properties: number; numbers: number; depth: number; unions: number } {
  const out = { properties: 0, numbers: 0, depth: 0, unions: 0 };
  const walk = (n: unknown, d: number) => {
    if (!n || typeof n !== 'object') return;
    const o = n as Record<string, unknown>;
    if (o.type === 'object') out.depth = Math.max(out.depth, d);
    if (Array.isArray(o.type) || o.anyOf || o.oneOf || o.enum || o.pattern) out.unions++;
    if (o.type === 'number' || o.type === 'integer') out.numbers++;
    for (const v of Object.values((o.properties ?? {}) as Record<string, unknown>)) { out.properties++; walk(v, d + 1); }
    if (o.items) walk(o.items, d + 1);
  };
  walk(schema, 1);
  return out;
}

// ── Reading the model's JSON defensively ───────────────────────────────────
// Structured outputs guarantee the shape on a normal stop; this still turns
// anything missing or mistyped into "absent" rather than throwing, so one odd
// value never loses the rest of a reading.
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const num = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.replace(/,/g, '')))) return Number(v.replace(/,/g, ''));
  return 0;
};
const int = (v: unknown): number => {
  const n = num(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function coerceField(v: unknown): FieldOut {
  const o = obj(v);
  return { value: str(o.value).trim(), page: int(o.page), quote: str(o.quote) };
}
const EMPTY_FIELD: FieldOut = { value: '', page: 0, quote: '' };
const zeroHeads = (): HeadsOut => coerceHeads({});

export function coerceHeads(v: unknown): HeadsOut {
  const o = obj(v);
  const out = {} as HeadsOut;
  for (const h of HEADS) {
    const x = obj(o[h]);
    out[h] = { tax: num(x.tax), interest: num(x.interest), penalty: num(x.penalty), fee: num(x.fee), others: num(x.others) };
  }
  return out;
}

const HEAD_ALIASES: Record<string, Head> = { igst: 'igst', cgst: 'cgst', sgst: 'sgst', utgst: 'sgst', cess: 'cess' };
const COMPONENT_ALIASES: Record<string, Component> = {
  tax: 'tax', interest: 'interest', penalty: 'penalty', fee: 'fee', fees: 'fee', late_fee: 'fee', others: 'others', other: 'others',
};

/** Amount lines ({head, component, amount}) added up into the heads; a line naming no known tax or component counts under others of its tax, or is dropped. */
export function headsFromLines(v: unknown): HeadsOut {
  const out = zeroHeads();
  for (const l of Array.isArray(v) ? v : []) {
    const x = obj(l);
    const h = HEAD_ALIASES[str(x.head).trim().toLowerCase()];
    if (!h) continue;
    const c = COMPONENT_ALIASES[str(x.component).trim().toLowerCase().replace(/\s+/g, '_')] ?? 'others';
    const n = num(x.amount);
    if (n) out[h][c] = Math.round((out[h][c] + n) * 100) / 100;
  }
  return out;
}

// The amounts of a demand or an issue: its lines (the schema since 1.9.0), else
// the heads by name (the first shape, which the office agent still asks for).
const amountsOf = (o: Record<string, unknown>, nested?: unknown): HeadsOut =>
  Array.isArray(o.lines) ? headsFromLines(o.lines) : coerceHeads(nested ?? o);

/** Whether the model's JSON is a reading at all (an object with a list of fields, issues, or a summary). */
export function looksLikeReading(json: unknown): boolean {
  const o = obj(json);
  return Array.isArray(o.fields) || Array.isArray(o.issues) || typeof o.summary === 'string'
    || FIELD_KEYS.some((k) => o[k] && typeof o[k] === 'object');
}

export function coerceReading(json: unknown): ReadingOut {
  const o = obj(json);
  let fields: Record<FieldKey, FieldOut>;
  if (Array.isArray(o.fields)) {
    fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, { ...EMPTY_FIELD }])) as Record<FieldKey, FieldOut>;
    for (const e of o.fields) {
      const x = obj(e);
      const k = str(x.key).trim().toLowerCase() as FieldKey;
      if (!(FIELD_KEYS as readonly string[]).includes(k)) continue;
      const f = coerceField(x);
      // The first entry of a key that holds a value stands.
      if (f.value && !fields[k].value) fields[k] = f;
    }
  } else {
    fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, coerceField(o[k])])) as Record<FieldKey, FieldOut>;
  }
  const d = obj(o.demand);
  const demand: DemandOut = { stated: d.stated === true, ...amountsOf(d), page: int(d.page), quote: str(d.quote) };
  const issues: IssueOut[] = (Array.isArray(o.issues) ? o.issues : []).map((v) => {
    const i = obj(v);
    return {
      issue_code: str(i.issue_code).trim(),
      title: str(i.title).trim(),
      detail: str(i.detail).trim(),
      period_from: str(i.period_from).trim(),
      period_to: str(i.period_to).trim(),
      demand: amountsOf(i, i.demand),
      amount: num(i.amount),
      page: int(i.page),
      para: str(i.para).trim(),
      quote: str(i.quote),
      text: str(i.text).trim(),
    };
  });
  const documents_asked = (Array.isArray(o.documents_asked) ? o.documents_asked : [])
    .map((x) => str(x).trim()).filter((x) => x !== '');
  return { ...fields, demand, issues, documents_asked, summary: str(o.summary).trim() };
}
