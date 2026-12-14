// The preliminary objections the firm's own data supports (§16 of
// docs/REPLY_FACTORY_POSITIONS.md): computed here from the context
// ai_assist_begin hands over (the notice, its section and year, the limitation
// dates of notice_limitation, the DIN, the case's other notices, the hearing),
// never invented by the model. "applies": the data shows it; "check": the data
// points to it and a person (or the model, against the notice's own text) must
// confirm it before it is raised.

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

export interface Objection {
  key: 'limitation' | 'wrong_section_74a' | 'din_missing' | 'drc01a_missing' | 'hearing_75_4' | 'demand_75_7' | 's74_particulars';
  applies: 'applies' | 'check';
  basis: string;
}

/** 73, 74 or 74A as the section text names it, wherever it stands (as notice_section_of). */
export function sectionOf(p: unknown): '73' | '74' | '74A' | null {
  const m = String(p ?? '').match(/(?:^|[^0-9])(74\s*A|73|74)(?![0-9])/i);
  return m ? (m[1].replace(/\s/g, '').toUpperCase() as '73' | '74' | '74A') : null;
}

/** The first year of a financial year text ('2019-20', 'FY 2019/20' → 2019). */
export function fyStart(p: unknown): number | null {
  const m = String(p ?? '').match(/((?:19|20)\d{2})/);
  return m ? Number(m[1]) : null;
}

const iso = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const longDate = (d: string | null): string => {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
};

// Forms a show cause, a scrutiny or an audit notice: the forms these objections are raised against.
const SCN_FORMS = new Set(['DRC-01', 'DRC-01A', 'ASMT-10', 'ADT-02', 'REG-17', 'REG-SCN', 'DRC-01B', 'DRC-01C', 'GST-SCN']);
const DEMAND_FORMS = new Set(['DRC-01', 'GST-SCN']);

export function computeObjections(ctx: J): Objection[] {
  const n = ctx?.notice ?? {};
  const form = String(n.form_code ?? '').toUpperCase();
  if (!SCN_FORMS.has(form)) return [];
  const out: Objection[] = [];
  const sec = sectionOf(n.section_of_law);
  const issued = iso(n.issue_date);
  const lim = ctx?.limitation && typeof ctx.limitation === 'object' ? ctx.limitation : null;
  const unconfirmed = lim && lim.confirmed === false ? ' (the limitation dates are not yet confirmed by a partner under Notices, Settings, Law rules)' : '';
  const fy = lim?.fy ?? n.financial_year ?? null;
  const today = iso(ctx?.today);

  if (DEMAND_FORMS.has(form) || form === 'DRC-01A') {
    if (lim && issued) {
      if (lim.regime === '74A') {
        if (sec === '73' || sec === '74') {
          out.push({ key: 'wrong_section_74a', applies: 'applies',
            basis: `The notice invokes section ${sec} for the financial year ${fy}, a year for which proceedings lie under section 74A (financial year 2024/25 onwards).` });
        }
        const by = iso(lim.scn_by);
        if (by && issued > by) {
          out.push({ key: 'limitation', applies: 'applies',
            basis: `The notice is dated ${longDate(issued)}, after ${longDate(by)}, the last date for a show cause notice for the financial year ${fy} under section 74A(2)${unconfirmed}.` });
        }
      } else {
        const s73 = iso(lim.s73_scn_by);
        const s74 = iso(lim.s74_scn_by);
        if (sec === '73' && s73 && issued > s73) {
          out.push({ key: 'limitation', applies: 'applies',
            basis: `The notice under section 73 is dated ${longDate(issued)}, after ${longDate(s73)}, the last date for a show cause notice for the financial year ${fy} under section 73(2) read with section 73(10)${lim.s73_basis ? ` (${lim.s73_basis})` : ''}${unconfirmed}.` });
        } else if (sec === '74' && s74 && issued > s74) {
          out.push({ key: 'limitation', applies: 'applies',
            basis: `The notice under section 74 is dated ${longDate(issued)}, after ${longDate(s74)}, the last date for a show cause notice for the financial year ${fy} under section 74(2) read with section 74(10)${unconfirmed}.` });
        } else if (!sec && s73 && issued > s73) {
          out.push({ key: 'limitation', applies: 'check',
            basis: `The notice names no section; it is dated ${longDate(issued)}, after ${longDate(s73)}, the last date for a show cause notice under section 73 for the financial year ${fy}${unconfirmed}. It is time barred if the proceedings are under section 73.` });
        }
      }
    }
  }

  if (!String(n.din ?? '').trim()) {
    out.push({ key: 'din_missing', applies: 'check',
      basis: 'No Document Identification Number is recorded for this notice. Confirm on the notice itself before raising it: a communication without a DIN where one is required is invalid and deemed never issued.' });
  }

  if (form === 'DRC-01') {
    const priors: J[] = Array.isArray(ctx?.case_notices) ? ctx.case_notices : [];
    if (!priors.some((p) => String(p?.form_code ?? '').toUpperCase() === 'DRC-01A')) {
      out.push({ key: 'drc01a_missing', applies: 'check',
        basis: 'No intimation in FORM GST DRC 01A is on record in this case. Raise it only where the law in force for the period required the pre show cause consultation under rule 142(1A).' });
    }
    out.push({ key: 'demand_75_7', applies: 'applies',
      basis: `Section 75(7): no demand can be confirmed in excess of the amount specified in the notice${ctx?.reply_facts?.demand_total_figure ? ` (${ctx.reply_facts.demand_total_figure})` : ''} or on grounds other than those specified in it.` });
    if (sec === '74') {
      out.push({ key: 's74_particulars', applies: 'check',
        basis: 'The notice invokes section 74: check that it states specific facts of fraud, wilful misstatement or suppression of facts to evade tax; a bare invocation does not sustain the extended period.' });
    }
  }

  const hearing = iso(n.hearing_date);
  if (hearing && today && hearing < today) {
    out.push({ key: 'hearing_75_4', applies: 'check',
      basis: `A personal hearing was fixed on ${longDate(hearing)}, a date that has passed. If no hearing was in fact given, section 75(4) requires one before any adverse order.` });
  }
  return out;
}

export function objectionsForPrompt(list: Objection[]): string {
  if (!list.length) return 'Objections the data supports: none found in the data; raise an objection only where the notice or a document clearly bears it out, and say so in basis.';
  return ['Objections the data supports (include each marked "applies"; consider each marked "check" against the notice):',
    ...list.map((o) => `- ${o.key} [${o.applies}]: ${o.basis}`)].join('\n');
}
