import { hexByte } from "../util";

export const VIN = "VF1LSRA0H12345678";

export function supportedPidMask(basePid: number): string {
  const supported = new Set([
    0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    0x10, 0x11, 0x1f, 0x20, 0x21, 0x2f, 0x40, 0x42,
  ]);
  const bytes = [0, 0, 0, 0];
  for (let pid = basePid + 1; pid <= basePid + 32; pid++) {
    if (!supported.has(pid)) continue;
    const index = pid - basePid - 1;
    const byteIndex = Math.floor(index / 8);
    bytes[byteIndex] = (bytes[byteIndex] as number) | (1 << (7 - (index % 8)));
  }
  return bytes.map(hexByte).join(" ");
}

export function asciiBytes(text: string): string {
  return [...text].map((ch) => hexByte(ch.charCodeAt(0))).join(" ");
}

export function dtcBytes(code: string): string {
  const letter = code[0] ?? "P";
  const first = parseInt(code[1] ?? "0", 10);
  const type = { P: 0, C: 1, B: 2, U: 3 }[letter as "P" | "C" | "B" | "U"] ?? 0;
  const hi = (type << 6) | (first << 4) | parseInt(code[2] ?? "0", 16);
  const lo = parseInt(code.slice(3, 5), 16);
  return `${hexByte(hi)} ${hexByte(lo)}`;
}

