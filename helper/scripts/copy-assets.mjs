// After tsc: copies the icons into dist/ and writes dist/build-info.json with
// the build-time default GST Keeper address (HELPER_DEFAULT_APP_URL, may be
// empty: the Helper normally takes the address from the bundled extension's
// own config.js, APP_ORIGINS) and the extra GST Keeper addresses the local
// bridge also accepts (HELPER_EXTRA_ORIGINS, comma list, may hold *, e.g. the
// firm's Vercel preview addresses; empty for most builds).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(ROOT, 'dist', 'assets'), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'assets'))) fs.copyFileSync(path.join(ROOT, 'assets', f), path.join(ROOT, 'dist', 'assets', f));
const defaultAppUrl = (process.env.HELPER_DEFAULT_APP_URL || '').trim();
const extraOrigins = (process.env.HELPER_EXTRA_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
fs.writeFileSync(path.join(ROOT, 'dist', 'build-info.json'), JSON.stringify({ defaultAppUrl, extraOrigins }, null, 2));
console.log(`assets copied; default app address: ${defaultAppUrl || '(from the extension)'}; extra addresses: ${extraOrigins.join(', ') || '(none)'}`);
