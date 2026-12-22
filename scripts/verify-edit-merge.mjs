#!/usr/bin/env node
// Checks that a screen being typed in never loses the typing, and never saves
// over another person's work (docs/LIVE_UPDATES.md; src/lib/editMerge.ts and
// the sheets built on it). The two faults found on 22 Dec 2026 come first:
//  a) the GST update sheet's Save wrote every loaded row, so it put rows that
//     others had changed or deleted since back to what it had loaded;
//  b) ITC Summary's refresh replaced figures typed but not saved.
// The pure parts and the sheet's writes (on an in-memory table) are run; the
// screens' wiring is read from their source.
//
//   node scripts/verify-edit-merge.mjs
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const src = (p) => readFileSync(path.join(root, 'src', p), 'utf8');
let bad = 0;
const ok = (name, pass, got) => {
  if (!pass) bad += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${pass || got === undefined ? '' : `: ${JSON.stringify(got)}`}`);
};

// An in-memory table with just the calls the sheet's writes make.
const db = { gst_running_updates: [], gst_update_row_versions: [] };
let clock = 100;
globalThis.__sb = { from(table) {
  const f = []; let op = null; let body = null;
  const run = () => {
    const hit = db[table].filter((r) => f.every(([k, v]) => (r[k] ?? null) === v));
    if (op === 'delete') { db[table] = db[table].filter((r) => !hit.includes(r)); return { data: hit, error: null }; }
    if (op === 'update') { hit.forEach((r) => Object.assign(r, body, { updated_at: `t${clock += 1}` })); return { data: hit, error: null }; }
    const made = [].concat(body).map((r) => ({ id: `n${clock += 1}`, ...r }));
    db[table].push(...made);
    return { data: made, error: null };
  };
  const q = {
    update: (b) => { op = 'update'; body = b; return q; }, delete: () => { op = 'delete'; return q; }, insert: (b) => { op = 'insert'; body = b; return q; },
    eq: (k, v) => { f.push([k, v]); return q; }, is: (k, v) => { f.push([k, v]); return q; }, select: () => q,
    single: async () => { const r = run(); return { data: r.data[0], error: null }; },
    then: (a, b) => Promise.resolve(run()).then(a, b),
  };
  return q;
} };

const out = await build({
  stdin: {
    contents: ['editMerge', 'runningUpdateSheet', 'gstRunningUpdateWrites', 'itcSummaryMerge', 'rcmSheet', 'gstr1/manualSheet', 'import2bLive']
      .map((m) => `export * from '@/lib/${m}';`).join('\n'),
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
  plugins: [{ name: 'alias', setup(b) {
    b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 'sb', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const supabase = globalThis.__sb;' }));
    b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
  } }],
});
const m = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
const none = new Set();

// a) the GST update sheet
const dbRow = (id, o = {}) => ({ id, client_id: 'c', update_type: 'Claim ITC', matter_brief: id, cgst: 10, remarks: '', updated_at: `t-${id}`, ...o });
db.gst_running_updates = ['1', '2', '3', '4', '5'].map((i) => dbRow(i));
const read = () => db.gst_running_updates.map((r) => m.toSheetRow(r));
const base = read();
// The user: types in 1, deletes 3, adds one, deletes 5. Row 2 is never touched.
const screen = [{ ...m.toSheetRow(dbRow('n')), id: undefined, tempKey: 'k', isNew: true }, ...base.filter((r) => r.id !== '3' && r.id !== '5').map((r) => (r.id === '1' ? { ...r, cgst: 99 } : r))];
const plan = m.planSheet(base, screen);
ok('a: Save writes only the changed row, and of it only the changed column', plan.updates.length === 1 && plan.updates[0].fields.join() === 'cgst', plan.updates);
ok('a: one insert, two deletes', plan.inserts.length === 1 && plan.deletes.length === 2);
// Someone else meanwhile: changes 2 and 5, deletes 4.
const by = (id) => db.gst_running_updates.find((r) => r.id === id);
Object.assign(by('2'), { cgst: 55, updated_at: 'theirs' });
Object.assign(by('5'), { remarks: 'theirs', updated_at: 'theirs' });
db.gst_running_updates = db.gst_running_updates.filter((r) => r.id !== '4');
const res = await m.writeRunningUpdates(plan, 'me');
ok('a: the other person\'s change to an untouched row stands', by('2').cgst === 55, by('2'));
ok('a: a row they deleted is not put back', !by('4'));
ok('a: my change is saved', by('1').cgst === 99);
ok('a: my delete goes through; one of a row changed meanwhile does not, and is named', !by('3') && !!by('5') && res.stale.map((r) => r.id).join() === '5', res.stale);
ok('a: the new row is saved once, with its id', res.inserted.size === 1 && !!res.inserted.get('k').id);
Object.assign(by('1'), { cgst: 7, updated_at: 'theirs2' });
const late = await m.writeRunningUpdates({ inserts: [], deletes: [], updates: [{ row: { ...res.updated[0], cgst: 1 }, was: res.updated[0], fields: ['cgst'] }] }, 'me');
ok('a: an edit of a row changed at the very moment of the Save writes nothing', by('1').cgst === 7 && late.stale.length === 1);

const theirs = base.map((r) => (r.id === '1' ? { ...r, cgst: 20, sgst: 3 } : r)).filter((r) => r.id !== '2');
const mine = base.map((r) => (r.id === '1' ? { ...r, cgst: 99 } : r.id === '2' ? { ...r, matter_brief: 'typed' } : r));
const mg = m.mergeSheet(base, mine, theirs, none);
const one = mg.rows.find((r) => r.id === '1');
ok('a: a refresh keeps the typed figure, takes the untouched one, asks about the clash', one.cgst === 99 && one.sgst === 3 && [...mg.conflicts].join() === '1:cgst', [...mg.conflicts]);
ok('a: a row edited here and deleted there stays, named', mg.gone.join() === '2' && mg.rows.some((r) => r.id === '2'));
ok('a: such a row is never written without a choice', m.planSheet(theirs, mg.rows).updates.every((u) => u.row.id !== '2') && m.sheetUnsaved(theirs, mg.rows));
ok('a: a second refresh does not forget the open choice', m.mergeSheet(theirs, mg.rows, theirs, mg.conflicts).conflicts.has('1:cgst'));
ok('a: Take theirs', m.takeTheirs(one, theirs[0], mg.conflicts).cgst === 20);
const back = m.mergeSheet(base, base.filter((r) => r.id !== '1'), theirs, none);
ok('a: a row removed here but changed there comes back, named', back.back.join() === '1');
ok('a: a row removed here and unchanged there stays removed', !m.mergeSheet(base, base.filter((r) => r.id !== '3'), theirs, none).rows.some((r) => r.id === '3'));

// b) ITC Summary
const r = (srNo, igst, o = {}) => ({ srNo, particular: srNo, igst, cgst: 0, sgst: 0, reasons: '', ...o });
const doc = (a, b, auto = 5, d12 = 0) => ({ section4A: [r('1', a), r('5.1', auto, { isAutoLinked: true })], section4B: [r('1', b)], section4D: [r('1', d12), r('1.1', 0), r('1.2', d12)] });
const o = { computed4B: false };
const saved = doc(1, 2);
const shown = doc(1, 2, 80); // 5.1 linked live to 80; saved copy still says 5
const typed = doc(100, 2, 80);
let itc = m.mergeItc({ base: shown, mine: typed, theirs: doc(1, 9), saved, open: none }, o);
ok('b: typing is kept, a figure they changed and I did not updates', itc.data.section4A[0].igst === 100 && itc.data.section4B[0].igst === 9 && itc.conflicts.size === 0, itc.data);
ok('b: an auto-linked figure is neither replaced by the saved copy nor asked about', itc.data.section4A[1].igst === 80);
ok('b: still unsaved after the refresh', m.rowUnsaved('section4A', itc.data.section4A[0], itc.base.section4A[0], o));
ok('b: not unsaved where nothing was typed, auto rows included', !m.rowUnsaved('section4B', itc.data.section4B[0], itc.base.section4B[0], o) && !m.rowUnsaved('section4A', itc.data.section4A[1], itc.base.section4A[1], o));
itc = m.mergeItc({ base: shown, mine: typed, theirs: doc(50, 2), saved, open: none }, o);
ok('b: the same figure changed by both is asked about, with both values', itc.data.section4A[0].igst === 100 && [...itc.conflicts].join() === 'section4A|0|igst'
  && m.itcConflictRows(itc.data, itc.base, itc.conflicts)[0].fields[0].theirs === 50);
ok('b: Take theirs', m.takeItcRow(itc.data, itc.base, itc.conflicts, 'section4A|0').section4A[0].igst === 50);
ok('b: a proposed 4D(1.2) is kept when their save left it alone', m.mergeItc({ base: doc(1, 2, 80, 30), mine: doc(1, 2, 80, 30), theirs: doc(1, 9), saved, open: none }, o).data.section4D[2].igst === 30);
ok('b: a No-ITC builder\'s worked-out 4(B) figures are never merged', m.mergeItc({ base: shown, mine: shown, theirs: doc(1, 9), saved, open: none }, { computed4B: true }).data.section4B[0].igst === 2);

// RCM
const cellRow = (id, head, month, v, o2 = {}) => ({ id, master_id: null, particulars: head, rate: '18', supply_type: 'Intra', month, taxable_value: v, updated_at: `t${id}`, ...o2 });
const rb = m.rcmBase([cellRow('1', 'Rent', 'Nov-26', 10), cellRow('2', 'Rent', 'Dec-26', 20), cellRow('3', 'Legal', 'Nov-26', 5)]);
const typedRcm = rb.rows.map((x) => (x.particulars === 'Rent' ? { ...x, monthlyValues: { ...x.monthlyValues, 'Nov-26': 11 } } : x));
const rp = m.planRcm(rb, typedRcm);
ok('RCM: Save writes the one figure typed, nothing else', rp.updates.length === 1 && rp.updates[0].ref.id === '1' && rp.updates[0].ref.updated_at === 't1' && !rp.inserts.length && !rp.deletes.length, rp);
const rt = m.rcmBase([cellRow('1', 'Rent', 'Nov-26', 12), cellRow('2', 'Rent', 'Dec-26', 25)]);
const rm = m.mergeRcm(rb, typedRcm, rt, none);
ok('RCM: another month follows, the same figure is asked about, a removed head goes', rm.rows[0].monthlyValues['Dec-26'] === 25 && rm.rows[0].monthlyValues['Nov-26'] === 11 && rm.conflicts.size === 1 && rm.rows.length === 1, rm.rows);

// GSTR-1 manual entries
const e = (id, inv, v) => ({ id, lid: id, section: 'b2b', updated_at: 't', inv, v });
const mb = { rows: [e('1', 'A', 1), e('2', 'B', 2)], saved: true };
const mm = m.mergeManual(mb, [e('1', 'A', 9), mb.rows[1]], { rows: [e('1', 'A', 4), e('2', 'B', 5), e('3', 'C', 3)], saved: true }, none);
ok('GSTR-1: typing kept and asked about, their other rows come in', mm.rows.map((x) => x.v).join() === '9,5,3' && [...mm.open].join() === '1:v', mm.rows);
ok('GSTR-1: a month imported again is one whole choice', m.mergeManual(mb, [e('1', 'A', 9)], { rows: [e('9', 'Z', 1)], saved: false }, none).replaced);

// Import 2B
const d = (id, a) => ({ id, itc_action: a });
const sc = m.stagedDocConflicts({ shown: [d('1', null), d('2', null), d('3', null)], read: [d('1', 'RECLAIM'), d('2', null)], staged: { 1: 'INELIGIBLE', 2: 'INELIGIBLE', 3: 'INELIGIBLE' }, open: none });
ok('Import 2B: a pick on a document treated by someone meanwhile waits for a choice', [...sc.open].join() === '1' && sc.gone.join() === '3', sc);

// Wiring
const sheet = src('pages/GSTRunningUpdatePage.tsx');
ok('the update sheet saves through planSheet / writeRunningUpdates', sheet.includes('planSheet(') && sheet.includes('writeRunningUpdates(') && !/from\('gst_running_updates'\)\s*\.(update|delete|insert|upsert)/.test(sheet));
const itcPage = src('pages/ITCSummaryPage.tsx');
ok('ITC Summary refreshes through mergeItc', itcPage.includes('mergeItc(') && itcPage.includes('useLiveChanges('));
ok('RCM saves through planRcm and merges a refresh', /planRcm\(/.test(src('pages/RCMSummaryPage.tsx')) && /mergeRcm\(/.test(src('pages/RCMSummaryPage.tsx')));
const rem = src('lib/reminderPlans.ts');
ok('reminder dates and wording are saved only as opened (no upsert)', !rem.includes('.upsert(') && rem.includes('updated_at: stampOf(was)'));

console.log(bad ? `\n${bad} failed` : '\nAll passed');
process.exit(bad ? 1 : 0);
