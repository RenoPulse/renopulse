import type { ElmResult } from "../obd/elm327";
import { payloadBytes } from "../obd/elm327";
import type { FanAction } from "../types";
import { hexByte, normalizeHex } from "../util";

const NRC: Record<number, string> = {
  0x10: "общий отказ",
  0x11: "сервис не поддерживается",
  0x12: "подфункция/идентификатор не поддерживается",
  0x13: "неверная длина сообщения",
  0x21: "занято, повторите",
  0x22: "условия не выполнены",
  0x31: "параметр вне диапазона",
  0x33: "доступ запрещён",
  0x72: "ошибка программирования",
  0x78: "ЭБУ обрабатывает запрос",
};

export function negativeResponseCode(result: ElmResult, service: string): number | undefined {
  const requestService = parseInt(service, 16);
  const bytes = serviceResponseBytes(result, requestService);
  if (bytes[0] === 0x7f && bytes[1] === requestService) return bytes[2];
  return undefined;
}

/** Байты ответа начиная с SID, с учётом возможных KWP/CAN заголовков в строке. */
export function serviceResponseBytes(result: ElmResult, requestService: number): number[] {
  const bytes = payloadBytes(result);
  if (!bytes.length) return bytes;
  const positive = (requestService + 0x40) & 0xff;
  const isServiceByte = (value: number | undefined) => value === 0x7f || value === positive;
  if (bytes[0] === 0x80 && isServiceByte(bytes[4])) return bytes.slice(4);
  if (bytes[0]! >= 0x81 && bytes[0]! <= 0xbf && isServiceByte(bytes[3])) return bytes.slice(3);
  if (bytes[0]! >= 0x01 && bytes[0]! <= 0x07 && isServiceByte(bytes[1])) return bytes.slice(1);
  return bytes;
}

export function findResponse(bytes: number[], service: number, pid: number): number {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === service && bytes[i + 1] === pid) return i;
  }
  return -1;
}

export function fanResponse(result: ElmResult, command: string, action: FanAction) {
  const requestedService = command.trim().slice(0, 2).toUpperCase();
  const positiveService =
    action.type === "kwp-output" ? 0x70 : action.type === "uds-routine" ? 0x71 : null;
  let rejection: number | undefined;
  let confirmed = positiveService === null;

  for (const line of result.lines) {
    // ELM numbers long responses from 0; later lines only carry continuation data.
    const frame = line.match(/^(?:(\d+):\s*)?([\da-f ]+)$/i);
    if (!frame?.[2] || (frame[1] !== undefined && frame[1] !== "0")) continue;

    // Normally ATH0 hides CAN headers. Also accept displayed single and first frames.
    const payload = frame[2].replace(/^[\da-f]{3}\s+(?:0[0-7]|1[\da-f]\s+[\da-f]{2})\s+/i, "");
    const hex = normalizeHex(payload);
    if (hex.length % 2 !== 0) continue;
    const service = hex.slice(0, 2);
    if (service === "7F" && hex.slice(2, 4) === requestedService && hex.length >= 6) {
      rejection ??= parseInt(hex.slice(4, 6), 16);
    }
    if (positiveService !== null && service === hexByte(positiveService)) confirmed = true;
  }

  return { rejection, positiveService, confirmed };
}

export function nrcText(code: number | undefined): string {
  if (code === undefined) return "неизвестная ошибка";
  const text = NRC[code];
  return text ? `${text} (0x${hexByte(code)})` : `код 0x${hexByte(code)}`;
}
