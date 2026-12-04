// The World in One Day — Friday, 4 December 2026.
//
// A program that draws a newspaper front page summing up the day's world
// news and writes it to /output/entry.png. Node 22+, standard library only,
// no network. The text is set in DejaVu Serif from a glyph atlas shipped
// beside this file (assets/atlas.png), decoded here with node:zlib; the PNG
// output is encoded here too. Everything is fixed, so two runs write the
// same bytes.
//
// Run: mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------- palette
const PAPER = [245, 239, 223];
const INK = [28, 26, 23];
const RED = [157, 27, 30];
const NAVY = [39, 75, 115];
const GOLD = [176, 124, 22];
const TEAL = [31, 111, 107];
const SLATE = [74, 74, 72];
const RULE = [120, 110, 92];
const FAINT = [210, 200, 175];

// ------------------------------------------------------------ PNG: decode
// Decodes an 8-bit grayscale PNG (colour type 0) into { width, height, px }.
function decodePng(buf: Buffer): { width: number; height: number; px: Uint8Array } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('not a PNG');
  let at = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('ascii', at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + len;
  }
  if (colorType !== 0 || bitDepth !== 8) throw new Error('atlas must be 8-bit grayscale PNG');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width + 1;
  if (raw.length < stride * height) throw new Error('short PNG data');
  const px = new Uint8Array(width * height);
  let prev = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    const f = raw[y * stride];
    const row = raw.subarray(y * stride + 1, (y + 1) * stride);
    const out = new Uint8Array(width);
    for (let x = 0; x < width; x++) {
      const a = x > 0 ? out[x - 1] : 0;
      const b = prev[x];
      const c = x > 0 ? prev[x - 1] : 0;
      const v = row[x]!;
      if (f === 0) out[x] = v;
      else if (f === 1) out[x] = (v + a) & 0xff;
      else if (f === 2) out[x] = (v + b) & 0xff;
      else if (f === 3) out[x] = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        out[x] = (v + pr) & 0xff;
      } else throw new Error('bad PNG filter ' + f);
    }
    px.set(out, y * width);
    prev = out;
  }
  return { width, height, px };
}

// ------------------------------------------------------------- PNG: encode
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
  return out;
}

// Encodes an RGB buffer as a PNG (filter 0 on every row).
function encodePng(rgb: Uint8Array, width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ canvas
class Canvas {
  rgb = new Uint8Array(W * H * 3);
  constructor() {
    for (let i = 0; i < W * H; i++) {
      this.rgb[i * 3] = PAPER[0]!;
      this.rgb[i * 3 + 1] = PAPER[1]!;
      this.rgb[i * 3 + 2] = PAPER[2]!;
    }
  }
  rect(x: number, y: number, w: number, h: number, c: number[]): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(W, Math.round(x + w));
    const y1 = Math.min(H, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const o = (yy * W + xx) * 3;
        this.rgb[o] = c[0]!;
        this.rgb[o + 1] = c[1]!;
        this.rgb[o + 2] = c[2]!;
      }
    }
  }
  blend(x: number, y: number, c: number[], a: number): void {
    if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
    const o = (y * W + x) * 3;
    const t = a / 255;
    this.rgb[o] = Math.round(c[0]! * t + this.rgb[o]! * (1 - t));
    this.rgb[o + 1] = Math.round(c[1]! * t + this.rgb[o + 1]! * (1 - t));
    this.rgb[o + 2] = Math.round(c[2]! * t + this.rgb[o + 2]! * (1 - t));
  }
  circle(cx: number, cy: number, r: number, c: number[]): void {
    const r2 = r * r;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) {
          const o = (y * W + x) * 3;
          this.rgb[o] = c[0]!;
          this.rgb[o + 1] = c[1]!;
          this.rgb[o + 2] = c[2]!;
        }
      }
    }
  }
  // Filled polygon (points as [x, y] pairs), scanline fill.
  poly(points: number[][], c: number[]): void {
    let minY = H;
    let maxY = 0;
    for (const p of points) {
      minY = Math.min(minY, Math.floor(p[1]!));
      maxY = Math.max(maxY, Math.ceil(p[1]!));
    }
    for (let y = Math.max(0, minY); y <= Math.min(H - 1, maxY); y++) {
      const xs: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!;
        const b = points[(i + 1) % points.length]!;
        if ((a[1]! <= y && b[1]! > y) || (b[1]! <= y && a[1]! > y)) {
          xs.push(a[0]! + ((y - a[1]!) * (b[0]! - a[0]!)) / (b[1]! - a[1]!));
        }
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        this.rect(Math.ceil(xs[k]!), y, Math.floor(xs[k + 1]!) - Math.ceil(xs[k]!), 1, c);
      }
    }
  }
  line(x0: number, y0: number, x1: number, y1: number, w: number, c: number[]): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.rect(x0 + dx * t - w / 2, y0 + dy * t - w / 2, w, w, c);
    }
  }
}

// -------------------------------------------------------------------- text
// Atlas: two rows (regular, bold), 95 glyphs (ASCII 32..126), cell 88x88.
// Glyph drawn at cell offset (10, 8); baseline sits at cell y + 68.
const CELL = 88;
const BASELINE = 68;
const TRACK = 6; // extra atlas px between glyphs at scale 1

interface Glyph {
  x0: number;
  x1: number;
  adv: number; // advance in atlas px at scale 1
}

class Typesetter {
  atlas: { width: number; height: number; px: Uint8Array };
  cache = new Map<string, Glyph>();
  constructor(atlasPath: string) {
    this.atlas = decodePng(readFileSync(atlasPath));
  }
  glyph(ch: string, bold: boolean): Glyph {
    const key = (bold ? 'b' : 'r') + ch;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const code = ch.charCodeAt(0);
    const col = code - 32;
    const row = bold ? 1 : 0;
    let x0 = CELL;
    let x1 = -1;
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        if (this.atlas.px[(row * CELL + y) * this.atlas.width + col * CELL + x]! > 0) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
        }
      }
    }
    if (x1 < 0) {
      // Blank glyph (space): no ink, fixed advance.
      const g: Glyph = { x0: 0, x1: -1, adv: 24 };
      this.cache.set(key, g);
      return g;
    }
    const g: Glyph = { x0, x1, adv: x1 - x0 + 1 + TRACK };
    this.cache.set(key, g);
    return g;
  }
  width(text: string, scale: number, bold: boolean): number {
    let w = 0;
    for (const ch of text) w += this.glyph(ch, bold).adv * scale;
    return w;
  }
  // Bilinear sample of atlas alpha (0..255) at float atlas coords.
  sample(ax: number, ay: number): number {
    const x0 = Math.floor(ax);
    const y0 = Math.floor(ay);
    const fx = ax - x0;
    const fy = ay - y0;
    const at = (x: number, y: number): number => {
      if (x < 0 || y < 0 || x >= this.atlas.width || y >= this.atlas.height) return 0;
      return this.atlas.px[y * this.atlas.width + x]!;
    };
    const v00 = at(x0, y0);
    const v10 = at(x0 + 1, y0);
    const v01 = at(x0, y0 + 1);
    const v11 = at(x0 + 1, y0 + 1);
    return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
  }
  // Draws one line of text; (x, baselineY) is where the first glyph's ink starts.
  draw(cv: Canvas, text: string, x: number, baselineY: number, scale: number, bold: boolean, color: number[]): number {
    let pen = x;
    const row = bold ? 1 : 0;
    for (const ch of text) {
      const g = this.glyph(ch, bold);
      if (g.x1 >= 0) {
        const col = ch.charCodeAt(0) - 32;
        const cellLeft = pen - g.x0 * scale;
        const cellTop = baselineY - BASELINE * scale;
        const destX0 = Math.max(0, Math.floor(cellLeft));
        const destX1 = Math.min(W - 1, Math.ceil(cellLeft + CELL * scale));
        const destY0 = Math.max(0, Math.floor(cellTop));
        const destY1 = Math.min(H - 1, Math.ceil(cellTop + CELL * scale));
        for (let dy = destY0; dy <= destY1; dy++) {
          for (let dx = destX0; dx <= destX1; dx++) {
            const sx = col * CELL + (dx + 0.5 - cellLeft) / scale;
            const sy = row * CELL + (dy + 0.5 - cellTop) / scale;
            const a = this.sample(sx, sy);
            if (a > 2) cv.blend(dx, dy, color, a);
          }
        }
      }
      pen += g.adv * scale;
    }
    return pen;
  }
  drawCentered(cv: Canvas, text: string, cx: number, baselineY: number, scale: number, bold: boolean, color: number[]): void {
    this.draw(cv, text, cx - this.width(text, scale, bold) / 2, baselineY, scale, bold, color);
  }
  // Greedy word wrap; returns lines that fit maxWidth.
  wrap(text: string, maxWidth: number, scale: number, bold: boolean): string[] {
    const words = text.split(' ');
    const lines: string[] = [];
    let cur = '';
    for (const w of words) {
      const trial = cur ? cur + ' ' + w : w;
      if (this.width(trial, scale, bold) <= maxWidth || !cur) cur = trial;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }
}

// ------------------------------------------------------------------ content
const LEAD = {
  kicker: 'UNITED STATES - ECONOMY',
  headline: "America's jobs report lands today",
  deck: 'The November employment report is due at 8:30 a.m. in Washington, the last big reading before the Fed meets next week. Economists expect about 90,000 jobs; unemployment near 4.1%.',
};

const STORIES = [
  {
    kicker: 'CLIMATE',
    color: GOLD,
    headline: 'Strongest El Nino on record, UN warns',
    body: 'The UN weather agency says this El Nino is the strongest since modern records began in 1950. It should last well into 2027.',
  },
  {
    kicker: 'UKRAINE - WAR',
    color: SLATE,
    headline: 'Four killed as Kyiv mall is hit',
    body: "A Russian strike hit a shopping centre in Kyiv's Obolon district, the third straight day of daytime attacks on the capital.",
  },
  {
    kicker: 'TECHNOLOGY',
    color: TEAL,
    headline: 'DoorDash says hackers used AI in breach',
    body: 'DoorDash says attackers using AI reached contact details, including names and phone numbers. No card data was exposed.',
  },
  {
    kicker: 'INDIA - POLITICS',
    color: RED,
    headline: "India passes women's reservation bills",
    body: 'Both houses of Parliament passed bills to reserve seats for women in legislatures and redraw electoral boundaries.',
  },
  {
    kicker: 'BUSINESS',
    color: NAVY,
    headline: '$9.8bn deal for Capital Power',
    body: "Apollo funds and Canada's CPP Investments agreed to buy Canadian power producer Capital Power for $9.8 billion.",
  },
];

const BRIEFS = [
  'Trump lights the National Christmas Tree in Washington tonight.',
  'World chess: Game 8 drawn in Geneva; Sindarov still leads champion Gukesh by two points.',
];

// ------------------------------------------------------------ illustrations
// Small flat icons, drawn with shapes only — no text, no real people.
function iconSkyline(cv: Canvas, x: number, y: number, w: number, h: number): void {
  cv.circle(x + w * 0.78, y + h * 0.22, 16, [232, 196, 110]);
  const b = [255, 250, 235];
  cv.rect(x + w * 0.06, y + h * 0.55, w * 0.16, h * 0.45, b);
  cv.rect(x + w * 0.26, y + h * 0.38, w * 0.18, h * 0.62, b);
  cv.rect(x + w * 0.48, y + h * 0.48, w * 0.16, h * 0.52, b);
  cv.rect(x + w * 0.68, y + h * 0.30, w * 0.18, h * 0.70, b);
  cv.rect(x, y + h - 4, w, 4, b);
}

function iconSunSea(cv: Canvas, x: number, y: number, w: number, h: number): void {
  const c = [255, 250, 235];
  cv.circle(x + w * 0.5, y + h * 0.30, 20, c);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    cv.line(x + w * 0.5 + Math.cos(a) * 26, y + h * 0.30 + Math.sin(a) * 26, x + w * 0.5 + Math.cos(a) * 34, y + h * 0.30 + Math.sin(a) * 34, 3, c);
  }
  for (let r = 0; r < 3; r++) {
    const yy = y + h * 0.62 + r * 14;
    for (let s = 0; s < 5; s++) {
      const xx = x + 12 + s * ((w - 24) / 4);
      cv.line(xx, yy, xx + (w - 24) / 8, yy - 6, 3, c);
      cv.line(xx + (w - 24) / 8, yy - 6, xx + (w - 24) / 4, yy, 3, c);
    }
  }
}

function iconCitySmoke(cv: Canvas, x: number, y: number, w: number, h: number): void {
  const b = [255, 250, 235];
  cv.rect(x + w * 0.08, y + h * 0.45, w * 0.22, h * 0.55, b);
  cv.poly(
    [
      [x + w * 0.36, y + h * 0.42],
      [x + w * 0.52, y + h * 0.42],
      [x + w * 0.44, y + h * 0.28],
    ],
    b,
  );
  cv.rect(x + w * 0.36, y + h * 0.42, w * 0.16, h * 0.58, b);
  cv.rect(x + w * 0.58, y + h * 0.55, w * 0.24, h * 0.45, b);
  cv.circle(x + w * 0.44, y + h * 0.18, 9, [210, 200, 175]);
  cv.circle(x + w * 0.52, y + h * 0.10, 7, [210, 200, 175]);
  cv.circle(x + w * 0.60, y + h * 0.05, 5, [210, 200, 175]);
}

function iconShield(cv: Canvas, x: number, y: number, w: number, h: number): void {
  const c = [255, 250, 235];
  cv.poly(
    [
      [x + w * 0.5, y + h * 0.06],
      [x + w * 0.88, y + h * 0.20],
      [x + w * 0.88, y + h * 0.52],
      [x + w * 0.5, y + h * 0.94],
      [x + w * 0.12, y + h * 0.52],
      [x + w * 0.12, y + h * 0.20],
    ],
    c,
  );
  cv.circle(x + w * 0.5, y + h * 0.42, 8, TEAL);
  cv.poly(
    [
      [x + w * 0.44, y + h * 0.48],
      [x + w * 0.56, y + h * 0.48],
      [x + w * 0.62, y + h * 0.68],
      [x + w * 0.38, y + h * 0.68],
    ],
    TEAL,
  );
}

function iconDome(cv: Canvas, x: number, y: number, w: number, h: number): void {
  const c = [255, 250, 235];
  cv.circle(x + w * 0.5, y + h * 0.42, 26, c);
  cv.rect(x + w * 0.5 - 26, y + h * 0.42, 52, 10, c);
  cv.rect(x + w * 0.18, y + h * 0.52, w * 0.64, h * 0.40, c);
  cv.line(x + w * 0.5, y + h * 0.42, x + w * 0.5, y + h * 0.10, 3, c);
  cv.poly(
    [
      [x + w * 0.5, y + h * 0.10],
      [x + w * 0.68, y + h * 0.17],
      [x + w * 0.5, y + h * 0.24],
    ],
    [232, 196, 110],
  );
  for (const fx of [0.28, 0.42, 0.58, 0.72]) {
    cv.rect(x + w * fx - 3, y + h * 0.58, 6, h * 0.28, RED);
  }
}

function iconBolt(cv: Canvas, x: number, y: number, w: number, h: number): void {
  const c = [255, 250, 235];
  cv.circle(x + w * 0.5, y + h * 0.5, 34, c);
  cv.poly(
    [
      [x + w * 0.56, y + h * 0.12],
      [x + w * 0.34, y + h * 0.54],
      [x + w * 0.48, y + h * 0.54],
      [x + w * 0.42, y + h * 0.88],
      [x + w * 0.66, y + h * 0.44],
      [x + w * 0.52, y + h * 0.44],
    ],
    NAVY,
  );
}

const ICONS = [iconSunSea, iconCitySmoke, iconShield, iconDome, iconBolt];

// ------------------------------------------------------------------- build
function build(): Buffer {
  const here = dirname(fileURLToPath(import.meta.url));
  const ts = new Typesetter(join(here, 'assets', 'atlas.png'));
  const cv = new Canvas();
  const MX = 36; // side margin
  const CW = W - MX * 2; // 952

  // Masthead.
  cv.rect(MX, 26, CW, 2, INK);
  const title = 'THE WORLD IN ONE DAY';
  const titleScale = Math.min(1.12, CW / ts.width(title, 1, true));
  ts.drawCentered(cv, title, W / 2, 102, titleScale, true, INK);
  ts.drawCentered(cv, 'FRIDAY, 4 DECEMBER 2026', W / 2, 140, 0.52, true, RED);
  ts.drawCentered(cv, 'SIX STORIES FROM AROUND THE WORLD', W / 2, 166, 0.30, false, INK);
  cv.rect(MX, 180, CW, 3, INK);
  cv.rect(MX, 186, CW, 1, INK);

  // Lead story (left) + skyline illustration (right).
  const leadX = MX;
  const leadW = 612;
  const panelX = 672;
  const panelW = W - MX - panelX; // 316
  const leadTop = 200;
  ts.draw(cv, LEAD.kicker, leadX, leadTop + 20, 0.30, true, RED);
  const headLines = ts.wrap(LEAD.headline, leadW, 0.60, true);
  let y = leadTop + 64;
  for (const ln of headLines) {
    ts.draw(cv, ln, leadX, y, 0.60, true, INK);
    y += 44;
  }
  y += 6;
  const deckLines = ts.wrap(LEAD.deck, leadW, 0.33, false);
  for (const ln of deckLines) {
    ts.draw(cv, ln, leadX, y, 0.33, false, INK);
    y += 25;
  }
  const leadBottom = y + 8;
  cv.rect(panelX, leadTop, panelW, leadBottom - leadTop, NAVY);
  iconSkyline(cv, panelX + 18, leadTop + 16, panelW - 36, leadBottom - leadTop - 32);

  // Divider.
  const divY = leadBottom + 12;
  cv.rect(MX, divY, CW, 2, RULE);

  // Story grid: 2 columns x 3 rows. Last cell is IN BRIEF.
  const colW = 466;
  const rowH = 150;
  const rowGap = 10;
  const gridTop = divY + 14;
  const cells: { story: (typeof STORIES)[number] | null }[] = STORIES.map((s) => ({ story: s }));
  cells.push({ story: null });
  cells.forEach((cell, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = MX + col * (colW + 20);
    const gy = gridTop + row * (rowH + rowGap);
    if (row > 0) cv.rect(x, gy - 6, colW, 1, FAINT);
    if (col === 1) cv.rect(x - 11, gy, 1, rowH, FAINT);
    const iconW = 92;
    if (cell.story) {
      const s = cell.story;
      cv.rect(x, gy, iconW, rowH, s.color);
      ICONS[i]!(cv, x + 8, gy + 18, iconW - 16, rowH - 36);
      const tx = x + iconW + 14;
      const tw = colW - iconW - 14;
      ts.draw(cv, s.kicker, tx, gy + 18, 0.26, true, RED);
      // Headline: shrink until it fits on two lines.
      let hs = 0.42;
      let hl = ts.wrap(s.headline, tw, hs, true);
      while (hl.length > 2 && hs > 0.32) {
        hs -= 0.02;
        hl = ts.wrap(s.headline, tw, hs, true);
      }
      let yy = gy + 46;
      for (const ln of hl) {
        ts.draw(cv, ln, tx, yy, hs, true, INK);
        yy += 26;
      }
      yy += 2;
      const bl = ts.wrap(s.body, tw, 0.28, false);
      for (const ln of bl.slice(0, 4)) {
        ts.draw(cv, ln, tx, yy, 0.28, false, INK);
        yy += 19;
      }
    } else {
      cv.rect(x, gy, iconW, rowH, INK);
      ts.drawCentered(cv, 'IN', x + iconW / 2, gy + 62, 0.36, true, [255, 250, 235]);
      ts.drawCentered(cv, 'BRIEF', x + iconW / 2, gy + 96, 0.36, true, [255, 250, 235]);
      const tx = x + iconW + 14;
      const tw = colW - iconW - 14;
      ts.draw(cv, 'ALSO TODAY', tx, gy + 18, 0.26, true, RED);
      let yy = gy + 46;
      for (const b of BRIEFS) {
        const lines = ts.wrap(b, tw - 14, 0.29, false);
        for (const ln of lines) {
          cv.rect(tx, yy - 11, 5, 5, RED);
          ts.draw(cv, ln, tx + 14, yy, 0.29, false, INK);
          yy += 19;
        }
        yy += 6;
      }
    }
  });

  // Footer.
  const footY = gridTop + 3 * rowH + 2 * rowGap + 12;
  cv.rect(MX, footY, CW, 2, INK);
  const footLines = ts.wrap(
    'Friday, 4 December 2026 - Compiled from Reuters, AP, the World Meteorological Organization and the U.S. Bureau of Labor Statistics.',
    CW,
    0.26,
    false,
  );
  let fy = footY + 28;
  for (const ln of footLines) {
    ts.drawCentered(cv, ln, W / 2, fy, 0.26, false, INK);
    fy += 22;
  }

  return encodePng(cv.rgb, W, H);
}

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
const png = build();
const outPath = join(outDir, 'entry.png');
writeFileSync(outPath, png);
console.log(`wrote ${outPath}: ${png.length} bytes, 1024x1024, sha256=${createHash('sha256').update(png).digest('hex')}`);
