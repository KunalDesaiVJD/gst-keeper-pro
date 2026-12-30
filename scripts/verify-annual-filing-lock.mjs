// GSTR-9 / 9C filed only after the lock (docs/GSTR9_9C_WORKINGS.md §61): the pure rules.
// node --experimental-strip-types scripts/verify-annual-filing-lock.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../src/lib/gstr9/filingLock.ts';
let n = 0;
const t = (name, f) => { f(); n++; console.log('ok  ' + name); };
const now = Date.parse('2026-12-30T10:00:00Z');
const ex = (o = {}) => ({ id: 1, source: 'duty', reason: 'Last day, reviewer away', given_by_name: 'A', given_at: '2026-12-30T08:00:00Z', valid_until: '2027-01-01T08:00:00Z', revoked_at: null, ...o });

t('the rule starts with FY 2025-26', () => {
  assert.equal(L.lockRuleApplies('2024-25'), false); assert.equal(L.lockRuleApplies('2025-26'), true); assert.equal(L.lockRuleApplies('2026-27'), true); assert.equal(L.lockRuleApplies(''), false);
});
t('a live exception only: not over, not taken back, the newest', () => {
  assert.equal(L.liveException([], now), null);
  assert.equal(L.liveException([ex({ valid_until: '2026-12-30T09:00:00Z' })], now), null);
  assert.equal(L.liveException([ex({ revoked_at: '2026-12-30T09:00:00Z' })], now), null);
  assert.equal(L.liveException([ex(), ex({ id: 2, given_at: '2026-12-30T09:00:00Z' })], now).id, 2);
});
t('the JSON is held until the lock, or an exception', () => {
  assert.ok(L.filingHold('2025-26', false, null)); assert.equal(L.filingHold('2025-26', true, null), null);
  assert.equal(L.filingHold('2025-26', false, ex()), null); assert.equal(L.filingHold('2024-25', false, null), null);
});
t('papers of an open working say they are not for filing', () => {
  assert.equal(L.paperStatus('Prepared by R', '2025-26', false), 'Prepared by R (NOT LOCKED, not for filing)');
  assert.equal(L.paperStatus('Locked by M', '2025-26', true), 'Locked by M'); assert.equal(L.paperStatus('Preparing', '2024-25', false), 'Preparing');
});
t('marks: words and colours', () => {
  const m = (mark, exception = null) => ({ mark, exception });
  assert.deepEqual([L.lockMarkLabel(m('without_lock')), L.lockMarkTone(m('without_lock'))], ['Filed without lock', 'bad']);
  assert.deepEqual([L.lockMarkLabel(m('without_lock', { by: 'A', reason: 'x' })), L.lockMarkTone(m('without_lock', { by: 'A', reason: 'x' }))], ['Filed by exception', 'warn']);
  assert.deepEqual([L.lockMarkLabel(m('open_after_filing')), L.lockMarkTone(m('open_after_filing'))], ['Open after filing', 'warn']);
});
t('every way to the 9C JSON asks the lock on what the save left', () => {
  for (const f of ['src/components/gstr9/gstr9c/PortalJsonPart.tsx', 'src/components/gstr9/ExportMenu.tsx']) {
    const s = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    const hold = s.search(/filingHold\(financialYear, (r\.period\?\.status === 'locked'|isLocked), exception\)/);
    assert.ok(hold > 0 && hold < s.lastIndexOf('buildGstr9cPortalJson({') && hold > s.indexOf('ws.flush()'), f);
  }
});
console.log(`\n${n} checks passed.`);
