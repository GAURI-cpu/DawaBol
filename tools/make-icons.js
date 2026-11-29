/*
 * make-icons.js — draws the Pharmi icon (public/icon.svg) as PNG files for phones.
 * Run:  node tools/make-icons.js
 * Node built-ins only (zlib, fs, path). Anti-aliasing: 4×4 samples per pixel.
 *
 * Writes to public/:
 *   icon-192.png, icon-512.png       round icon on a transparent background
 *   apple-touch-icon.png (180×180)   on a solid night-green square (iOS rounds the corners itself)
 *   icon-maskable-512.png            icon at 80% size, centred on a solid night-green square (Android)
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'public');
// Neon clinic (dark theme): neon green circle, deep green cross and sound waves, on the night page colour.
const GREEN = [0x3D, 0xF5, 0xA6];
const INK = [0x03, 0x14, 0x0D];
const NIGHT = [0x03, 0x12, 0x0D];
const SS = 4;   // samples per pixel side

/* ---------------- The icon, in the SVG's own 120 × 120 units ---------------- */

// Inside a rounded rectangle (x, y, w, h, corner radius r)?
function inRoundRect(px, py, x, y, w, h, r) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

// An SVG arc "M sx sy a r r 0 0 1 0 len" (a straight-down chord, bulging right) stroked with
// width sw and round caps. The centre sits left of the chord's midpoint.
function arc(sx, sy, r, len, sw) {
  const half = len / 2;
  const cx = sx - Math.sqrt(r * r - half * half);
  const cy = sy + half;
  const maxAngle = Math.atan2(half, sx - cx);
  const hw = sw / 2;
  return (px, py) => {
    const dx = px - cx, dy = py - cy;
    if (Math.abs(Math.atan2(dy, dx)) <= maxAngle && Math.abs(Math.hypot(dx, dy) - r) <= hw) return true;
    // round caps at both ends
    return (px - sx) ** 2 + (py - sy) ** 2 <= hw * hw || (px - sx) ** 2 + (py - sy - len) ** 2 <= hw * hw;
  };
}
const arcSmall = arc(88, 46, 20, 28, 6);   // M88 46a20 20 0 0 1 0 28
const arcBig = arc(98, 36, 34, 48, 6);     // M98 36a34 34 0 0 1 0 48

// Colour at a point of the icon (topmost shape wins), or null outside the round icon.
function iconColour(x, y) {
  if ((x - 60) ** 2 + (y - 60) ** 2 > 60 * 60) return null;
  if (arcSmall(x, y) || arcBig(x, y)) return INK;
  if (inRoundRect(x, y, 40, 30, 20, 60, 5) || inRoundRect(x, y, 20, 50, 60, 20, 5)) return INK;
  return GREEN;
}

/* ---------------- Rasterise ---------------- */

// size: output pixels. scale: icon size as a share of the image. background: colour or null (transparent).
function render(size, scale, background) {
  const px = Buffer.alloc(size * size * 4);
  const iconPx = size * scale, offset = (size - iconPx) / 2;
  const unit = 120 / iconPx;              // icon units per output pixel
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = (x + (sx + 0.5) / SS - offset) * unit;
          const uy = (y + (sy + 0.5) / SS - offset) * unit;
          const c = iconColour(ux, uy) || background;
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; a++;
        }
      }
      const i = (y * size + x) * 4;
      if (a) { px[i] = Math.round(r / a); px[i + 1] = Math.round(g / a); px[i + 2] = Math.round(b / a); }
      px[i + 3] = Math.round(a * 255 / (SS * SS));
    }
  }
  return px;
}

/* ---------------- PNG writer (RGBA, 8 bits per channel) ---------------- */

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8-bit RGBA, no interlace
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;                                          // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]);
}

const FILES = [
  ['icon-192.png', 192, 1, null],
  ['icon-512.png', 512, 1, null],
  ['apple-touch-icon.png', 180, 1, NIGHT],
  ['icon-maskable-512.png', 512, 0.8, NIGHT]
];
for (const [name, size, scale, bg] of FILES) {
  const file = path.join(OUT, name);
  fs.writeFileSync(file, png(size, render(size, scale, bg)));
  console.log(`wrote public/${name} (${size}×${size}, ${fs.statSync(file).size} bytes)`);
}
