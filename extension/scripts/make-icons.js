/**
 * Generates the extension icons (PNG) without any image library.
 * Draws a blue rounded square with three stacked "calendar cards" (= aggregation).
 *
 *   node extension/scripts/make-icons.js
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(outDir, { recursive: true });

const SS = 4; // supersampling factor for anti-aliasing

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed distance to a rounded rectangle centred at (cx, cy).
function roundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function blend(dst, src, a) {
  return dst * (1 - a) + src * a;
}

function render(size) {
  const W = size * SS;
  const px = Buffer.alloc(size * size * 4);
  const layers = [
    // [cx, cy, hw, hh, radius, rgba]  in unit coordinates (0..1)
    { kind: 'bg', cx: 0.5, cy: 0.5, hw: 0.5, hh: 0.5, r: 0.22, color: [11, 87, 208, 255] },
    { kind: 'card', cx: 0.62, cy: 0.38, hw: 0.26, hh: 0.22, r: 0.05, color: [255, 255, 255, 110] },
    { kind: 'card', cx: 0.53, cy: 0.47, hw: 0.26, hh: 0.22, r: 0.05, color: [255, 255, 255, 170] },
    { kind: 'card', cx: 0.44, cy: 0.56, hw: 0.26, hh: 0.22, r: 0.05, color: [255, 255, 255, 255] },
    { kind: 'band', cx: 0.44, cy: 0.395, hw: 0.26, hh: 0.055, r: 0.0, color: [11, 87, 208, 255] },
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = (x * SS + sx + 0.5) / W;
          const uy = (y * SS + sy + 0.5) / W;
          let cr = 0, cg = 0, cb = 0, ca = 0;
          for (const L of layers) {
            let d = roundedRect(ux, uy, L.cx, L.cy, L.hw, L.hh, L.r);
            if (L.kind === 'band') {
              // clip the band to the front card's rounded top
              const front = layers[3];
              d = Math.max(d, roundedRect(ux, uy, front.cx, front.cy, front.hw, front.hh, front.r));
            }
            if (d > 0) continue;
            const la = L.color[3] / 255;
            cr = blend(cr, L.color[0], la);
            cg = blend(cg, L.color[1], la);
            cb = blend(cb, L.color[2], la);
            ca = ca + la * (1 - ca);
          }
          r += cr; g += cg; b += cb; a += ca;
        }
      }
      const n = SS * SS;
      const i = (y * size + x) * 4;
      px[i] = Math.round(r / n);
      px[i + 1] = Math.round(g / n);
      px[i + 2] = Math.round(b / n);
      px[i + 3] = Math.round((a / n) * 255);
    }
  }
  return encodePng(size, size, px);
}

for (const size of [16, 32, 48, 128]) {
  const file = path.join(outDir, `icon${size}.png`);
  writeFileSync(file, render(size));
  console.log('wrote', file);
}
