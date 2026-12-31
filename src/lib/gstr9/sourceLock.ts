// Figures that come from a source are changed only by holders of the duty
// edit_annual_source_figures (the Firm Admin on day one).
//
// Two kinds of figure in the workings are not typed by staff:
//  - portal data: the GSTR-9 system-computed figures and the as-filed GSTR-3B.
//    Anyone on staff can bring them in (pull or upload); typing over one —
//    which marks its path in PortalDoc.manual — needs the duty;
//  - figures the working fills in from another table or return, stored as an
//    override field that stays null while the filled-in figure is used.
//
// The database enforces the same list (annual_return_docs_source_lock in
// supabase/migrations/20261223150000_annual_return_source_duty.sql, the list in
// 20261224150000_annual_return_9c_t11_t16.sql) by the same
// duty of the signed-in person; keep the two in step.

import type { AnnualReturnDocs, DocKey } from './types';

/** The duty that changes a locked figure (Roles & Responsibilities; the Firm Admin on day one). */
export const SOURCE_EDITOR_DUTY = 'edit_annual_source_figures';
const SOURCE_DUTY_LABEL = 'Type over source figures';
const WHERE_TICKED = 'Settings › User Control › Roles & Responsibilities';

/** The locked fields of each sheet, as dot paths into the doc. */
export const LOCKED_FIELDS: Partial<Record<DocKey, readonly string[]>> = {
  portal: ['manual', 'f'],
  gstr9: ['t6A1', 't6G', 't7.s17_5', 't9Payable', 'r42.final7C', 'r42.final7D'],
  annexures: ['a3ExcessItc'],
  gstr9c: ['t5A', 't5OCg', 't5Q', 't7', 't7F', 't9', 't9Q', 't11Over', 't12A', 't12B', 't12C', 't16Over'],
  notice: ['deemedSupplies', 'unreturnedGoods', 'pendingDemands', 'prevYear8C', 'ineligible4D', 'itcUsed4A5', 'reversed4B2'],
};

/** What a locked figure is, for the messages ("figures from the portal"). */
export const LOCKED_WHAT: Partial<Record<DocKey, string>> = {
  portal: 'figures from the portal (GSTR-9 system-computed, as-filed GSTR-3B)',
  gstr9: 'GSTR-9 figures filled in from the portal, the GSTR-3B or the working',
  annexures: 'Annexure-3 figures filled in from GSTR-9',
  gstr9c: 'GSTR-9C figures filled in from GSTR-9, the audit report or the books',
  notice: 'notice-format figures filled in from GSTR-9, the GSTR-3B or Annexure-4',
};

const at = (doc: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), doc);

/** A value with its null leaves and empty objects removed (undefined when nothing is left), so "not typed" compares equal however it is spelt. */
const strip = (v: unknown): unknown => {
  if (v === null || v === undefined) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) return v;
  const out: Record<string, unknown> = {};
  Object.keys(v as Record<string, unknown>).sort().forEach((k) => {
    const s = strip((v as Record<string, unknown>)[k]);
    if (s !== undefined) out[k] = s;
  });
  return Object.keys(out).length ? out : undefined;
};

const same = (a: unknown, b: unknown) => JSON.stringify(strip(a)) === JSON.stringify(strip(b));

/** The locked fields (dot paths) a change from `before` to `after` touches; empty when none. */
export function lockedChanges<K extends DocKey>(key: K, before: AnnualReturnDocs[K] | undefined, after: AnnualReturnDocs[K] | undefined): string[] {
  const paths: string[] = [...(LOCKED_FIELDS[key] ?? [])];
  if (key === 'portal') {
    const typed = (d: unknown) => Object.keys((at(d, 'manual') as Record<string, unknown> | undefined) ?? {});
    paths.push(...new Set([...typed(before), ...typed(after)]));
  }
  return paths.filter((p) => !same(at(before, p), at(after, p)));
}

/**
 * Fields changed by holders of a named duty (not only the source editor). The GSTR-1A effect
 * (gstr9.g1a) changes the portal's Tables 4 and 5, so it is the duty GSTR-1A effect (the Firm
 * Admin and GST Managers on day one, Kunal, 11 Dec 2026). The database holds the same list by
 * level (annual_return_docs_role_lock, 20261211150000). An earlier FY's supplies taken off Tables 4 and 5
 * (gstr9.prevFy, 17 Dec 2026) likewise, under the duty Previous FY supplies in GSTR-9; the database holds both
 * by duty since 20261219110000. The client's decision not to pay the Rule 86B shortfall (gstr9.r86bClient, 25 Dec
 * 2026) under the duty Rule 86B: client's decision, held by the database since 20261225100000. The Rule 42 / 43 reversal
 * typed over the computed one (gstr9.r42.over42 / over43, 31 Dec 2026) under the duty Override Rule 42 / 43 reversal (20261231190000).
 */
export const DUTY_LOCKED_FIELDS: Partial<Record<DocKey, Record<string, string>>> = {
  gstr9: { g1a: 'edit_annual_gstr1a_effect', prevFy: 'edit_annual_prior_fy_supplies', addl: 'edit_annual_additional_liability', r86bClient: 'exempt_annual_rule86b', 'r42.over42': 'override_annual_rule4243', 'r42.over43': 'override_annual_rule4243' },
};

/** The duty-locked fields (dot paths) a change touches that this user may not make; empty when none. */
export function dutyLockedChanges<K extends DocKey>(key: K, before: AnnualReturnDocs[K] | undefined, after: AnnualReturnDocs[K] | undefined, can: (duty: string) => boolean): string[] {
  return Object.entries(DUTY_LOCKED_FIELDS[key] ?? {})
    .filter(([p, duty]) => !can(duty) && !same(at(before, p), at(after, p)))
    .map(([p]) => p);
}

/** May this user change the field? */
export const dutyMayEdit = (key: DocKey, path: string, can: (duty: string) => boolean): boolean =>
  can(DUTY_LOCKED_FIELDS[key]?.[path] ?? SOURCE_EDITOR_DUTY);

/** The message for a refused change. `duty` = the label the database named, when it refused another duty's field. */
export const lockedMessage = (key: DocKey, duty: string = SOURCE_DUTY_LABEL): string =>
  duty === SOURCE_DUTY_LABEL
    ? `Changing ${LOCKED_WHAT[key] ?? 'figures that come from a source'} needs the duty "${duty}" (${WHERE_TICKED}).`
    : `This change needs the duty "${duty}" (${WHERE_TICKED}).`;

/** Tooltips for a locked cell. */
export const LOCKED_TITLE = {
  portal: 'From the portal — locked. Pull or upload to bring in the portal figure; typing over it needs the duty Type over source figures.',
  filled: 'Filled in by the working — locked. Typing over it needs the duty Type over source figures.',
} as const;
