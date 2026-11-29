import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
const requireCjs = createRequire(import.meta.url);
const zopfli = requireCjs('./vendor/zopfli.cjs');
await zopfli.whenReady();

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------- PNG decode ----------------
function crc32(buf) {
  let c, table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function u32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u16(b, o) { return (b[o] << 8) | b[o + 1]; }

function decodePng(bytes) {
  let o = 8, width = 0, height = 0, depth = 8, ctype = 6, interlace = 0;
  const idat = [];
  let plte = null, trns = null;
  while (o + 8 <= bytes.length) {
    const len = u32(bytes, o);
    const type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    const data = bytes.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') {
      width = u32(data, 0); height = u32(data, 4);
      depth = data[8]; ctype = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'PLTE') plte = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('unsupported input png');
  const ch = ctype === 6 ? 4 : ctype === 2 ? 3 : ctype === 4 ? 2 : 1;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const px = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  const bpp = ch;
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
    prev = cur;
  }
  return { width, height, ch, ctype, px, plte, trns };
}

// ---------------- PNG encode ----------------
function chunk(type, data) {
  const len = data.length;
  const buf = Buffer.alloc(12 + len);
  buf.writeUInt32BE(len, 0);
  buf.write(type, 4, 'latin1');
  Buffer.from(data).copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, 8 + len)), 8 + len);
  return buf;
}
function ihdr(w, h, ctype) {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4);
  b[8] = 8; b[9] = ctype; b[10] = 0; b[11] = 0; b[12] = 0;
  return b;
}

// filtered-row candidates for one row, returns array of 5 Uint8Array
function filterRows(cur, prev, bpp, stride) {
  const out = [new Uint8Array(stride + 1), new Uint8Array(stride + 1), new Uint8Array(stride + 1), new Uint8Array(stride + 1), new Uint8Array(stride + 1)];
  for (let x = 0; x < stride; x++) {
    const v = cur[x];
    const a = x >= bpp ? cur[x - bpp] : 0;
    const b = prev[x];
    const c = x >= bpp ? prev[x - bpp] : 0;
    out[0][x + 1] = v;
    out[1][x + 1] = (v - a) & 0xff;
    out[2][x + 1] = (v - b) & 0xff;
    out[3][x + 1] = (v - ((a + b) >> 1)) & 0xff;
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    out[4][x + 1] = (v - pr) & 0xff;
  }
  return out;
}
function cost(row) {
  let s = 0;
  for (let i = 1; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}

function buildFiltered(px, width, height, bpp, mode) {
  // mode: 0..4 fixed, 5 adaptive-mincost
  const stride = width * bpp;
  const out = new Uint8Array((stride + 1) * height);
  let prev = new Uint8Array(stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const cur = px.subarray(y * stride, (y + 1) * stride);
    const rows = filterRows(cur, prev, bpp, stride);
    let pick;
    if (mode === 5) {
      let best = Infinity;
      for (let f = 0; f < 5; f++) { const c = cost(rows[f]); if (c < best) { best = c; pick = f; } }
    } else pick = mode;
    rows[pick][0] = pick;
    out.set(rows[pick], pos);
    pos += stride + 1;
    prev = cur;
  }
  return out;
}

const ZOPTS = { level: 9, memLevel: 9, windowBits: 15, strategy: 0 };
function defl(b) { return deflateSync(b, ZOPTS); }

function encodeRGBLike(px, width, height, bpp) {
  // returns best {size, filtered} over filter modes
  let best = null;
  const modes = bpp >= 3 ? [4, 5, 2, 1] : [5, 4, 2, 1, 0];
  for (const m of modes) {
    const f = buildFiltered(px, width, height, bpp, m);
    const z = defl(f);
    if (!best || z.length < best.size) best = { size: z.length, filtered: f, idat: z };
  }
  return best;
}

function paletteFrom(px, width, height) {
  // px is RGBA. Returns {indices, count, palette RGBA list}
  const map = new Map();
  const order = [];
  const idx = new Uint8Array(width * height);
  const n = width * height;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const key = ((px[i] << 24) | (px[i + 1] << 16) | (px[i + 2] << 8) | px[i + 3]) >>> 0;
    let c = map.get(key);
    if (c === undefined) { c = order.length; map.set(key, c); order.push(key); }
    idx[p] = c;
  }
  return { idx, order };
}

// reorder palette: returns {idx2, order2}
function reorder(idx, order, rank) {
  const remap = new Uint8Array(order.length);
  for (let i = 0; i < order.length; i++) remap[rank[i]] = i;
  // rank[i] = position of palette entry i in the new order
  const order2 = new Array(order.length);
  for (let i = 0; i < order.length; i++) order2[rank[i]] = order[i];
  const idx2 = new Uint8Array(idx.length);
  for (let i = 0; i < idx.length; i++) idx2[i] = rank[idx[i]];
  return { idx2, order2 };
}

function encodePalette(idx, order, width, height) {
  const stride = width;
  const px = idx;
  let best = null;
  for (const m of [5, 4, 0, 1, 2]) {
    const f = buildFiltered(px, width, height, 1, m);
    const z = defl(f);
    if (!best || z.length < best.size) best = { size: z.length, filtered: f, idat: z };
  }
  return best;
}

function pngFrom(ctype, width, height, filtered, opts) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk('IHDR', ihdr(width, height, ctype))];
  if (ctype === 3) { parts.push(chunk('PLTE', opts.plte)); if (opts.trns) parts.push(chunk('tRNS', opts.trns)); }
  parts.push(chunk('IDAT', new Uint8Array(opts.idat ?? deflateSync(filtered, ZOPTS))));
  parts.push(chunk('IEND', new Uint8Array(0)));
  return Buffer.concat(parts);
}

function trimTrns(order) {
  // order: 32-bit keys RGBA. Returns PLTE buffer and tRNS buffer (alpha per index)
  const n = order.length;
  const plte = Buffer.alloc(n * 3);
  const trns = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const k = order[i];
    plte[i * 3] = (k >>> 24) & 0xff;
    plte[i * 3 + 1] = (k >>> 16) & 0xff;
    plte[i * 3 + 2] = (k >>> 8) & 0xff;
    trns[i] = k & 0xff;
  }
  // trim trailing opaque entries; if all opaque, no tRNS chunk
  let len = trns.length;
  while (len > 0 && trns[len - 1] === 255) len--;
  if (len === 0) return { plte, trns: null };
  return { plte, trns: trns.subarray(0, len) };
}

// ---------------- main ----------------
const results = [];
for (const id of readdirSync(I).sort()) {
  const img = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  const { width, height, px } = img;
  const n = width * height;
  let allOpaque = true, allGray = true, maxIdx = 0;
  const map = new Map();
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2], a = px[i + 3];
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGray = false;
    const k = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    if (!map.has(k)) { map.set(k, map.size); }
  }
  const nColors = map.size;

  let best = null; // {bytes, ctype, filtered, opts}

  // candidate A: palette
  if (nColors <= 256) {
    const { idx, order } = paletteFrom(px, width, height);
    // frequency rank
    const freq = new Int32Array(nColors);
    for (let p = 0; p < n; p++) freq[idx[p]]++;
    const byFreq = [...Array(nColors).keys()].sort((a, b) => freq[b] - freq[a] || a - b);
    const rank1 = new Uint8Array(nColors);
    byFreq.forEach((v, i) => { rank1[v] = i; });
    const a1 = reorder(idx, order, rank1);
    const e1 = encodePalette(a1.idx2, a1.order2, width, height);
    const t1 = trimTrns(a1.order2);
    const bytes1 = pngFrom(3, width, height, e1.filtered, { ...t1, idat: e1.idat });
    if (!best || bytes1.length < best.bytes) best = { bytes: bytes1.length, ctype: 3, filtered: e1.filtered, opts: t1, order2: a1.order2, idx2: a1.idx2 };
    // luminance-sorted ordering
    if (nColors > 8) {
      const byLum = [...Array(nColors).keys()].sort((a, b) => {
        const ka = order[a], kb = order[b];
        const la = 0.299 * ((ka >>> 24) & 255) + 0.587 * ((ka >>> 16) & 255) + 0.114 * ((ka >>> 8) & 255);
        const lb = 0.299 * ((kb >>> 24) & 255) + 0.587 * ((kb >>> 16) & 255) + 0.114 * ((kb >>> 8) & 255);
        return la - lb;
      });
      const rank2 = new Uint8Array(nColors);
      byLum.forEach((v, i) => { rank2[v] = i; });
      const a2 = reorder(idx, order, rank2);
      const e2 = encodePalette(a2.idx2, a2.order2, width, height);
      const t2 = trimTrns(a2.order2);
      const bytes2 = pngFrom(3, width, height, e2.filtered, { ...t2, idat: e2.idat });
      if (bytes2.length < best.bytes) best = { bytes: bytes2.length, ctype: 3, filtered: e2.filtered, opts: t2, order2: a2.order2, idx2: a2.idx2 };
    }
  }

  // candidate B: grey (type 0 / 4)
  if (allGray) {
    const ch = allOpaque ? 1 : 2;
    const gpx = new Uint8Array(n * ch);
    for (let p = 0, i = 0, j = 0; p < n; p++, i += 4, j += ch) {
      gpx[j] = px[i];
      if (ch === 2) gpx[j + 1] = px[i + 3];
    }
    const e = encodeRGBLike(gpx, width, height, ch);
    const bytes = pngFrom(allOpaque ? 0 : 4, width, height, e.filtered, { idat: e.idat });
    if (!best || bytes.length < best.bytes) best = { bytes: bytes.length, ctype: allOpaque ? 0 : 4, filtered: e.filtered, opts: {} };
  }

  // candidate C: rgb / rgba
  {
    const ch = allOpaque ? 3 : 4;
    let cpx = px;
    if (ch === 3) {
      cpx = new Uint8Array(n * 3);
      for (let p = 0, i = 0, j = 0; p < n; p++, i += 4, j += 3) { cpx[j] = px[i]; cpx[j + 1] = px[i + 1]; cpx[j + 2] = px[i + 2]; }
    }
    const e = encodeRGBLike(cpx, width, height, ch);
    const bytes = pngFrom(ch === 3 ? 2 : 6, width, height, e.filtered, { idat: e.idat });
    if (!best || bytes.length < best.bytes) best = { bytes: bytes.length, ctype: ch === 3 ? 2 : 6, filtered: e.filtered, opts: {} };
  }

  results.push({ id, width, height, best });
}
// Deterministic global work budget: zopfli cost ~ bytes x iterations; keep the
// whole set's total work bounded so a rich set still finishes inside the wall.
let iters = results.map(r => { const L = r.best.filtered.length; return L > 2500000 ? 2 : L > 1200000 ? 3 : 8; });
let work = 0;
for (let i = 0; i < results.length; i++) work += results[i].best.filtered.length * iters[i];
const WORK_CAP = 30e6;
if (work > WORK_CAP) {
  const f = WORK_CAP / work;
  iters = iters.map(v => Math.max(1, Math.floor(v * f)));
}
for (let i = 0; i < results.length; i++) {
  const { id, width, height, best } = results[i];
  const zres = zopfli.compressZlib(Buffer.from(best.filtered), iters[i]);
  const curIdat = best.opts.idat ?? deflateSync(Buffer.from(best.filtered), ZOPTS);
  if (zres.length < curIdat.length) best.opts = { ...best.opts, idat: zres };
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), pngFrom(best.ctype, width, height, best.filtered, best.opts));
}
