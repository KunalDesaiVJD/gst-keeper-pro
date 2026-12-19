// node --experimental-strip-types supabase/functions/push-notify/test/webpush.test.mjs [path to http_ece]
// Round trip: our aes128gcm body decrypted as a browser would (RFC 8291), and
// the VAPID JWT verified with the public key.
import assert from 'node:assert/strict';
import { createECDH, randomBytes, webcrypto } from 'node:crypto';
import { createRequire } from 'node:module';
import { b64urlDecode, b64urlEncode, encryptPayload, vapidAuthorization, vapidLooksRight } from '../webpush.ts';

const require = createRequire(import.meta.url);
const ecePath = process.argv[2];

// The receiving browser's keys.
const ua = createECDH('prime256v1');
ua.generateKeys();
const authSecret = randomBytes(16);
const p256dh = b64urlEncode(new Uint8Array(ua.getPublicKey()));
const msg = JSON.stringify({ title: 'Notice due tomorrow', body: 'DRC-01 · Client', url: '/notices/x' });
const body = await encryptPayload(p256dh, b64urlEncode(new Uint8Array(authSecret)), new TextEncoder().encode(msg));

if (ecePath) {
  const ece = require(ecePath);
  const plain = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: ua, authSecret });
  assert.equal(plain.toString('utf8'), msg);
  console.log('aes128gcm: decrypted by http_ece');
} else {
  console.log('aes128gcm: skipped (pass the path of http_ece)');
}

// VAPID
const kp = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await webcrypto.subtle.exportKey('jwk', kp.privateKey);
const pubRaw = new Uint8Array(await webcrypto.subtle.exportKey('raw', kp.publicKey));
const vapid = { publicKey: b64urlEncode(pubRaw), privateKey: jwk.d, subject: 'mailto:alerts@example.com' };
assert.ok(vapidLooksRight(vapid));
assert.ok(!vapidLooksRight({ ...vapid, privateKey: 'x' }));
const auth = await vapidAuthorization('https://push.example.net/send/abc', vapid);
const m = auth.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
assert.ok(m, auth);
const ok = await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, b64urlDecode(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`));
assert.ok(ok, 'VAPID signature verifies');
const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(m[2])));
assert.equal(claims.aud, 'https://push.example.net');
assert.equal(m[4], vapid.publicKey);
console.log('vapid: signature and claims ok');
