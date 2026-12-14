// The CAPTCHA service key for GST Keeper Helper PCs (20261218100000_helper_captcha_key.sql).
// Saved and removed here by a person holding the duty helper_captcha_key_manage,
// with their own password; kept in Supabase Vault; read only by a paired Helper
// PC (x-gst-device), never sent back to the browser: only its masked form.
import { supabase } from '@/integrations/supabase/client';

export interface HelperCaptchaKeyStatus {
  saved: boolean;
  provider: string | null;
  masked: string | null;
  saved_by_name: string | null;
  saved_at: string | null;
  last_device_read: string | null;
  devices_read: number;
}

const MISSING = 'The database does not have the Helper CAPTCHA key yet: run its SQL (RUN_THIS_helper_captcha_key.sql) first.';

function fail(error: { code?: string; message?: string } | null): never {
  if (error && (error.code === 'PGRST202' || /could not find the function/i.test(error.message || ''))) throw new Error(MISSING);
  throw new Error(error?.message || 'The server could not be reached. Try again.');
}

export const looksLikeCaptchaKey = (s: string): boolean => s.trim().length >= 8 && s.trim().length <= 500 && !/\s/.test(s.trim());

export async function loadHelperCaptchaKeyStatus(): Promise<HelperCaptchaKeyStatus> {
  const { data, error } = await supabase.rpc('helper_captcha_key_status' as never);
  if (error) fail(error);
  return data as unknown as HelperCaptchaKeyStatus;
}

export async function saveHelperCaptchaKey(provider: string, key: string, password: string): Promise<HelperCaptchaKeyStatus> {
  const { data, error } = await supabase.rpc('helper_captcha_key_save' as never,
    { p_provider: provider.trim() || null, p_key: key.trim(), p_password: password } as never);
  if (error) fail(error);
  return data as unknown as HelperCaptchaKeyStatus;
}

export async function removeHelperCaptchaKey(password: string): Promise<HelperCaptchaKeyStatus> {
  const { data, error } = await supabase.rpc('helper_captcha_key_remove' as never, { p_password: password } as never);
  if (error) fail(error);
  return data as unknown as HelperCaptchaKeyStatus;
}
