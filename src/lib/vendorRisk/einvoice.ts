// Vendor GSTIN Risk Report: the e-invoice eligibility and ITC risk
// assessment of one vendor GSTIN. Pure: no Supabase, no clock (today is handed
// in), so scripts/verify-vendor-risk.mjs tests it under Node.
//
// The law (rule 48(4) CGST Rules, Notification 13/2020-CT as amended): an
// invoice dated D must be issued through the IRP when the supplier's
// aggregate turnover in ANY preceding financial year from 2017-18 exceeded
// the limit in force on D (EINVOICE_ERAS), unless the supplier is of an exempt
// class whatever its turnover. An invoice that should have been an e-invoice
// and was not is not an invoice (rule 48(5)), so the recipient's ITC on it is
// at risk (s.16(2)(a), rule 36(1)).
//
// The evidence a vendor's turnover is read from (each is a FLOOR or a slab
// for one FY, never the whole history):
//   - the portal Search Taxpayer turnover slab (its year, where the extension
//     appends it; else read as the year before the report's FY);
//   - the client's own purchases from the vendor (taxable value in GSTR-2A /
//     2B) in a FY: the vendor sold at least that much, so above the limit it
//     PROVES the vendor's AATO for that year exceeded it;
//   - the Search Taxpayer e-invoice flag; the IRP's enablement and IRNs seen
//     (these show the vendor issues e-invoices, not that it must).
// Positions (elected, docs/VENDOR_GSTIN_RISK.md "E-invoice assessment"): a
// slab whose lower bound equals the limit counts as above it; "below" is only
// "not required by the evidence held", never a clearance; a name or nature of
// business suggesting an exempt class is a hint to verify, never an exemption.
import { EINVOICE_APPROACH_SHARE, EINVOICE_EXEMPTIONS } from '@/lib/einvoice/threshold';
import type { FindingCode, RiskNature } from './rules';

// ── Threshold history ───────────────────────────────────────────────────────

export interface EinvoiceEra {
  /** ISO date the limit came into force. */
  from: string;
  /** Aggregate turnover in a preceding FY must EXCEED this (rupees). */
  limit: number;
  limitText: string;
  notification: string;
}

/** The limit in force from each date (Notification 13/2020-CT para 1, as amended). */
export const EINVOICE_ERAS: readonly EinvoiceEra[] = [
  { from: '2020-10-01', limit: 500_00_00_000, limitText: '₹500 crore', notification: 'Notification 13/2020-CT as amended by 61/2020-CT and 70/2020-CT' },
  { from: '2021-01-01', limit: 100_00_00_000, limitText: '₹100 crore', notification: 'Notification 88/2020-CT' },
  { from: '2021-04-01', limit: 50_00_00_000, limitText: '₹50 crore', notification: 'Notification 5/2021-CT' },
  { from: '2022-04-01', limit: 20_00_00_000, limitText: '₹20 crore', notification: 'Notification 1/2022-CT' },
  { from: '2022-10-01', limit: 10_00_00_000, limitText: '₹10 crore', notification: 'Notification 17/2022-CT' },
  { from: '2023-08-01', limit: 5_00_00_000, limitText: '₹5 crore', notification: 'Notification 10/2023-CT (current)' },
];

/** Information only, never a finding: the 30-day IRN reporting limit (GSTN advisory). */
export const IRP_30_DAY_RULE = {
  from: '2025-04-01',
  aato: 10_00_00_000,
  days: 30,
  text: 'From 01-Apr-2025 a supplier with AATO of ₹10 crore or more may not report an invoice to the IRP more than 30 days after its date (GSTN advisory); information only',
};

/** The era in force on an ISO date; null before 1 Oct 2020 (e-invoicing not in force). */
export function thresholdOn(dateIso: string): EinvoiceEra | null {
  let found: EinvoiceEra | null = null;
  for (const e of EINVOICE_ERAS) if (dateIso.slice(0, 10) >= e.from) found = e;
  return found;
}

export const eraText = (e: EinvoiceEra | null): string => (e ? `above ${e.limitText} from ${dmy(e.from)} (${e.notification})` : 'e-invoicing not in force (before 01-Oct-2020)');

// ── Small helpers (local, so engine.ts can import this module) ──────────────

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso: string | null | undefined): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}-${MON[+m[2] - 1]}-${m[1]}` : '';
};
const INR = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupees = (n: number) => `₹${INR.format(Math.round(n * 100) / 100)}`;
const crore = (n: number) => `₹${(n / 1_00_00_000).toFixed(2)} crore`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fyStartYear = (fy: string) => +fy.slice(0, 4);
const fyLabel = (y: number) => `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
/** FY of an ISO date ("2025-26"). */
export const fyOfDate = (iso: string): string => {
  const y = +iso.slice(0, 4);
  const m = +iso.slice(5, 7);
  return fyLabel(m >= 4 ? y : y - 1);
};
/** "(FY 2024-25)" anywhere in a slab text → "2024-25". */
export const slabFy = (text: string | null | undefined): string | null => {
  const m = /F\.?Y\.?\s*(20\d{2})\s*[-–/]\s*(\d{2,4})/i.exec(text ?? '');
  return m ? fyLabel(+m[1]) : null;
};

// ── When an invoice dated D needs an IRN ────────────────────────────────────

/** One FY's turnover as the evidence shows it: a slab (lo..hi) or a floor (hi null). */
export interface TurnoverEvidence {
  /** The FY the turnover is of. */
  fy: string;
  lo: number;
  hi: number | null;
  /** Purchases: the AATO must be strictly above `lo` to exceed; a slab's lower bound counts as above (position). */
  kind: 'slab' | 'purchases';
  /** "turnover slab "5 Cr to 25 Cr" (FY 2024-25)". */
  text: string;
  source: string;
  /** The slab's year was not shown: read as the year before the report's FY. */
  fyAssumed?: boolean;
}

export interface DateVerdict {
  /** required: some preceding FY exceeded the limit; below: the evidence of a preceding FY is at or below it (other years unknown); unknown: no evidence decides; not_in_force: before 1 Oct 2020. */
  state: 'required' | 'below' | 'unknown' | 'not_in_force';
  era: EinvoiceEra | null;
  by: TurnoverEvidence | null;
}

const exceeds = (e: TurnoverEvidence, limit: number) => (e.kind === 'slab' ? e.lo >= limit && e.lo > 0 : e.lo > limit);

/** Whether an invoice dated `dateIso` had to be an e-invoice, on the evidence held. */
export function requiredOn(dateIso: string, evidence: TurnoverEvidence[]): DateVerdict {
  const era = thresholdOn(dateIso);
  if (!era) return { state: 'not_in_force', era: null, by: null };
  const fy = fyOfDate(dateIso);
  const preceding = evidence.filter((e) => e.fy >= '2017-18' && e.fy < fy);
  const by = preceding.find((e) => exceeds(e, era.limit)) ?? null;
  if (by) return { state: 'required', era, by };
  const below = preceding.find((e) => e.hi !== null && e.hi <= era.limit) ?? null;
  return { state: below ? 'below' : 'unknown', era, by: below };
}

/**
 * The earliest date (from 1 Oct 2020, up to `upTo`) from which the evidence
 * makes e-invoicing apply; null when it never does by then. Liability only
 * grows with time (limits fall, preceding years accumulate), so the first
 * date of an era or a FY at which it holds is the answer.
 */
export function liableFromDate(evidence: TurnoverEvidence[], upTo: string): { date: string; verdict: DateVerdict } | null {
  const lastYear = +upTo.slice(0, 4);
  const dates = new Set<string>(EINVOICE_ERAS.map((e) => e.from));
  for (let y = 2021; y <= lastYear; y++) dates.add(`${y}-04-01`);
  for (const d of [...dates].sort()) {
    if (d > upTo) break;
    const v = requiredOn(d, evidence);
    if (v.state === 'required') return { date: d, verdict: v };
  }
  return null;
}

// ── Exempt classes ──────────────────────────────────────────────────────────

export type EinvExemptionCode = (typeof EINVOICE_EXEMPTIONS)[number]['value'] | 'other';

export const EXEMPTION_LABEL: Record<EinvExemptionCode, string> = {
  ...Object.fromEntries(EINVOICE_EXEMPTIONS.map((e) => [e.value, e.label])) as Record<(typeof EINVOICE_EXEMPTIONS)[number]['value'], string>,
  other: 'Other exempt class (firm record)',
};

/** The notification each exempt class rests on. */
export const EXEMPTION_PROVISION: Record<EinvExemptionCode, string> = {
  sez_unit: 'Notification 13/2020-CT para 2 (SEZ unit; a developer is not exempt)',
  banking: 'Notification 13/2020-CT para 2 (insurer, banking company, financial institution incl. NBFC)',
  gta: 'Notification 13/2020-CT para 2 (goods transport agency)',
  passenger_transport: 'Notification 13/2020-CT para 2 (passenger transportation service)',
  cinema: 'Notification 13/2020-CT para 2, as amended by 71/2020-CT (admission to exhibition of films in multiplex screens)',
  government: 'Notification 13/2020-CT para 2, as amended by 13/2022-CT (government department, local authority)',
  other: 'Notification 13/2020-CT para 2, as amended',
};

export interface ExemptionRead {
  /** A clearance: the firm's own record (authoritative) or the portal's taxpayer type / constitution. */
  exempt: { code: EinvExemptionCode; label: string; source: string; authoritative: boolean; note: string | null } | null;
  /** Only a pointer to verify (names, nature of business): never a clearance. */
  hint: { code: EinvExemptionCode; label: string; why: string } | null;
  /** A remark (an SEZ developer or a PSU is not exempt). */
  note: string | null;
}

const HINTS: { code: EinvExemptionCode; re: RegExp; word: string }[] = [
  { code: 'banking', re: /\b(BANK|BANKING|INSURANCE|ASSURANCE|NBFC|FINANCE|FINANCIAL|FINCORP|FINSERV)\b/i, word: 'banking / insurance / finance' },
  { code: 'gta', re: /\b(ROADWAYS|ROADLINES|ROAD\s*LINES|TRANSPORTS?|LOGISTICS|CARRIERS?|CARGO|FREIGHT|GTA)\b/i, word: 'transport / logistics' },
  { code: 'passenger_transport', re: /\b(TRAVELS|TOURS|AIRLINES?|AIRWAYS|AVIATION|BUS\s*SERVICES?)\b/i, word: 'travel / passenger transport' },
  { code: 'cinema', re: /\b(CINEMAS?|MULTIPLEX|PVR|INOX|THEATRES?|THEATERS?)\b/i, word: 'cinema' },
];

export function readExemption(args: {
  taxpayerType: string | null | undefined;
  constitution: string | null | undefined;
  names: (string | null | undefined)[];
  natureOfBusiness: string[] | null | undefined;
  lookupSource: string;
  firm: { code: string | null; note: string | null; source: string } | null;
}): ExemptionRead {
  const out: ExemptionRead = { exempt: null, hint: null, note: null };
  const firmCode = args.firm?.code as EinvExemptionCode | null | undefined;
  if (firmCode && EXEMPTION_LABEL[firmCode]) {
    out.exempt = { code: firmCode, label: EXEMPTION_LABEL[firmCode], source: args.firm!.source, authoritative: true, note: args.firm!.note };
    return out;
  }
  const tt = args.taxpayerType ?? '';
  const con = args.constitution ?? '';
  if (/sez\s*unit/i.test(tt)) { out.exempt = { code: 'sez_unit', label: EXEMPTION_LABEL.sez_unit, source: `${args.lookupSource}: taxpayer type "${tt}"`, authoritative: false, note: null }; return out; }
  if (/public\s*sector|\bpsu\b|government\s*company|statutory\s*body/i.test(con)) out.note = `Constitution "${con}": a public sector undertaking or statutory body is not an exempt class (only a government department or local authority is)`;
  else if (/government\s*department|local\s*authority/i.test(con)) { out.exempt = { code: 'government', label: EXEMPTION_LABEL.government, source: `${args.lookupSource}: constitution "${con}"`, authoritative: false, note: null }; return out; }
  if (/sez\s*developer/i.test(tt)) out.note = `Taxpayer type "${tt}": an SEZ developer is not exempt (only an SEZ unit is)`;
  const text = [...args.names, ...(args.natureOfBusiness ?? [])].filter((s): s is string => !!s).join(' | ');
  for (const h of HINTS) {
    const m = h.re.exec(text);
    if (m) { out.hint = { code: h.code, label: EXEMPTION_LABEL[h.code], why: `the name or nature of business reads "${m[0]}" (${h.word})` }; break; }
  }
  return out;
}

// ── The vendor ──────────────────────────────────────────────────────────────

/** One B2B document of the vendor in the FY's 2A / 2B (each once). */
export interface EinvoiceDoc { number: string; date: string | null; family: 'INV' | 'DN' | 'CN' | string; irn: string | null; tax: number; taxable: number }

/** The vendor's IRP e-invoice status, as the engine reads it from vendor_einvoice_latest. */
export interface IrpRead {
  state: 'enabled' | 'not_enabled' | 'not_retrieved';
  /** The cell: "Enabled from 01-Apr-2023 [IRP e-invoice status check (27-Nov-2026)]", or "Not retrieved — <reason>". */
  text: string;
  checkedOn: string | null;
  enabledOn: string | null;
  source: string | null;
}

export interface EinvoiceJudgeInput {
  fy: string;
  today: string;
  /** The Search Taxpayer slab (parsed), its text and source; null when none. */
  slab: { lo: number; hi: number | null; text: string; source: string } | null;
  /** Why there is no slab (after "Not retrieved — "), when slab is null. */
  slabGap: string;
  /** The Search Taxpayer e-invoice flag, where it shows one. */
  portalFlag: { enabled: boolean; text: string; source: string } | null;
  /** The client's purchases from the vendor (taxable value) per FY, the report's FY included. */
  purchases: { fy: string; taxable: number; source: string }[];
  irp: IrpRead;
  exemption: ExemptionRead;
  docs: EinvoiceDoc[];
  /** Import 2B documents not in 2A / 2B: counted for IRNs seen only. */
  extra: { total: number; withIrn: number };
  docsSource: string;
}

export interface EinvFinding { code: FindingCode; detail: string; source: string; nature?: RiskNature }

export type EinvApplicability = 'required' | 'exempt' | 'not_required' | 'verify';

export interface EinvoiceAssessment {
  applicability: EinvApplicability;
  /** proven: turnover evidence or the portal flag; indicated: the vendor issues e-invoices (IRNs seen). */
  strength: 'proven' | 'indicated' | null;
  yesNo: 'Yes' | 'No' | 'Verification required';
  /** "Required", "Exempt (SEZ unit (not developer))", "Not required by the evidence held", "Verification required (<reason>)". */
  applicabilityText: string;
  basis: string;
  basisSource: string;
  liableFrom: string | null;
  liableFromText: string;
  /** The limit in force at the FY's end (or today, if earlier). */
  era: EinvoiceEra | null;
  eraText: string;
  irp: IrpRead;
  /** Enabled on the IRP (or IRNs issued) without proven liability. */
  voluntary: boolean;
  exemptionText: string;
  watch: 'approaching' | 'next_fy' | null;
  watchText: string;
  withIrn: number;
  /** B2B documents (2A / 2B and Import 2B). */
  totalB2b: number;
  atRisk: EinvoiceDoc[];
  atRiskTax: number;
  atRiskText: string;
  creditNotesWithoutIrn: number;
  /** Liable by the evidence but not enabled on the IRP, or no IRN on any document. */
  notEnabled: boolean;
  findings: EinvFinding[];
  remarks: string[];
}

const NR = 'Not retrieved — ';

export function judgeVendorEinvoice(input: EinvoiceJudgeInput): EinvoiceAssessment {
  const { fy, today, slab, portalFlag, irp, exemption, docs } = input;
  const fyStart = `${fyStartYear(fy)}-04-01`;
  const fyEnd = `${fyStartYear(fy) + 1}-03-31`;
  const lastDay = today < fyEnd ? today : fyEnd;
  const nextFyStart = `${fyStartYear(fy) + 1}-04-01`;
  const era = thresholdOn(lastDay);
  const findings: EinvFinding[] = [];
  const remarks: string[] = [];
  const add = (code: FindingCode, detail: string, source: string, nature?: RiskNature) => findings.push({ code, detail, source, ...(nature ? { nature } : {}) });

  const nonCn = docs.filter((d) => d.family !== 'CN');
  const withIrn = docs.filter((d) => d.irn).length + input.extra.withIrn;
  const totalB2b = docs.length + input.extra.total;
  const firstIrnDate = docs.filter((d) => d.irn && d.date).map((d) => d.date as string).sort()[0] ?? null;
  const cnNoIrn = docs.filter((d) => d.family === 'CN' && !d.irn).length;

  // Evidence.
  const evidence: TurnoverEvidence[] = [];
  if (slab) {
    const sf = slabFy(slab.text);
    evidence.push({ fy: sf ?? fyLabel(fyStartYear(fy) - 1), lo: slab.lo, hi: slab.hi, kind: 'slab', text: `turnover slab "${slab.text}"${sf ? '' : ' (its year not shown: read as the year before FY ' + fy + ')'}`, source: slab.source, fyAssumed: !sf });
  }
  for (const p of input.purchases) {
    if (p.taxable > 0) evidence.push({ fy: p.fy, lo: p.taxable, hi: null, kind: 'purchases', text: `the client's own purchases from this vendor in FY ${p.fy}, taxable ${crore(p.taxable)} (a floor of its AATO)`, source: p.source });
  }
  const atEnd = requiredOn(lastDay, evidence);
  const lf = liableFromDate(evidence, lastDay);

  const exemptionText = exemption.exempt
    ? `Exempt: ${exemption.exempt.label} [${exemption.exempt.source}]${exemption.exempt.note ? `; ${exemption.exempt.note}` : ''}`
    : exemption.hint ? `Verify: possibly exempt (${exemption.hint.label}): ${exemption.hint.why}; not a clearance`
      : exemption.note ?? 'No exempt class shown';

  let applicability: EinvApplicability = 'verify';
  let strength: EinvoiceAssessment['strength'] = null;
  let basis = '';
  let basisSource = '';
  let liableFrom: string | null = null;
  let liableFromText = '';
  let voluntary = false;
  let verifyReason = '';

  if (!era && fyEnd < EINVOICE_ERAS[0].from) {
    applicability = 'not_required'; basis = `e-invoicing was not in force in FY ${fy} (from 01-Oct-2020)`; basisSource = 'Notification 13/2020-CT';
    liableFromText = 'Not applicable';
  } else if (exemption.exempt) {
    applicability = 'exempt'; basis = `${exemption.exempt.label} (${EXEMPTION_PROVISION[exemption.exempt.code]})`; basisSource = exemption.exempt.source;
    liableFromText = 'Not applicable (exempt class)';
  } else if (lf || portalFlag?.enabled) {
    applicability = 'required'; strength = 'proven';
    if (lf && (!portalFlag?.enabled || lf.date <= fyStart)) {
      const by = lf.verdict.by!;
      basis = `${by.text} exceeds the limit in force on ${dmy(lf.date)} (${lf.verdict.era!.limitText}, ${lf.verdict.era!.notification})`;
      basisSource = by.source;
      liableFrom = lf.date;
      liableFromText = `${dmy(lf.date)}${by.fyAssumed ? ' at the latest (the slab\'s year is not shown; an earlier year may have crossed)' : ' or earlier (an earlier year not held may have crossed)'}`;
    } else {
      basis = `the portal shows e-invoice "${portalFlag!.text}"`;
      basisSource = portalFlag!.source;
      liableFrom = fyStart;
      liableFromText = `${dmy(fyStart)} or earlier (the portal flag carries no date)`;
    }
  } else if (withIrn > 0 || irp.state === 'enabled') {
    const how = [withIrn > 0 ? `IRN on ${withIrn} of ${plural(totalB2b, 'B2B document')}` : '', irp.state === 'enabled' ? `enabled on the IRP${irp.enabledOn ? ` from ${dmy(irp.enabledOn)}` : ''}` : ''].filter(Boolean).join('; ');
    if (atEnd.state === 'below') {
      applicability = 'not_required'; voluntary = true;
      basis = `${atEnd.by!.text} is at or below the limit in force (${era?.limitText}); ${how}: enabled (voluntary or auto-enabled), not proof of liability`;
      basisSource = atEnd.by!.source;
      liableFromText = 'Not shown by the evidence (voluntary e-invoicing)';
    } else if (withIrn > 0) {
      applicability = 'required'; strength = 'indicated';
      basis = `${how}: the vendor issues e-invoices (turnover not shown)`;
      basisSource = [input.docsSource, irp.state === 'enabled' ? irp.source : null].filter(Boolean).join('; ');
      liableFrom = firstIrnDate;
      liableFromText = firstIrnDate ? `${dmy(firstIrnDate)} (the first IRN seen; checked from it)` : 'Not shown (no dated IRN)';
    } else {
      voluntary = true;
      verifyReason = `${how} (voluntary or auto-enabled: not proof of liability); ${slab ? `turnover slab "${slab.text}" does not decide it` : `turnover slab ${NR.toLowerCase()}${input.slabGap}`}`;
    }
  } else if (atEnd.state === 'below') {
    applicability = 'not_required';
    basis = `${atEnd.by!.text} is at or below the limit in force (${era?.limitText}); never a clearance: an earlier year may have crossed`;
    basisSource = atEnd.by!.source;
    liableFromText = 'Not shown by the evidence held';
  } else {
    verifyReason = !slab ? `turnover slab ${NR.toLowerCase()}${input.slabGap}`
      : evidence[0].fy >= fy ? `turnover slab "${slab.text}" is of FY ${evidence[0].fy}, not a preceding year`
        : `turnover slab "${slab.text}" spans the limit in force (${era?.limitText})`;
    if (!withIrn && totalB2b) verifyReason += '; no IRN seen on its documents';
  }
  if (applicability === 'verify') { basis = verifyReason; liableFromText = `Not shown: ${verifyReason}`; }

  // Documents at risk: B2B invoices and debit notes without an IRN dated on or after liability.
  const docRequired = (d: EinvoiceDoc): boolean => {
    if (applicability !== 'required') return false;
    if (strength === 'indicated') return !liableFrom || !d.date || d.date >= liableFrom;
    if (!d.date) return !!liableFrom && liableFrom <= fyStart;
    if (lf && (!portalFlag?.enabled || lf.date <= fyStart)) return requiredOn(d.date, evidence).state === 'required';
    return !liableFrom || d.date >= liableFrom;
  };
  const atRisk = nonCn.filter((d) => !d.irn && docRequired(d));
  const before = applicability === 'required' ? nonCn.filter((d) => !d.irn && !docRequired(d)).length : 0;
  const atRiskTax = atRisk.reduce((s, d) => s + d.tax, 0);
  const eraWords = (d: EinvoiceDoc) => (d.date ? thresholdOn(d.date) : era);
  const eras = [...new Set(atRisk.map((d) => eraWords(d)?.notification).filter(Boolean))];
  if (atRisk.length) {
    const detail = `${plural(atRisk.length, 'B2B invoice / debit note', 'B2B invoices / debit notes')} in 2A / 2B without an IRN dated on or after ${liableFrom ? dmy(liableFrom) : 'the liability'} (tax ${rupees(atRiskTax)}); not a valid invoice (rule 48(5)), so the ITC is at risk (s.16(2)(a), rule 36(1)); basis: ${basis}${eras.length ? `; limit per ${eras.join(', ')}` : ''}${exemption.hint ? `; ${exemptionText}` : ''}`;
    if (strength === 'proven') add('EINVOICE_MISSING_IRN', detail, `${basisSource}; ${input.docsSource}`);
    else add('EINVOICE_VERIFY', detail, input.docsSource);
  }
  if (before) remarks.push(`E-invoice: ${plural(before, 'document')} without an IRN dated before the liability (${liableFromText}) need none.`);
  if (cnNoIrn) remarks.push(`E-invoice: ${plural(cnNoIrn, 'credit note')} without an IRN: not an ITC risk for the client (it reduces the vendor's tax, not the client's credit).`);

  // Required but not enabled.
  let notEnabled = false;
  if (applicability === 'required' && strength === 'proven') {
    if (irp.state === 'not_enabled') {
      notEnabled = true;
      add('EINVOICE_NOT_ENABLED', `Liable by ${basis}, but the IRP shows the GSTIN not enabled for e-invoicing (checked ${dmy(irp.checkedOn)})${nonCn.length ? `; ${withIrn ? `IRN on ${withIrn} of ${totalB2b}` : 'no IRN on any'} B2B document` : ''}`, `${irp.source ?? 'IRP'}; ${basisSource}`);
    } else if (withIrn === 0 && nonCn.length && irp.state !== 'enabled' && portalFlag?.enabled !== true) {
      notEnabled = true;
      add('EINVOICE_NOT_ENABLED', `Liable by ${basis}, and no IRN on any of ${plural(nonCn.length, 'B2B invoice / debit note', 'B2B invoices / debit notes')}; IRP enablement ${irp.text.replace(NR, 'not retrieved: ')}`, `${basisSource}; ${input.docsSource}`, 'Verification required');
    }
  }

  // Watch: approaching the limit, or liable from the next 1 April.
  let watch: EinvoiceAssessment['watch'] = null;
  let watchText = 'No';
  if (applicability !== 'exempt' && applicability !== 'required' && era) {
    const cur = input.purchases.find((p) => p.fy === fy);
    const nextEra = thresholdOn(nextFyStart) ?? era;
    if (cur && cur.taxable > nextEra.limit) {
      watch = 'next_fy';
      watchText = `Liable from ${dmy(nextFyStart)}: purchases from this vendor in FY ${fy} are ${crore(cur.taxable)}, above ${nextEra.limitText}`;
      add('EINVOICE_NEXT_FY', `The client's own purchases from this vendor in FY ${fy} (taxable ${crore(cur.taxable)}) exceed ${nextEra.limitText}: its AATO for FY ${fy} exceeds the limit, so its B2B invoices dated from ${dmy(nextFyStart)} must carry an IRN`, cur.source, 'Confirmed');
    } else {
      const share = EINVOICE_APPROACH_SHARE * era.limit;
      const why: string[] = [];
      if (cur && cur.taxable >= share) why.push(`purchases from this vendor in FY ${fy} are ${crore(cur.taxable)} (${Math.round((cur.taxable / era.limit) * 100)}% of ${era.limitText})`);
      if (slab && slab.hi !== null && slab.hi <= era.limit && slab.hi >= share) why.push(`turnover slab "${slab.text}" reaches up to the limit`);
      if (why.length) {
        watch = 'approaching';
        watchText = `Approaching: ${why.join('; ')}`;
        add('EINVOICE_APPROACHING', `${why.join('; ')}: watch for the IRN once a year's AATO exceeds ${era.limitText}`, [cur && cur.taxable >= share ? cur.source : null, slab && why.some((w) => w.startsWith('turnover')) ? slab.source : null].filter(Boolean).join('; '));
      }
    }
  }

  // Exempt by a hint only: verify.
  if (exemption.hint && !exemption.exempt && (applicability === 'required' || applicability === 'verify') && nonCn.length) {
    add('EINVOICE_EXEMPT_VERIFY', `Possibly exempt as ${exemption.hint.label}: ${exemption.hint.why}. Not a clearance: confirm the class with the vendor and record it as the firm's e-invoice exemption`, 'Vendor name / nature of business', 'Verification required');
  }
  if (exemption.note) remarks.push(`E-invoice: ${exemption.note}.`);

  // 30-day IRN reporting (information only).
  const big = evidence.some((e) => e.lo >= IRP_30_DAY_RULE.aato);
  if (big && lastDay >= IRP_30_DAY_RULE.from && applicability === 'required') remarks.push(`E-invoice: ${IRP_30_DAY_RULE.text}.`);

  const yesNo = applicability === 'required' ? 'Yes' : applicability === 'verify' ? 'Verification required' : 'No';
  const applicabilityText = applicability === 'required' ? `Required${strength === 'indicated' ? ' (indicated: the vendor issues e-invoices)' : ''}`
    : applicability === 'exempt' ? `Exempt (${exemption.exempt!.label})`
      : applicability === 'not_required' ? `Not required by the evidence held${voluntary ? '; enabled (voluntary or auto-enabled)' : ''}`
        : `Verification required (${verifyReason})`;
  const atRiskText = atRisk.length ? `${plural(atRisk.length, 'document')} (tax ${rupees(atRiskTax)})`
    : applicability === 'required' ? `None${nonCn.length ? ` of ${nonCn.length}` : ''}`
      : applicability === 'verify' && nonCn.some((d) => !d.irn) ? `Verification required (${plural(nonCn.filter((d) => !d.irn).length, 'document')} without an IRN; applicability not known)`
        : 'Not applicable';

  return {
    applicability, strength, yesNo, applicabilityText, basis, basisSource, liableFrom, liableFromText,
    era, eraText: eraText(era), irp, voluntary, exemptionText, watch, watchText, withIrn, totalB2b,
    atRisk, atRiskTax: Math.round(atRiskTax * 100) / 100, atRiskText, creditNotesWithoutIrn: cnNoIrn, notEnabled, findings, remarks,
  };
}
