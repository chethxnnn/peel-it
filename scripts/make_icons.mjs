#!/usr/bin/env node
/**
 * Peel It icon generator - pure Node, zero dependencies.
 *
 * Draws the approved peel mark (dark rounded tile, amber square outline,
 * filled folded top-right corner) at 16/32/48/128 px and writes real PNG
 * files using only node:zlib for compression. Runs identically on
 * Windows, macOS and Linux - no Python required (the original .py
 * version failed on Windows machines where `python3` is not on PATH).
 *
 * Usage: npm run icons
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
const SIZES = [16, 32, 48, 128];

const TILE = [30, 31, 38, 255]; // dark tile
const AMBER = [255, 205, 80, 255]; // peel mark

// ---------- tiny PNG encoder ----------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- raster helpers ----------
function makeCanvas(size) {
  return { size, px: new Uint8Array(size * size * 4) };
}

function setPx(cv, x, y, [r, g, b, a]) {
  if (x < 0 || y < 0 || x >= cv.size || y >= cv.size) return;
  const i = (y * cv.size + x) * 4;
  cv.px[i] = r;
  cv.px[i + 1] = g;
  cv.px[i + 2] = b;
  cv.px[i + 3] = a;
}

function fillRoundedRect(cv, x0, y0, x1, y1, r, color) {
  for (let y = Math.floor(y0); y <= y1; y++) {
    for (let x = Math.floor(x0); x <= x1; x++) {
      const cx = Math.min(Math.max(x, x0 + r), x1 - r);
      const cy = Math.min(Math.max(y, y0 + r), y1 - r);
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r * r || (x >= x0 + r && x <= x1 - r) || (y >= y0 + r && y <= y1 - r)) {
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1) setPx(cv, x, y, color);
      }
    }
  }
}

function fillTriangle(cv, [ax, ay], [bx, by], [cx, cy], color) {
  const minX = Math.floor(Math.min(ax, bx, cx));
  const maxX = Math.ceil(Math.max(ax, bx, cx));
  const minY = Math.floor(Math.min(ay, by, cy));
  const maxY = Math.ceil(Math.max(ay, by, cy));
  const edge = (x1, y1, x2, y2, x, y) => (x - x1) * (y2 - y1) - (y - y1) * (x2 - x1);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const d1 = edge(ax, ay, bx, by, x, y);
      const d2 = edge(bx, by, cx, cy, x, y);
      const d3 = edge(cx, cy, ax, ay, x, y);
      const inside = (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0);
      if (inside) setPx(cv, x, y, color);
    }
  }
}

// ---------- the peel mark ----------
function drawIcon(size) {
  const cv = makeCanvas(size);
  const u = size / 128; // design unit at 128px
  // Tile: rounded square inset slightly from the edges.
  fillRoundedRect(cv, 2 * u, 2 * u, size - 2 * u - 1, size - 2 * u - 1, 26 * u, TILE);
  // Glyph: amber square outline centred, half-size g, stroke w.
  const cx = size / 2;
  const cy = size / 2;
  const g = 38 * u;
  const w = Math.max(2, 7 * u);
  const r = 8 * u;
  fillRoundedRect(cv, cx - g, cy - g, cx + g, cy + g, r, AMBER);
  fillRoundedRect(cv, cx - g + w, cy - g + w, cx + g - w, cy + g - w, Math.max(1, r - w / 2), TILE);
  // Fold: filled triangle at the top-right corner (matches the concept sheet).
  fillTriangle(cv, [cx + g, cy - g], [cx + g, cy + g * 0.25], [cx + g * 0.25, cy - g], AMBER);
  return cv;
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const cv = drawIcon(size);
  writeFileSync(join(OUT_DIR, `icon-${size}.png`), encodePng(cv.px, size));
  console.log(`icon-${size}.png written`);
}
