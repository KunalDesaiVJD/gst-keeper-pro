// node --experimental-strip-types supabase/functions/auth-session/test/totp.test.mjs
import assert from 'node:assert/strict';
import { base32Encode, base32Decode, codeAt, driftOf, matchStep, stepOf } from '../totp.ts';
const secret = base32Encode(new TextEncoder().encode('12345678901234567890'));
assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
assert.equal(new TextDecoder().decode(base32Decode(secret)), '12345678901234567890');
// RFC 6238 appendix B (SHA-1), last 6 digits.
for (const [t, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']]) {
  assert.equal(await codeAt(secret, stepOf(t * 1000)), code, `t=${t}`);
}
const now = 1234567890 * 1000;
assert.equal(await matchStep(secret, '005924', now, null), stepOf(now));
assert.equal(await matchStep(secret, '005924', now, stepOf(now)), null, 'a code is never accepted twice');
assert.equal(await matchStep(secret, '005924', now + 30_000, null), stepOf(now), 'one step of drift');
assert.equal(await matchStep(secret, '005924', now + 90_000, null), null);
assert.equal(await matchStep(secret, 'abc', now, null), null);
// driftOf: a code from a phone 3 minutes behind reads -6 steps; a code from nowhere near, null.
assert.equal(await driftOf(secret, '005924', now + 180_000), -6);
assert.equal(await driftOf(secret, '005924', now - 120_000), 4);
assert.equal(await driftOf(secret, '005924', now + 3_600_000), null);
assert.equal(await driftOf(secret, '005924', now), null, 'within one step is matchStep\'s, not drift');
console.log('totp: all checks pass');
