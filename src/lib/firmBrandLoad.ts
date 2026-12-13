// Reads firm_profile into BRAND (src/lib/firmBrand.ts). White-label Phase 1.
import { useSyncExternalStore } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { applyDocumentBrand, BRAND, brandFromRow, firmBrandVersion, setFirmBrand, subscribeFirmBrand, type FirmBrand } from '@/lib/firmBrand';

export const FIRM_PROFILE_COLUMNS =
  'name, short_name, designation, frn, address, city, email, phone, website, partner_name, partner_membership_no, ' +
  'grievance_name, grievance_email, product_name, logo_data, logo_width, logo_height, icon_data, email_domains, updated_at, updated_by';

const BASE_COLUMNS =
  'name, designation, frn, address, city, email, phone, partner_name, partner_membership_no, grievance_name, grievance_email';

let inflight: Promise<void> | null = null;

/** Reads firm_profile (public read). Never throws: the cache or default stands. */
export function loadFirmBrand(): Promise<void> {
  if (!inflight) {
    inflight = (async () => {
      try {
        let { data, error } = await supabase.from('firm_profile' as never).select(FIRM_PROFILE_COLUMNS).maybeSingle();
        // A database not yet given 20261214100000 has only the original columns.
        if (error) ({ data, error } = await supabase.from('firm_profile' as never).select(BASE_COLUMNS).maybeSingle());
        if (!error && data) setFirmBrand(brandFromRow(data));
      } catch {
        // offline: keep what we have
      } finally {
        inflight = null;
      }
    })();
  }
  return inflight;
}

/** Waits for the brand at most `ms` (the cached copy renders meanwhile). */
export async function loadFirmBrandWithin(ms: number): Promise<void> {
  applyDocumentBrand();
  await Promise.race([loadFirmBrand(), new Promise<void>((r) => setTimeout(r, ms))]);
}

/** The brand for a component; re-renders when the Firm Admin saves. */
export function useFirmBrand(): FirmBrand {
  useSyncExternalStore(subscribeFirmBrand, firmBrandVersion, firmBrandVersion);
  return BRAND;
}
