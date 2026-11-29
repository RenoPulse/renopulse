export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Убирает всё кроме hex-цифр и приводит к верхнему регистру. */
export function normalizeHex(value: string): string {
  return value.toUpperCase().replace(/[^0-9A-F]/g, "");
}

export function hexToBytes(hex: string): number[] {
  const clean = normalizeHex(hex);
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

export function bytesToHex(bytes: ArrayLike<number>, separator = " "): string {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, "0")).join(
    separator,
  );
}

export function hexByte(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, "0");
}

/** "30 9F 00 0A" -> "309F000A" */
export function compactHex(value: string): string {
  return normalizeHex(value);
}

/** Делит строку hex на пары байт. */
export function splitHexBytes(value: string): string[] {
  const clean = normalizeHex(value);
  const out: string[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) out.push(clean.slice(i, i + 2));
  return out;
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  return (
    d.getHours().toString().padStart(2, "0") +
    ":" +
    d.getMinutes().toString().padStart(2, "0") +
    ":" +
    d.getSeconds().toString().padStart(2, "0")
  );
}

export function round(value: number, digits = 1): number {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
}

export function isAsciiVin(text: string): boolean {
  return /^[A-HJ-NPR-Z0-9]{17}$/i.test(text);
}
