// TOTP (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), the codes Google
// Authenticator, Microsoft Authenticator and every other authenticator app show.

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new 160-bit secret, base32. */
export function newSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

export async function codeAt(secret: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  let x = step;
  for (let i = 7; i >= 0; i--) { msg[i] = x & 255; x = Math.floor(x / 256); }
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

export const stepOf = (ms: number) => Math.floor(ms / 1000 / 30);

/**
 * The step a code matches, within one step either side (phone clocks drift),
 * and only after the last step accepted: a code is never accepted twice.
 */
export async function matchStep(secret: string, code: string, nowMs: number, lastStep: number | null): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepOf(nowMs);
  for (const s of [now, now - 1, now + 1]) {
    if (lastStep !== null && s <= lastStep) continue;
    if (await codeAt(secret, s) === code) return s;
  }
  return null;
}

/**
 * Never accepts anything: for a code that did not match, the number of
 * 30-second steps the phone is off by (within +/- range), so the message can
 * say the phone's clock is wrong rather than leave the person guessing.
 * null = the code is from no step near now (another account in the app, or a
 * key typed wrongly).
 */
export async function driftOf(secret: string, code: string, nowMs: number, range = 20): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepOf(nowMs);
  for (let d = 2; d <= range; d++) {
    if (await codeAt(secret, now + d) === code) return d;
    if (await codeAt(secret, now - d) === code) return -d;
  }
  return null;
}

export function otpauthUri(issuer: string, account: string, secret: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
