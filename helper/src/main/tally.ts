// The firm's own Tally, read on this PC (docs/GSTR9_9C_WORKINGS.md §82; Kunal, 1 Jan 2027).
//
// GST Keeper asks for the open companies or for one client's books; this file asks Tally and hands the
// answer back. Rules that never change:
//   * Tally is asked only on this PC (127.0.0.1). No other address can be given.
//   * It only reads. The same Tally port also accepts entries, so every request is one of the fixed kinds
//     below, built here; a page can never pass Tally XML, and send() refuses anything that is not an export.
//   * Every request names the company, and every line of an answer says which company Tally was on; the open
//     companies are asked again for that name's GUID (confirmCompany). Another company stops the read.
//   * Large books are read in date slices, one request at a time. When Tally is slow the slices get smaller.
//
// No Electron here, so test/tally.test.mjs runs it against a pretend Tally.
import http from 'node:http';

export const TALLY_HOST = '127.0.0.1';
export const TALLY_PORTS = [9000, 9001, 9002, 9999];

export class TallyError extends Error {
  constructor(public code: 'off' | 'busy' | 'company' | 'reply' | 'refused' | 'stopped', message: string) { super(message); }
}

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------
type Kind = 'companies' | 'current' | 'registrations' | 'groups' | 'ledgers' | 'vouchers' | 'allocations';
interface Part { tag: string; fields: string[]; repeat: string }
interface Spec { type: string; fetch?: string; filters?: string[]; parts: Part[] }

const text = (m: string) => `$${m}`;
const amount = (m: string) => `$$StringFindAndReplace:(if $$IsDebit:$${m} then -$$NumValue:$${m} else $$NumValue:$${m}):"(-)":"-"`;
const day = (m: string) => `if $$IsEmpty:$${m} then "" else $$PyrlYYYYMMDDFormat:$${m}:"-"`;
const POSTED = ['NOT $IsCancelled', 'NOT $IsOptional'];

/** Every request this file can make. Nothing else is ever sent to Tally. */
const SPECS: Record<Kind, Spec> = {
  companies: {
    type: 'Company',
    parts: [{ tag: 'A', repeat: '', fields: [text('Guid'), text('Name'), day('BooksFrom'), day('LastVoucherDate'), text('IncomeTaxNumber'),
      text('GSTRegistrationNumber'), text('GSTIN'), text('PartyGSTIN')] }],
  },
  /** The open companies again, each line saying which one Tally is on for a named request. */
  current: { type: 'Company', parts: [{ tag: 'A', repeat: '', fields: [text('Guid'), text('Name')] }] },
  registrations: { type: 'TaxUnit', parts: [{ tag: 'A', repeat: '', fields: [text('Name'), text('GSTRegNumber')] }] },
  groups: {
    type: 'Group',
    parts: [{ tag: 'A', repeat: '', fields: [text('Name'), 'if $$IsEqual:$Parent:$$SysName:Primary then "" else $Parent', 'if $IsRevenue then 1 else 0'] }],
  },
  ledgers: {
    type: 'Ledger',
    parts: [{ tag: 'A', repeat: '', fields: [text('Name'), 'if $$IsEqual:$Parent:$$SysName:Primary then "" else $Parent', amount('OpeningBalance'), amount('ClosingBalance'),
      'if $$IsEmpty:$PartyGSTIN then $LedGSTRegDetails[Last].GSTIN else $PartyGSTIN', text('GSTDutyHead'), text('TaxType')] }],
  },
  vouchers: {
    type: 'Voucher',
    fetch: 'Narration,PartyLedgerName,PlaceOfSupply,Reference,ReferenceDate,PartyGSTIN,CMPGSTIN,AllLedgerEntries',
    filters: POSTED,
    parts: [
      { tag: 'A', repeat: '', fields: [text('Guid'), day('Date'), text('VoucherTypeName'), '$Parent:VoucherType:$VoucherTypeName', text('VoucherNumber'),
        text('PartyLedgerName'), text('PartyGSTIN'), text('CMPGSTIN'), text('PlaceOfSupply'), text('Reference'), text('Narration')] },
      { tag: 'B', repeat: 'AllLedgerEntries', fields: [text('LedgerName'), amount('Amount')] },
    ],
  },
  // Only for entries whose ledger lines do not add to nil: the sales or purchase ledger sits under the item.
  allocations: {
    type: 'Voucher', fetch: 'AllInventoryEntries', filters: [...POSTED, '$$NumItems:AllInventoryEntries > 0'],
    parts: [
      { tag: 'A', repeat: '', fields: [text('Guid')] },
      { tag: 'X', repeat: 'AllInventoryEntries', fields: [] },
      { tag: 'B', repeat: 'AccountingAllocations', fields: [text('LedgerName'), amount('Amount')] },
    ],
  },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2025-04-01 → 1-Apr-2025, the way Tally takes a date. */
const tallyDate = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return `${d}-${MON[m - 1]}-${y}`; };

export function buildRequest(kind: Kind, o: { company?: string; from?: string; to?: string } = {}): string {
  const s = SPECS[kind];
  if (!s) throw new TallyError('refused', 'Unknown Tally request.');
  for (const d of [o.from, o.to]) if (d !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new TallyError('refused', 'Bad date for Tally.');
  const named = kind !== 'companies';
  if (named && !o.company) throw new TallyError('refused', 'A Tally request must name the company.');
  let x = '<?xml version="1.0" encoding="utf-8"?><ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>GstkRead</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>XML (Data Interchange)</SVEXPORTFORMAT>';
  if (o.from && o.to) x += `<SVFROMDATE>${tallyDate(o.from)}</SVFROMDATE><SVTODATE>${tallyDate(o.to)}</SVTODATE>`;
  if (named) x += `<SVCURRENTCOMPANY>${esc(o.company!)}</SVCURRENTCOMPANY>`;
  x += '</STATICVARIABLES><TDL><TDLMESSAGE><REPORT NAME="GstkRead"><FORMS>GstkForm</FORMS></REPORT>';
  x += `<FORM NAME="GstkForm"><PARTS>GstkPart0</PARTS></FORM>`;
  // On the record's own line: a part of its own, and $Guid:Company:##SVCurrentCompany, got no answer from a real Tally.
  if (named) x += '<FIELD NAME="GstkWho"><SET>##SVCurrentCompany</SET><XMLTAG>W1</XMLTAG></FIELD>';
  s.parts.forEach((p, i) => {
    const line = `GstkLine${i}`;
    x += `<PART NAME="GstkPart${i}"><LINES>${line}</LINES><REPEAT>${line} : ${p.repeat || 'GstkColl'}</REPEAT><SCROLLED>Vertical</SCROLLED></PART>`;
    const names = p.fields.map((_, n) => `Gstk${p.tag}${n + 1}`);
    if (named && i === 0) names.push('GstkWho');
    x += `<LINE NAME="${line}"><FIELDS>${names.join(',') || 'GstkBlank'}</FIELDS>${i < s.parts.length - 1 ? `<EXPLODE>GstkPart${i + 1}</EXPLODE>` : ''}</LINE>`;
    p.fields.forEach((f, n) => { x += `<FIELD NAME="Gstk${p.tag}${n + 1}"><SET>${esc(f)}</SET><XMLTAG>${p.tag}${n + 1}</XMLTAG></FIELD>`; });
  });
  x += `<FIELD NAME="GstkBlank"><SET>""</SET></FIELD><COLLECTION NAME="GstkColl"><TYPE>${s.type}</TYPE>`;
  if (s.fetch) x += `<FETCH>${s.fetch}</FETCH>`;
  if (s.filters?.length) x += `<FILTER>${s.filters.map((_, n) => `GstkFltr${n}`).join(',')}</FILTER>`;
  x += '</COLLECTION>';
  s.filters?.forEach((f, n) => { x += `<SYSTEM TYPE="Formulae" NAME="GstkFltr${n}">${esc(f)}</SYSTEM>`; });
  return x + '</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>';
}

/** The last door before Tally: an export, built above, and nothing that could write. */
export function assertReadOnly(xml: string) {
  const head = /<TALLYREQUEST>([^<]*)<\/TALLYREQUEST>/gi;
  const kinds = [...xml.matchAll(head)].map((m) => m[1].trim().toLowerCase());
  if (kinds.length !== 1 || kinds[0] !== 'export' || /<(IMPORTDATA|REQUESTDATA|TALLYMESSAGE|ACTION|FUNCTION)\b/i.test(xml)) {
    throw new TallyError('refused', 'The Helper only reads Tally. This request was not sent.');
  }
}

// ---------------------------------------------------------------------------
// Sending, and reading the answer
// ---------------------------------------------------------------------------
function decode(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const head = buf.subarray(0, 200);
  let zero = 0;
  for (let i = 1; i < head.length; i += 2) if (head[i] === 0) zero++;
  return zero > head.length / 4 ? buf.toString('utf16le') : buf.toString('utf8').replace(/^\uFEFF/, '');
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unesc(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, d, h, n) => {
    if (n) return ENT[n.toLowerCase()] ?? all;
    const c = d ? Number(d) : parseInt(h, 16);
    return c < 32 ? ' ' : c > 0x10ffff ? '' : String.fromCodePoint(c); // Tally marks its own names with &#4;
  // eslint-disable-next-line no-control-regex
  }).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The answer as [tag, value] in the order Tally wrote them. */
export function readFields(xml: string): [string, string][] {
  const out: [string, string][] = [];
  const re = /<([WABX]\d{1,2})(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push([m[1], unesc(m[2] ?? '')]);
  return out;
}

export interface SendOptions { port?: number; timeoutMs?: number; signal?: AbortSignal }

export function send(xml: string, { port = 9000, timeoutMs = 90_000, signal }: SendOptions = {}): Promise<string> {
  assertReadOnly(xml);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TallyError('refused', 'Bad Tally port.');
  const body = Buffer.from(xml, 'utf16le');
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new TallyError('stopped', 'Stopped.')); return; }
    const req = http.request({ host: TALLY_HOST, port, method: 'POST', agent: false,
      headers: { 'content-type': 'text/xml;charset=utf-16', 'content-length': body.length } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('aborted', () => fail(new TallyError('reply', 'Tally stopped in the middle of its answer.')));
      res.on('end', () => {
        clearTimeout(timer);
        const s = decode(Buffer.concat(chunks));
        if (res.statusCode !== 200) { reject(new TallyError('reply', `Tally answered with error ${res.statusCode}.`)); return; }
        const err = /<LINEERROR>([\s\S]*?)<\/LINEERROR>/i.exec(s);
        if (err) { reject(new TallyError('reply', `Tally said: ${unesc(err[1])}`)); return; }
        if (!/<\/ENVELOPE>\s*$/i.test(s) && !/<ENVELOPE\s*\/>\s*$/i.test(s)) { reject(new TallyError('reply', 'Tally’s answer was cut short.')); return; }
        resolve(s);
      });
    });
    const fail = (e: Error) => { clearTimeout(timer); reject(e); req.destroy(); };
    const timer = setTimeout(() => fail(new TallyError('busy', 'Tally took too long to answer.')), timeoutMs);
    signal?.addEventListener('abort', () => fail(new TallyError('stopped', 'Stopped.')), { once: true });
    req.on('error', (e: NodeJS.ErrnoException) => fail(e instanceof TallyError ? e
      : e.code === 'ECONNREFUSED' ? new TallyError('off', 'Tally is not answering on this PC. Open TallyPrime, then F1 (Help) > Settings > Connectivity > Client/Server configuration: "TallyPrime acts as" Both, port 9000.')
        : new TallyError('reply', `Tally closed the connection (${e.code ?? e.message}).`)));
    req.end(body);
  });
}

// ---------------------------------------------------------------------------
// What is read
// ---------------------------------------------------------------------------
export interface TallyCompany { guid: string; name: string; booksFrom: string; lastEntry: string; pan: string; gstins: string[]; port: number }
export interface TallyGroup { n: string; p: string; rev: boolean }
/** o / c: opening and closing, debit plus, credit minus. */
export interface TallyLedger { n: string; p: string; o: number; c: number; gstin: string; head: string; tax: string }
/** e: [ledger, amount], debit plus. */
export interface TallyVoucher { g: string; d: string; t: string; b: string; n: string; p: string; pg: string; cg: string; ps: string; r: string; x: string; e: [string, number][] }

const GSTIN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/g;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/;
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
/** Tally's amount (debit minus) as debit plus. */
const dr = (s: string) => {
  const n = Number(s.replace(/[,\s]/g, '').replace(/^\((.*)\)$/, '-$1'));
  if (!Number.isFinite(n)) throw new TallyError('reply', `Tally gave an amount that cannot be read: "${s.slice(0, 40)}".`);
  return r2(-n);
};

/** One record per first tag ("A1"); repeats of B are kept as rows. */
function records(xml: string): { who: string[]; rows: { a: string[]; b: string[][] }[] } {
  const who = new Set<string>();
  const rows: { a: string[]; b: string[][] }[] = [];
  for (const [tag, v] of readFields(xml)) {
    const n = Number(tag.slice(1)) - 1;
    if (tag[0] === 'W') { who.add(v); continue; }
    if (tag === 'A1') rows.push({ a: [], b: [] });
    const cur = rows[rows.length - 1];
    if (!cur) continue;
    if (tag[0] === 'A') cur.a[n] = v;
    else if (tag[0] === 'B') { if (n === 0) cur.b.push([]); if (cur.b.length) cur.b[cur.b.length - 1][n] = v; }
  }
  return { who: [...who], rows };
}

/** The companies open in Tally on this PC. */
export async function listCompanies(o: SendOptions & { ports?: number[] } = {}): Promise<TallyCompany[]> {
  const ports = o.ports ?? TALLY_PORTS;
  const out: TallyCompany[] = [];
  let answered = false;
  let last: Error | null = null;
  for (const port of ports) {
    let xml: string;
    try { xml = await send(buildRequest('companies'), { ...o, port, timeoutMs: o.timeoutMs ?? 20_000 }); answered = true; }
    catch (e) { if (!last || (e as TallyError).code !== 'off') last = e as Error; continue; }
    for (const { a } of records(xml).rows) {
      if (!a[0] || !a[1]) continue;
      const gstins = new Set((a.slice(5).join(' ').toUpperCase().match(GSTIN)) ?? []);
      try {
        const reg = await send(buildRequest('registrations', { company: a[1] }), { ...o, port, timeoutMs: o.timeoutMs ?? 20_000 });
        const got = records(reg);
        if (got.who.every((w) => sameName(w, a[1]))) for (const r of got.rows) for (const g of (r.a[1] ?? '').toUpperCase().match(GSTIN) ?? []) gstins.add(g);
      } catch { /* an older Tally without registrations: the entries themselves say the GSTIN */ }
      out.push({ guid: a[0], name: a[1], booksFrom: a[2] ?? '', lastEntry: a[3] ?? '', pan: PAN.exec((a[4] ?? '').toUpperCase())?.[0] ?? '', gstins: [...gstins].sort(), port });
    }
    break; // one Tally per PC; the first that answers
  }
  if (!answered && last) throw last;
  return out;
}

export interface CompanyRef { guid: string; name: string; port: number }

const sameName = (a: string, b: string) => unesc(a).toLowerCase() === unesc(b).toLowerCase();

/** Every line of an answer must come from the company asked for. */
function sameCompany(who: string[], c: CompanyRef) {
  const other = who.find((w) => !sameName(w, c.name));
  if (other === undefined) return;
  throw new TallyError('company', other ? `Tally answered for "${other}", not "${c.name}". Open "${c.name}" in Tally and read again.`
    : `Tally did not say which company it answered for. Select "${c.name}" in Tally and read again.`);
}

/** The company of that name must still be the matched one: a name alone is not proof, its GUID is. */
export async function confirmCompany(c: CompanyRef, o: SendOptions = {}) {
  const got = records(await send(buildRequest('current', { company: c.name }), { ...o, port: c.port }));
  sameCompany(got.who, c);
  const named = got.rows.filter(({ a }) => sameName(a[1] ?? '', c.name));
  if (!named.some(({ a }) => a[0] === c.guid)) throw new TallyError('company', `"${c.name}" is no longer the company open in Tally. Open it and read again.`);
  if (named.length > 1) throw new TallyError('company', `Two companies named "${c.name}" are open in Tally. Close the other one and read again.`);
}

/** The GSTINs the entries of a period were booked under, asked when Tally names none for the company. */
export async function voucherGstins(c: CompanyRef, from: string, to: string, o: SendOptions = {}): Promise<string[]> {
  const set = new Set<string>();
  await readVouchers(c, from, to, async (vs) => { for (const v of vs) if (v.cg) set.add(v.cg); }, o);
  return [...set].sort();
}

export async function readMasters(c: CompanyRef, from: string, to: string, o: SendOptions = {}): Promise<{ groups: TallyGroup[]; ledgers: TallyLedger[] }> {
  const opt = { ...o, port: c.port, timeoutMs: o.timeoutMs ?? 300_000 };
  await confirmCompany(c, opt);
  const g = records(await send(buildRequest('groups', { company: c.name, from, to }), opt));
  sameCompany(g.who, c);
  const l = records(await send(buildRequest('ledgers', { company: c.name, from, to }), opt));
  sameCompany(l.who, c);
  if (!l.rows.length) throw new TallyError('reply', 'Tally gave no ledgers for this company.');
  return {
    groups: g.rows.map(({ a }) => ({ n: a[0], p: a[1] ?? '', rev: a[2] === '1' })),
    ledgers: l.rows.map(({ a }) => ({ n: a[0], p: a[1] ?? '', o: dr(a[2] || '0'), c: dr(a[3] || '0'), gstin: a[4] ?? '', head: a[5] ?? '', tax: a[6] ?? '' })),
  };
}

/** Voucher types that change ledger balances. Orders, notes of goods and memoranda do not. */
const POSTING = new Set(['sales', 'purchase', 'payment', 'receipt', 'contra', 'journal', 'credit note', 'debit note', 'payroll']);
const isoAdd = (iso: string, days: number) => new Date(Date.parse(iso + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
const daysIn = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The posted entries of a period, slice by slice. A slice Tally cannot answer in time is asked again in
 * halves, down to a single day; the first slice is the whole period when the books are small.
 */
export async function readVouchers(
  c: CompanyRef, from: string, to: string, take: (v: TallyVoucher[]) => Promise<void>,
  o: SendOptions & { slowMs?: number; waitMs?: number } = {},
): Promise<{ count: number; leftOut: Record<string, number> }> {
  const opt = { ...o, port: c.port, timeoutMs: o.timeoutMs ?? 90_000 };
  const leftOut: Record<string, number> = {};
  const seen = new Set<string>();
  let count = 0;
  let size = daysIn(from, to);
  await confirmCompany(c, opt);
  for (let at = from; at <= to;) {
    const end = [isoAdd(at, size - 1), to].sort()[0];
    const t0 = Date.now();
    let got: { a: string[]; b: string[][] }[];
    try {
      const rec = records(await send(buildRequest('vouchers', { company: c.name, from: at, to: end }), opt));
      sameCompany(rec.who, c);
      got = rec.rows;
    } catch (e) {
      const code = (e as TallyError).code;
      if (size <= 1 || (code !== 'busy' && code !== 'reply')) throw e;
      size = Math.max(1, Math.floor(daysIn(at, end) / 2));
      await pause(o.waitMs ?? 5_000); // Tally finishes the question it was on before it hears the next one
      continue;
    }
    const batch: TallyVoucher[] = [];
    for (const { a, b } of got) {
      const d = a[1] ?? '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new TallyError('reply', 'Tally gave an entry without a readable date.');
      if (d < at || d > end) continue; // Tally ignored the period: never counted in the wrong month
      if (!POSTING.has((a[3] || a[2] || '').toLowerCase())) { const k = a[3] || a[2] || 'Unknown'; leftOut[k] = (leftOut[k] ?? 0) + 1; continue; }
      if (seen.has(a[0])) continue;
      seen.add(a[0]);
      batch.push({ g: a[0], d, t: a[2] ?? '', b: a[3] || a[2] || '', n: a[4] ?? '', p: a[5] ?? '', pg: (a[6] ?? '').toUpperCase(), cg: ((a[7] ?? '').toUpperCase().match(GSTIN) ?? [''])[0],
        ps: a[8] ?? '', r: a[9] ?? '', x: (a[10] ?? '').slice(0, 1000), e: b.map((r): [string, number] => [r[0], dr(r[1] || '0')]) });
    }
    if (batch.some((v) => !balanced(v))) await addAllocations(c, at, end, batch, opt);
    count += batch.length;
    if (batch.length) await take(batch);
    at = isoAdd(end, 1);
    if (Date.now() - t0 > (o.slowMs ?? 20_000)) size = Math.max(1, Math.floor(size / 2));
  }
  return { count, leftOut };
}

export const balanced = (v: TallyVoucher) => Math.abs(r2(v.e.reduce((s, x) => s + x[1], 0))) < 0.01;

async function addAllocations(c: CompanyRef, from: string, to: string, batch: TallyVoucher[], opt: SendOptions) {
  const rec = records(await send(buildRequest('allocations', { company: c.name, from, to }), opt));
  sameCompany(rec.who, c);
  const by = new Map(rec.rows.map((r) => [r.a[0], r.b]));
  for (const v of batch) {
    if (balanced(v)) continue;
    const more = (by.get(v.g) ?? []).map((r): [string, number] => [r[0], dr(r[1] || '0')]);
    const next = { ...v, e: [...v.e, ...more] };
    if (more.length && balanced(next)) v.e = next.e; // only when it makes the entry whole
  }
}
