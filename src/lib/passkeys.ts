// Face ID / fingerprint passkeys (the phone app Phase 6, 19 Dec 2026; Edge
// Function auth-session 1.3.0, migration 20261220060000; docs/LOGIN_SECURITY.md §11).
//
// A passkey (WebAuthn platform authenticator: Face ID, Touch ID, Android
// fingerprint, Windows Hello) never signs anyone in: the password and the
// authenticator code are still asked at sign-in. Inside a live session it
// unlocks the idle lock, and confirms a sign-off or a password re-prompt: the
// confirmation is a token ('gstk-pk1.…', 2 minutes, spent once) that the
// database's re-prompting functions take in place of the password. The
// password always stays available.
import {
  browserSupportsWebAuthn, platformAuthenticatorIsAvailable, startAuthentication, startRegistration,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { authSessionCall, deviceId } from '@/lib/authSession';

/** localStorage: the user id that set up a passkey in this browser (a hint; the server decides). */
const HERE_KEY = 'gstk_passkey_user';
/** localStorage: users already offered Face ID set-up on this device. */
const PROMPTED_KEY = 'gstk_passkey_prompted';

export type Passkey = {
  id: string; userKind: 'staff' | 'client'; userId: string; name: string | null; label: string | null;
  deviceClass: 'desktop' | 'phone'; createdAt: string; lastUsedAt: string | null; revokedAt: string | null;
  thisDevice: boolean; rpId: string;
};

/** "Face ID" on an iPhone / iPad, "Touch ID" on a Mac, "Windows Hello" on Windows, "fingerprint" elsewhere. */
export function biometricName(ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''): string {
  if (/iPhone|iPad/.test(ua)) return 'Face ID';
  if (/Mac OS X/.test(ua) && !/Mobile/.test(ua)) return 'Touch ID';
  if (/Windows/.test(ua)) return 'Windows Hello';
  return 'fingerprint';
}

let supportCache: Promise<boolean> | null = null;
/** Whether this browser has a platform authenticator (Face ID, fingerprint, Windows Hello). */
export function passkeysSupported(): Promise<boolean> {
  if (!supportCache) {
    supportCache = (async () => {
      try {
        if (!browserSupportsWebAuthn() || !window.isSecureContext) return false;
        return await platformAuthenticatorIsAvailable();
      } catch {
        return false;
      }
    })();
  }
  return supportCache;
}

const hereHint = (userId: string, on: boolean) => {
  try {
    if (on) localStorage.setItem(HERE_KEY, userId);
    else if (localStorage.getItem(HERE_KEY) === userId) localStorage.removeItem(HERE_KEY);
  } catch { /* storage unavailable */ }
};
/** Quick hint (no network): this user set up a passkey in this browser. */
export function passkeyHintHere(userId: string | null | undefined): boolean {
  try { return !!userId && localStorage.getItem(HERE_KEY) === userId; } catch { return false; }
}

/** How many live passkeys the person has here, and whether one was made on this device. */
export async function passkeyStatus(): Promise<{ count: number; onThisDevice: boolean }> {
  return authSessionCall('passkey_status', { deviceId: deviceId() });
}

/** Whether Face ID / fingerprint can unlock or confirm for this person on this device (server check). */
export async function passkeyReadyHere(userId: string | null | undefined): Promise<boolean> {
  if (!userId || !(await passkeysSupported())) return false;
  try {
    return (await passkeyStatus()).onThisDevice;
  } catch {
    return passkeyHintHere(userId);
  }
}

/** Sets up Face ID / fingerprint on this device: the password once, then the device's own prompt. */
export async function registerPasskey(password: string, userId: string, label?: string): Promise<Passkey> {
  const { options } = await authSessionCall<{ options: PublicKeyCredentialCreationOptionsJSON }>(
    'passkey_register_options', { password, deviceId: deviceId(), label: label ?? null });
  const response = await startRegistration({ optionsJSON: options });
  const r = await authSessionCall<{ passkey: Passkey }>('passkey_register', { response, deviceId: deviceId(), label: label ?? null });
  hereHint(userId, true);
  return r.passkey;
}

async function assertion(purpose: 'unlock' | 'confirm') {
  const { options } = await authSessionCall<{ options: PublicKeyCredentialRequestOptionsJSON }>(
    'passkey_auth_options', { purpose, deviceId: deviceId() });
  return startAuthentication({ optionsJSON: options });
}

/** Unlocks the idle lock of this session with Face ID / fingerprint. */
export async function unlockWithPasskey(): Promise<void> {
  const response = await assertion('unlock');
  await authSessionCall('passkey_unlock', { response, deviceId: deviceId() });
}

/** Face ID / fingerprint for a sign-off or a password re-prompt; resolves with the confirmation token. */
export async function confirmWithPasskey(purpose: string): Promise<string> {
  const response = await assertion('confirm');
  const r = await authSessionCall<{ confirmToken: string }>('passkey_confirm', { response, purpose, deviceId: deviceId() });
  return r.confirmToken;
}

/** The password fallback of a confirmation: the same kind of token. */
export async function confirmWithPassword(password: string, purpose: string): Promise<string> {
  const r = await authSessionCall<{ confirmToken: string }>('password_confirm', { password, purpose });
  return r.confirmToken;
}

/** The person's own passkeys; with `all`, everyone's (duty view_signin_security). */
export async function listPasskeys(all = false): Promise<{ passkeys: Passkey[]; canManage: boolean }> {
  return authSessionCall('passkey_list', { all, deviceId: deviceId() });
}

export async function revokePasskey(p: Passkey, myUserId: string): Promise<void> {
  await authSessionCall('passkey_revoke', { id: p.id });
  if (p.thisDevice && p.userId === myUserId) hereHint(myUserId, false);
}

/** A cancelled or timed-out device prompt (not an error to show loudly). */
export function isPasskeyCancel(e: unknown): boolean {
  const name = (e as { name?: string })?.name ?? '';
  const code = (e as { code?: string })?.code ?? '';
  return name === 'NotAllowedError' || name === 'AbortError' || code === 'ERROR_CEREMONY_ABORTED';
}

/** A message for a failed passkey step. */
export function passkeyErrorMessage(e: unknown): string {
  if (isPasskeyCancel(e)) return `${biometricName()} was cancelled.`;
  if ((e as { name?: string })?.name === 'InvalidStateError') return 'This device already has your passkey.';
  return e instanceof Error && e.message ? e.message : 'Face ID / fingerprint did not work. Use your password.';
}

/** The one-time "Set up Face ID" offer after a phone sign-in: asked once per person per device. */
export function passkeyPrompted(userId: string): boolean {
  try { return (localStorage.getItem(PROMPTED_KEY) ?? '').split(',').includes(userId); } catch { return true; }
}
export function markPasskeyPrompted(userId: string): void {
  try {
    const list = (localStorage.getItem(PROMPTED_KEY) ?? '').split(',').filter(Boolean);
    if (!list.includes(userId)) localStorage.setItem(PROMPTED_KEY, [...list, userId].slice(-20).join(','));
  } catch { /* storage unavailable */ }
}
