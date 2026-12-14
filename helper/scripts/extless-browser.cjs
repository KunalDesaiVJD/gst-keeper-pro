// e2e helper: a separate Chromium (Playwright) with NO extension, standing in
// for the person's own Chrome. Reads JSON lines on stdin, answers on stdout:
//   {"id":1,"cmd":"open","name":"app","url":"https://..."}
//   {"id":2,"cmd":"eval","name":"app","code":"..."}
// All host names go to the e2e server (as the Helper's own test does).
const readline = require('node:readline');
const { chromium } = require('playwright');

(async () => {
  const port = process.env.GSTK_HELPER_TEST_PORT;
  const browser = await chromium.launch({
    headless: true,
    args: [`--host-resolver-rules=MAP * 127.0.0.1:${port}, EXCLUDE 127.0.0.1`, '--no-proxy-server'],
  });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const pages = new Map();
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    try {
      if (m.cmd === 'open') {
        const p = await ctx.newPage();
        p.on('console', (msg) => { if (msg.type() === 'error') process.stderr.write(`[extless ${m.name}] ${msg.text()}\n`); });
        await p.goto(m.url);
        pages.set(m.name, p);
        out({ id: m.id, ok: true, value: p.url() });
      } else if (m.cmd === 'eval') {
        const v = await pages.get(m.name).evaluate(m.code);
        out({ id: m.id, ok: true, value: v === undefined ? null : v });
      } else if (m.cmd === 'quit') {
        await browser.close();
        out({ id: m.id, ok: true });
        process.exit(0);
      }
    } catch (e) { out({ id: m.id, ok: false, error: String((e && e.message) || e) }); }
  });
  out({ id: 0, ok: true, value: 'ready ' + browser.version() });
})().catch((e) => { process.stdout.write(JSON.stringify({ id: 0, ok: false, error: String(e && e.stack || e) }) + '\n'); process.exit(1); });
