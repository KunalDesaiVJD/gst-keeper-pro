// Draws the Helper's icon (a white "G" on a navy rounded square) as PNGs, with
// no image library: assets/icon.png (256), assets/tray.png (32), build/icon.png (256).
// Run once: node scripts/make-icons.mjs (the PNGs are committed).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      raw.set([r, g, b, a], y * (size * 4 + 1) + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function icon(size) {
  const S = 4; // supersampling
  const navy = [30, 58, 95];
  const inside = (px, py) => {
    const u = px / size, v = py / size; // 0..1
    const r = 0.18; // corner radius
    const cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
    const bg = (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
    if (!bg) return null;
    const dx = u - 0.5, dy = v - 0.5, d = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx); // 0 = right, negative = up
    const ring = d >= 0.22 && d <= 0.33 && !(ang > -0.85 && ang < 0.05);
    const bar = v >= 0.47 && v <= 0.57 && u >= 0.5 && u <= 0.83;
    const stem = u >= 0.73 && u <= 0.83 && v >= 0.5 && v <= 0.78 && d <= 0.33;
    return ring || bar || stem ? 'w' : 'n';
  };
  return png(size, (x, y) => {
    let w = 0, n = 0;
    for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) {
      const k = inside(x + (i + 0.5) / S, y + (j + 0.5) / S);
      if (k === 'w') w++; else if (k === 'n') n++;
    }
    const a = (w + n) / (S * S);
    if (!a) return [0, 0, 0, 0];
    const f = w / (w + n);
    return [Math.round(navy[0] + (255 - navy[0]) * f), Math.round(navy[1] + (255 - navy[1]) * f), Math.round(navy[2] + (255 - navy[2]) * f), Math.round(a * 255)];
  });
}
fs.mkdirSync(path.join(ROOT, 'assets'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true });
const big = icon(256);
fs.writeFileSync(path.join(ROOT, 'assets', 'icon.png'), big);
fs.writeFileSync(path.join(ROOT, 'build', 'icon.png'), big);
fs.writeFileSync(path.join(ROOT, 'assets', 'tray.png'), icon(32));
console.log('icons written');
