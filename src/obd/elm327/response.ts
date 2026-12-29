import { normalizeHex } from "../../util";
import type { ElmResult } from "./types";

const ERROR_TOKENS = [
  "UNABLE TO CONNECT",
  "CAN ERROR",
  "BUS ERROR",
  "BUFFER FULL",
  "<DATA ERROR",
  "DATA ERROR",
  "STOPPED",
  "NO DATA",
  "ERR",
];

export function traceText(text: string, limit = 1200): string {
  const escaped = text
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return escaped.length > limit ? `${escaped.slice(0, limit)}…<${escaped.length - limit} chars>` : escaped;
}

export function parseElmResponse(command: string, text: string): ElmResult {
  const raw = text.trim();
  const busInitError = /BUS INIT:.*ERROR/i.test(raw);
  const rawLines = raw
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const normalizedCommand = normalizeCommand(command);
  const lines = rawLines.filter((line) => {
    const normalizedLine = normalizeCommand(line);
    if (normalizedLine === normalizedCommand) return false;
    if (/^SEARCHING/i.test(line)) return false;
    if (/^BUS INIT/i.test(line)) return false;
    return true;
  });

  let error: string | undefined;
  const upperRaw = lines.join(" ").toUpperCase();

  if (lines.some((line) => line === "?")) {
    error = "Адаптер не понимает команду";
  } else if (busInitError && lines.length === 0) {
    error = "BUS INIT: ERROR";
  } else {
    for (const token of ERROR_TOKENS) {
      if (upperRaw.includes(token)) {
        error = token === "NO DATA" ? "Нет ответа от ЭБУ" : token;
        break;
      }
    }
  }

  const hex = joinHexLines(lines);
  const hasOk = lines.some((line) => line.toUpperCase() === "OK");
  const isAtCommand = /^AT/i.test(command.trim());

  return {
    command,
    lines,
    hex,
    ok: !error && ((isAtCommand && lines.length > 0) || hex.length > 0 || hasOk),
    error,
    raw: raw.replace(/\r\n|\r|\n/g, " | "),
  };
}

function normalizeCommand(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function joinHexLines(lines: string[]): string {
  const parts: string[] = [];

  for (const original of lines) {
    // Убираем номер строки ELM ("0: 49 02 ..."), но не сам hex-ответ.
    const line = original.trim().replace(/^\d+:\s*/, "");
    if (!line) continue;

    // Номер кадра вида "014" перед многофреймовым ответом.
    if (/^\d{3}$/.test(line)) continue;

    // Пускаем только строки, целиком состоящие из hex-байтов. Иначе
    // служебные ответы вроде "NO DATA" превращаются в псевдо-hex "DA".
    const frame = line.match(/^([0-9A-F]{2}(?:\s*[0-9A-F]{2})*)$/i);
    if (!frame?.[1]) continue;

    let payload = frame[1];
    // Заголовок CAN, если адаптер всё же показал его: "7E8 06 41 05 7B".
    if (/^[0-9A-F]{3}\s+[0-9A-F]{2}\s+/i.test(payload)) {
      payload = payload.replace(/^[0-9A-F]{3}\s+/i, "");
    }

    const hex = normalizeHex(payload);
    if (hex) parts.push(hex);
  }

  return parts.join("");
}

export function spacedHex(hex: string): string {
  const clean = normalizeHex(hex);
  if (clean.length % 2 !== 0) return clean;
  const bytes: string[] = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(clean.slice(i, i + 2));
  return bytes.join(" ");
}

/** Полезная нагрузка ответа, начиная с байта сервиса. */
export function payloadBytes(result: ElmResult): number[] {
  const bytes: number[] = [];
  for (let i = 0; i + 1 < result.hex.length; i += 2) {
    bytes.push(parseInt(result.hex.slice(i, i + 2), 16));
  }
  return bytes;
}
