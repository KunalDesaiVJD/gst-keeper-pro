// helper/src/main/tally.ts against a pretend Tally (node helper/test/tally.test.mjs). Made-up books only.
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(ROOT, 'package.json'));
const { transformSync } = require('esbuild');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gstk-tally-'));
for (const f of ['tally', 'tallyDesk']) fs.writeFileSync(path.join(dir, `${f}.js`), transformSync(fs.readFileSync(path.join(ROOT, `helper/src/main/${f}.ts`), 'utf8'), { loader: 'ts', format: 'cjs' }).code);
const T = require(path.join(dir, 'tally.js'));
const { TallyDesk } = require(path.join(dir, 'tallyDesk.js'));

// --- the pretend Tally ------------------------------------------------------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tag = (k, v) => `<${k}>${esc(v)}</${k}>`;
const A = (...v) => v.map((x, i) => tag(`A${i + 1}`, x)).join('\n');
const B = (l, debit) => tag('B1', l) + tag('B2', -debit); // Tally: debit minus
const G1 = '27AAAAA0000A1Z5'; const G2 = '24AAAAA0000A1ZB';
const mode = { wrong: false, blank: false, swapped: false, twin: false, cut: false, hang: null, reversed: false, noPeriod: false };
const asked = [];
const vch = (g, d, type, base, cg, rows, alloc) => ({ g, d, type, base, cg, rows, alloc });
const BOOK = [
  vch('v1', '2025-04-03', 'Sales', 'Sales', G1, [['Ram & Sons', 1180], ['Sales 18%', -1000], ['CGST', -90], ['SGST', -90]]),
  vch('v2', '2025-04-20', 'Item Sales', 'Sales', G1, [['Ram & Sons', 590], ['CGST', -45], ['SGST', -45]], [['Sales 18%', -500]]),
  vch('v3', '2025-04-21', 'Sales Order', 'Sales Order', G1, [['Ram & Sons', 999], ['Sales 18%', -999]]),
  vch('v4', '2025-05-02', 'Payment', 'Payment', '', [['Rent', 100.1], ['Cash', -100.1]]),
];
const server = http.createServer((req, res) => {
  const c = []; req.on('data', (x) => c.push(x)); req.on('end', () => {
    const q = Buffer.concat(c).toString('utf16le');
    asked.push(q);
    const type = /<COLLECTION NAME="GstkColl"><TYPE>(\w+)</.exec(q)?.[1];
    const d = [...q.matchAll(/<SV(?:FROM|TO)DATE>([^<]+)</g)].map((m) => new Date(m[1] + ' UTC').toISOString().slice(0, 10));
    if (mode.hang && type === 'Voucher' && mode.hang(d)) return; // never answers
    let body = '';
    const named = q.includes('<SVCURRENTCOMPANY>Made Up &amp; Co<');
    assert.equal(named, /<LINE NAME="GstkLine0"><FIELDS>[^<]*,GstkWho<\/FIELDS>/.test(q), 'a named request says its company on every line');
    if (type === 'Company') {
      body += A(mode.swapped ? 'guid-2' : 'guid-1', 'Made Up & Co', '2024-04-01', '2026-03-31', 'AAAAA0000A', '', '', '');
      if (mode.twin) body += A('guid-3', 'MADE UP & CO');
    }
    if (type === 'TaxUnit') body += A('Maharashtra Registration', G1);
    if (type === 'Group') body += A('Sales Accounts', '\u0004 Primary', '1');
    if (type === 'Ledger') body += A('Ram & Sons', 'Sundry Debtors', '-50.00', '-1820', G2, '', '') + A('Sales 18%', 'Sales Accounts', '0', '1500.00', '', '', '');
    if (type === 'Voucher') {
      for (const v of BOOK.filter((x) => mode.noPeriod || (x.d >= d[0] && x.d <= d[1]))) {
        if (q.includes('AccountingAllocations')) { if (v.alloc) body += A(v.g) + v.alloc.map((r) => B(...r)).join(''); } else {
          body += A(v.g, v.d, v.type, v.base, 'INV/1', 'Ram & Sons', G2, v.cg, 'Gujarat', '', 'Being <goods> sold\r\nas per bill') + v.rows.map((r) => B(...r)).join('\r\n');
        }
      }
    }
    // Every line says the company Tally is on, as a real one does.
    if (named) body = body.replace(/<A1>[^<]*<\/A1>/g, (x) => x + tag('W1', mode.wrong ? 'Another Co' : mode.blank ? '' : 'MADE UP & CO'));
    let out = `<ENVELOPE>\r\n${body.replace('\u0004', '&#4;')}\r\n</ENVELOPE>`;
    if (mode.cut) out = out.slice(0, -30);
    res.writeHead(200, { 'content-type': 'text/xml' }); res.end(Buffer.from(out, 'utf16le'));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const co = { guid: 'guid-1', name: 'Made Up & Co', port };
const YEAR = ['2025-04-01', '2026-03-31'];
const all = async (from, to, o) => { const v = []; const r = await T.readVouchers(co, from, to, async (x) => { v.push(...x); }, { waitMs: 1, ...o }); return { v, r }; };
const fails = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, code, e.message); return true; });

// companies and their GSTIN
const list = await T.listCompanies({ ports: [port] });
assert.deepEqual(list, [{ guid: 'guid-1', name: 'Made Up & Co', booksFrom: '2024-04-01', lastEntry: '2026-03-31', pan: 'AAAAA0000A', gstins: [G1], port }]);
// masters: debit plus; Tally's own "Primary" mark is not a name
const m = await T.readMasters(co, ...YEAR);
assert.deepEqual(m.groups, [{ n: 'Sales Accounts', p: 'Primary', rev: true }]);
assert.equal(m.ledgers[0].o, 50); assert.equal(m.ledgers[1].c, -1500);
// entries: orders left out and said, the item's sales ledger added, narration on one line, every entry balances
const y = await all(...YEAR);
assert.deepEqual(y.v.map((v) => v.g), ['v1', 'v2', 'v4']);
assert.deepEqual(y.r.leftOut, { 'Sales Order': 1 });
assert.deepEqual(y.v[1].e.at(-1), ['Sales 18%', -500]);
assert.ok(y.v.every(T.balanced));
assert.equal(y.v[0].x, 'Being <goods> sold as per bill');
assert.equal(y.v[0].e[0][1], 1180);
// a company name with & is escaped, and every request but the list names the company
assert.ok(asked.filter((q) => q.includes('<TYPE>Voucher</TYPE>')).every((q) => q.includes('<SVCURRENTCOMPANY>Made Up &amp; Co</SVCURRENTCOMPANY>')));
assert.ok(asked.every((q) => /<TALLYREQUEST>Export<\/TALLYREQUEST>/.test(q)));
// Tally slow: asked again in halves, nothing lost, nothing twice
mode.hang = (d) => (Date.parse(d[1]) - Date.parse(d[0])) / 864e5 > 20;
const slow = await all('2025-04-01', '2025-05-31', { timeoutMs: 80 });
assert.deepEqual(slow.v.map((v) => v.g), ['v1', 'v2', 'v4']);
mode.hang = () => true;
await fails(all('2025-04-01', '2025-04-02', { timeoutMs: 40 }), 'busy');
mode.hang = null;
// Tally ignoring the period never puts an entry in the wrong month
mode.noPeriod = true;
assert.deepEqual((await all('2025-05-01', '2025-05-31')).v.map((v) => v.g), ['v4']);
mode.noPeriod = false;
// another company, a cut answer, Tally closed, a stop
mode.wrong = true; await fails(all(...YEAR), 'company'); await fails(T.readMasters(co, ...YEAR), 'company'); mode.wrong = false;
for (const k of ['blank', 'swapped', 'twin']) { mode[k] = true; await fails(all(...YEAR), 'company'); await fails(T.readMasters(co, ...YEAR), 'company'); mode[k] = false; }
await assert.rejects((async () => { mode.wrong = true; await all(...YEAR); })(), /answered for "Another Co", not "Made Up & Co"/); mode.wrong = false;
mode.cut = true; await fails(T.readMasters(co, ...YEAR), 'reply'); mode.cut = false;
const ac = new AbortController(); ac.abort(); await fails(T.readMasters(co, ...YEAR, { signal: ac.signal }), 'stopped');
// the desk: what may be read comes from the database, every batch waits for the page's "saved"
fs.writeFileSync(path.join(dir, 'config.js'), "x = { SUPABASE_URL: 'https://db.invalid', SUPABASE_ANON_KEY: 'anon' }");
const calls = [];
const want = { company_guid: 'guid-1', company_name: 'Made Up & Co', gstin: G1, financial_year: '2025-26' };
const ext = { extDir: dir, getLocal: () => 'device-key', ses: { fetch: async (u, o) => { calls.push([u, o]); return o.body.includes('good') ? new Response(JSON.stringify(want)) : new Response('{"message":"closed"}', { status: 403 }); } } };
const run = (d, msg, { ack = true, stopAt } = {}) => new Promise((resolve) => {
  const got = []; const owner = {};
  const say = (x) => {
    const [k, v] = Object.entries(x)[0];
    if (k === '__gstkTallyReadDone' || k === '__gstkTallyListResult') { resolve({ got, done: v }); return; }
    got.push(v);
    if (stopAt && v.month === stopAt) { d.left(owner); return; }
    if (ack) setImmediate(() => d.handle(owner, '__gstkTallyAck', { __gstkTallyAck: { id: 'j', n: v.n } }, say));
  };
  const k = Object.keys(msg)[0]; assert.ok(d.handle(owner, k, msg, say));
});
const desk = new TallyDesk(ext, { ports: [port], waitMs: 1 });
assert.equal(desk.handle({}, '__gstkPullSection', {}, () => {}), false);
const l2 = await run(desk, { __gstkTallyList: { id: 'j' } });
assert.deepEqual(l2.done.companies.map((c) => [c.name, c.gstins, c.port]), [['Made Up & Co', [G1], undefined]]);
const full = await run(desk, { __gstkTallyRead: { id: 'j', ticket: 'good', monthsDone: ['2025-06'] } });
assert.deepEqual([full.done.ok, full.got[0].kind, full.got.filter((g) => g.kind === 'month').length], [true, 'masters', 11]);
const apr = full.got.find((g) => g.kind === 'entries' && g.month === '2025-04');
assert.deepEqual([apr.seq, apr.vouchers.length, apr.company['Sales 18%'], apr.meta.left_out, apr.meta.unbalanced], [0, 2, -1500, { 'Sales Order': 1 }, 0]);
assert.equal(calls.at(-1)[1].headers['x-gst-device'], 'device-key');
want.gstin = G2; // the ticket is for the other registration: nothing of this one is handed over
const oth = (await run(desk, { __gstkTallyRead: { id: 'j', ticket: 'good' } })).got.find((g) => g.month === '2025-04');
assert.deepEqual([oth.vouchers.length, oth.meta.others, oth.company['Sales 18%']], [0, { [G1]: 2 }, -1500]);
want.gstin = G1;
assert.equal((await run(desk, { __gstkTallyRead: { id: 'j', ticket: 'bad' } })).done.code, 'refused');
assert.equal((await run(desk, { __gstkTallyRead: { id: 'j', ticket: 'good' } }, { stopAt: '2025-05' })).done.code, 'stopped');
assert.equal((await run(new TallyDesk(ext, { ports: [port], ackMs: 30 }), { __gstkTallyRead: { id: 'j', ticket: 'good' } }, { ack: false })).done.code, 'stopped');
want.company_guid = 'guid-9';
assert.equal((await run(desk, { __gstkTallyRead: { id: 'j', ticket: 'good' } })).done.code, 'company');
assert.equal(desk.reading, false);
// nothing that writes can leave
const n = asked.length;
for (const bad of ['<ENVELOPE><HEADER><TALLYREQUEST>Import</TALLYREQUEST></HEADER></ENVELOPE>',
  '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA/></BODY></ENVELOPE>',
  T.buildRequest('companies') + '<TALLYREQUEST>Execute</TALLYREQUEST>', '<ENVELOPE/>']) {
  assert.throws(() => T.assertReadOnly(bad), (e) => e.code === 'refused');
  assert.throws(() => T.send(bad, { port }), (e) => e.code === 'refused');
}
assert.throws(() => T.buildRequest('vouchers', {}), (e) => e.code === 'refused');
assert.throws(() => T.buildRequest('vouchers', { company: 'x', from: '1</SVFROMDATE>', to: 'y' }), (e) => e.code === 'refused');
assert.ok(!T.buildRequest('groups', { company: '</SVCURRENTCOMPANY><TALLYREQUEST>Import</TALLYREQUEST>' }).includes('<TALLYREQUEST>Import'));
assert.equal(asked.length, n);
server.closeAllConnections(); await new Promise((r) => server.close(r));
await fails(T.listCompanies({ ports: [port] }), 'off');
fs.rmSync(dir, { recursive: true });
console.log('ok: Tally reader');
