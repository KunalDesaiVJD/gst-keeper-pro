// After tsc: copies the icons into dist/ and writes dist/build-info.json with
// the build-time default GST Keeper address (HELPER_DEFAULT_APP_URL, may be
// empty: the Helper normally takes the address from the bundled extension's
// own config.js, APP_ORIGINS).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(ROOT, 'dist', 'assets'), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'assets'))) fs.copyFileSync(path.join(ROOT, 'assets', f), path.join(ROOT, 'dist', 'assets', f));
const defaultAppUrl = (process.env.HELPER_DEFAULT_APP_URL || '').trim();
fs.writeFileSync(path.join(ROOT, 'dist', 'build-info.json'), JSON.stringify({ defaultAppUrl }, null, 2));
console.log(`assets copied; default app address: ${defaultAppUrl || '(from the extension)'}`);
