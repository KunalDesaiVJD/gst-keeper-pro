// The firm's name, logo and contact details, kept once (white-label Phase 1,
// 14 Dec 2026). The database row `firm_profile` is the source; the Firm Admin
// edits it in Settings > Firm profile (firm_profile_save). Every screen, export
// and e-mail reads BRAND (or the REPORT_FIRM / FIRM / GST_FIRM views over it),
// never a typed firm name. docs/WHITE_LABEL.md, Phase 1.
//
// Pure state: no React, no Supabase, so pure engines and the verify scripts
// can import it. Loading is src/lib/firmBrandLoad.ts, the hook useFirmBrand.
// loadFirmBrand() runs before the app first renders (main.tsx): the copy cached
// in localStorage is used at once and the database row replaces it when it comes.

export interface FirmBrand {
  name: string;
  shortName: string;
  designation: string;
  frn: string;
  address: string;
  city: string;
  email: string;
  phone: string;
  website: string;
  partner: string;
  membershipNo: string;
  grievanceName: string;
  grievanceEmail: string;
  productName: string;
  /** data:image/png|jpeg;base64,… or '' when the firm has none. */
  logo: string;
  logoWidth: number;
  logoHeight: number;
  /** Square mark for the collapsed sidebar and the browser tab, or ''. */
  icon: string;
  /** The firm's own e-mail domains (staff addresses), lower case. */
  emailDomains: string[];
  /** True once the database row has been read (not the neutral default). */
  loaded: boolean;
}

/** What a database with no profile shows: nobody's firm. */
const NEUTRAL: FirmBrand = {
  name: 'Your firm',
  shortName: 'Your firm',
  designation: 'Chartered Accountants',
  frn: '',
  address: '',
  city: '',
  email: '',
  phone: '',
  website: '',
  partner: '',
  membershipNo: '',
  grievanceName: '',
  grievanceEmail: '',
  productName: 'GST Keeper',
  logo: '',
  logoWidth: 0,
  logoHeight: 0,
  icon: '',
  emailDomains: [],
  loaded: false,
};

const CACHE_KEY = 'gstk_brand';

/** The live brand. Mutated in place, so modules holding it see every update. */
export const BRAND: FirmBrand = { ...NEUTRAL, ...readCache() };

const listeners = new Set<() => void>();
let version = 0;

function readCache(): Partial<FirmBrand> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CACHE_KEY) : null;
    return raw ? (JSON.parse(raw) as Partial<FirmBrand>) : {};
  } catch {
    return {};
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function brandFromRow(row: any): FirmBrand {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const name = s(row?.name) || NEUTRAL.name;
  const email = s(row?.email).toLowerCase();
  const domains: string[] = Array.isArray(row?.email_domains) && row.email_domains.length
    ? row.email_domains.map((d: string) => String(d).toLowerCase())
    : email.includes('@') ? [email.split('@')[1]] : [];
  const hasLogo = s(row?.logo_data).startsWith('data:image/') && Number(row?.logo_width) > 0 && Number(row?.logo_height) > 0;
  return {
    name,
    shortName: s(row?.short_name) || name,
    designation: s(row?.designation) || NEUTRAL.designation,
    frn: s(row?.frn),
    address: s(row?.address),
    city: s(row?.city),
    email,
    phone: s(row?.phone),
    website: s(row?.website),
    partner: s(row?.partner_name),
    membershipNo: s(row?.partner_membership_no),
    grievanceName: s(row?.grievance_name),
    grievanceEmail: s(row?.grievance_email),
    productName: s(row?.product_name) || NEUTRAL.productName,
    logo: hasLogo ? s(row.logo_data) : '',
    logoWidth: hasLogo ? Number(row.logo_width) : 0,
    logoHeight: hasLogo ? Number(row.logo_height) : 0,
    icon: s(row?.icon_data).startsWith('data:image/') ? s(row.icon_data) : '',
    emailDomains: domains,
    loaded: true,
  };
}

export function setFirmBrand(next: FirmBrand): void {
  Object.assign(BRAND, next);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    // A full localStorage (a large logo) only costs the next start a fetch.
  }
  applyDocumentBrand();
  version += 1;
  listeners.forEach((l) => l());
}

/** The tab title and icon follow the firm. */
export function applyDocumentBrand(): void {
  if (typeof document === 'undefined') return;
  document.title = BRAND.loaded ? `${BRAND.shortName} - ${BRAND.productName}` : BRAND.productName;
  if (BRAND.icon) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = BRAND.icon;
  }
}

/** Subscribe to brand changes (useFirmBrand). */
export function subscribeFirmBrand(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
export const firmBrandVersion = (): number => version;

/** Width / height of the logo; 0 when the firm has none. */
export function logoAspect(): number {
  return BRAND.logoWidth > 0 && BRAND.logoHeight > 0 ? BRAND.logoWidth / BRAND.logoHeight : 0;
}

/** Is this one of the firm's own staff e-mail addresses (its domains or their sub-domains)? */
export function isFirmEmailDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase();
  return !!d && BRAND.emailDomains.some((f) => d === f || d.endsWith(`.${f}`));
}

/** The " (GST Team)" signature used on reminder and notice e-mails. */
export function firmTeamName(): string {
  return `${BRAND.shortName} (GST Team)`;
}
