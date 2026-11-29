/**
 * Генерирует assets/icon.png и assets/icon.ico (256×256) без внешних зависимостей.
 *
 * Иконка: янтарный градиентный квадрат со скруглёнными углами и тёмная
 * трёхлопастная крыльчатка — та же символика, что и в интерфейсе.
 *
 * Запуск: bun run scripts/make-icon.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const ROOT = resolve(import.meta.dir, "..");
const ASSETS = join(ROOT, "assets");
const SIZE = 256;
const SAMPLES = 4; // сглаживание: 4×4 выборки на пиксель

/* ----------------------------- Геометрия ----------------------------- */

const CENTER = SIZE / 2;
const CORNER = 56;
const HUB_RADIUS = 20;
const BLADE_OFFSET = 58;
const BLADE_A = 48;
const BLADE_B = 26;
const BLADE_SKEW = 0.45;
const BLADE_ANGLES = [0, 120, 240].map((deg) => (deg * Math.PI) / 180);

type Rgb = [number, number, number];

const BG_START: Rgb = [255, 209, 92];
const BG_MID: Rgb = [255, 176, 32];
const BG_END: Rgb = [255, 138, 0];
const FAN: Rgb = [26, 18, 6];
const HUB_DOT: Rgb = [255, 209, 92];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function background(x: number, y: number): Rgb {
  const t = (x + y) / (2 * SIZE);
  return t < 0.5 ? mix(BG_START, BG_MID, t * 2) : mix(BG_MID, BG_END, (t - 0.5) * 2);
}

function insideRoundedSquare(x: number, y: number): boolean {
  const half = SIZE / 2 - CORNER;
  const qx = Math.abs(x - CENTER) - half;
  const qy = Math.abs(y - CENTER) - half;
  const dist =
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - CORNER;
  return dist <= 0;
}

function insideBlade(x: number, y: number): boolean {
  const dx = x - CENTER;
  const dy = y - CENTER;
  const r = Math.hypot(dx, dy);
  const theta = Math.atan2(dy, dx);

  if (r <= HUB_RADIUS) return true;

  for (const angle of BLADE_ANGLES) {
    const d = theta - angle;
    const u = r * Math.cos(d);
    const v = r * Math.sin(d);
    const uu = u - BLADE_OFFSET;
    const vv = v - BLADE_SKEW * uu;
    if ((uu * uu) / (BLADE_A * BLADE_A) + (vv * vv) / (BLADE_B * BLADE_B) <= 1) return true;
  }
  return false;
}

/** Цвет пикселя (RGB) и покрытие [0..1]. */
function samplePixel(px: number, py: number): { color: Rgb; alpha: number } {
  let inside = 0;
  let r = 0;
  let g = 0;
  let b = 0;

  for (let sy = 0; sy < SAMPLES; sy++) {
    for (let sx = 0; sx < SAMPLES; sx++) {
      const x = px + (sx + 0.5) / SAMPLES;
      const y = py + (sy + 0.5) / SAMPLES;
      if (!insideRoundedSquare(x, y)) continue;
      inside++;

      let color = background(x, y);
      if (insideBlade(x, y)) {
        const dx = x - CENTER;
        const dy = y - CENTER;
        color = Math.hypot(dx, dy) <= HUB_RADIUS / 2.2 ? HUB_DOT : FAN;
      }
      r += color[0];
      g += color[1];
      b += color[2];
    }
  }

  if (inside === 0) return { color: [0, 0, 0], alpha: 0 };
  return {
    color: [r / inside, g / inside, b / inside],
    alpha: inside / (SAMPLES * SAMPLES),
  };
}

/* ------------------------------ PNG ------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(Buffer.from(type, "ascii"), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering
  header[12] = 0; // no interlace

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [
    signature,
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(raw, { level: 9 }))),
    chunk("IEND", new Uint8Array(0)),
  ];

  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/* ------------------------------ ICO ------------------------------- */

function encodeIco(png: Uint8Array): Uint8Array {
  const header = new Uint8Array(6);
  const headerView = new DataView(header.buffer);
  headerView.setUint16(0, 0, true); // reserved
  headerView.setUint16(2, 1, true); // type: icon
  headerView.setUint16(4, 1, true); // image count

  const entry = new Uint8Array(16);
  const entryView = new DataView(entry.buffer);
  entry[0] = 0; // width 256
  entry[1] = 0; // height 256
  entry[2] = 0; // palette
  entry[3] = 0; // reserved
  entryView.setUint16(4, 1, true); // planes
  entryView.setUint16(6, 32, true); // bits per pixel
  entryView.setUint32(8, png.length, true);
  entryView.setUint32(12, 22, true); // offset

  const ico = new Uint8Array(22 + png.length);
  ico.set(header, 0);
  ico.set(entry, 6);
  ico.set(png, 22);
  return ico;
}

/* ----------------------------- Рендер ----------------------------- */

function render(): Uint8Array {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const { color, alpha } = samplePixel(x, y);
      const index = (y * SIZE + x) * 4;
      rgba[index] = Math.round(color[0]);
      rgba[index + 1] = Math.round(color[1]);
      rgba[index + 2] = Math.round(color[2]);
      rgba[index + 3] = Math.round(alpha * 255);
    }
  }
  return rgba;
}

mkdirSync(ASSETS, { recursive: true });
const rgba = render();
const png = encodePng(SIZE, SIZE, rgba);
const ico = encodeIco(png);

writeFileSync(join(ASSETS, "icon.png"), png);
writeFileSync(join(ASSETS, "icon.ico"), ico);

console.log(`assets/icon.png — ${(png.length / 1024).toFixed(1)} КБ`);
console.log(`assets/icon.ico — ${(ico.length / 1024).toFixed(1)} КБ (256×256, PNG внутри ICO)`);
