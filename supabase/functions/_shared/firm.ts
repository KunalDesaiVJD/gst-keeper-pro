// The firm's name and e-mail for Edge Functions (white-label Phase 1, 14 Dec 2026).
// Read once per isolate from firm_profile (the Firm Admin's Settings > Firm profile)
// with the service key; until then, and where the read fails, a neutral default.
// Call `await loadFirm()` at the top of a handler that builds an e-mail or a prompt.
// Phase 2: it also reads this database's app address (tenant_instance.app_origin,
// writable only by tenant_instance_set in the SQL editor) for every link it e-mails.
import { setDocLinkOrigin } from './docLink.ts';
export interface Firm {
  name: string;
  shortName: string;
  designation: string;
  email: string;
  phone: string;
  team: string;
  loaded: boolean;
}

export const FIRM: Firm = {
  name: 'Your firm',
  shortName: 'Your firm',
  designation: 'Chartered Accountants',
  email: '',
  phone: '',
  team: 'Your firm (GST Team)',
  loaded: false,
};

let loadedAt = 0;
const TTL_MS = 5 * 60 * 1000;

// deno-lint-ignore no-explicit-any
export function setFirmFromRow(row: any): void {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const name = s(row?.name) || FIRM.name;
  const short = s(row?.short_name) || name;
  Object.assign(FIRM, {
    name,
    shortName: short,
    designation: s(row?.designation) || 'Chartered Accountants',
    email: s(row?.email).toLowerCase(),
    phone: s(row?.phone),
    team: `${short} (GST Team)`,
    loaded: true,
  });
  loadedAt = Date.now();
}

/** Reads firm_profile at most every 5 minutes. Never throws. */
export async function loadFirm(): Promise<Firm> {
  if (FIRM.loaded && Date.now() - loadedAt < TTL_MS) return FIRM;
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return FIRM;
  try {
    const r = await fetch(`${url}/rest/v1/tenant_instance?select=app_origin&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    const rows = r.ok ? await r.json() : [];
    if (Array.isArray(rows) && rows[0]?.app_origin) setDocLinkOrigin(String(rows[0].app_origin));
  } catch {
    // keep the last address; an empty one refuses reset links and leaves file links as they are
  }
  for (const cols of ['name,short_name,designation,email,phone', 'name,designation,email,phone']) {
    try {
      const r = await fetch(`${url}/rest/v1/firm_profile?select=${cols}&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
      });
      if (!r.ok) continue;
      const rows = await r.json();
      if (Array.isArray(rows) && rows[0]) setFirmFromRow(rows[0]);
      break;
    } catch {
      break;
    }
  }
  return FIRM;
}

/** The mailbox the firm sends from: the GRAPH_SENDER secret, else the firm e-mail. */
export const senderMailbox = (): string => Deno.env.get('GRAPH_SENDER') || FIRM.email;
