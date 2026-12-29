import type { EcuProfile } from "../../types";
import type { ElmResult } from "./types";

/** K-line 5-baud init can take 3-4 s before the ECU answers the first request. */
const KLINE_PROBE_TIMEOUT_MS = 6500;
const STD_PROBE_TIMEOUT_MS = 3500;

export function probeTimeoutMs(protocol: string): number {
  return protocol === "3" || protocol === "4" || protocol === "5"
    ? KLINE_PROBE_TIMEOUT_MS
    : STD_PROBE_TIMEOUT_MS;
}

/**
 * First request used to verify a profile. K-line ECUs differ: Sirius 32 answers
 * 10 A0 but rejects 3E 00, while many OBD ECUs only answer 01 00.
 */
export function profileProbeCandidates(profile: EcuProfile, protocol: string): string[] {
  const kline = protocol === "3" || protocol === "4" || protocol === "5";
  const candidates = [profile.probe ?? (kline ? "3E 00" : "01 00")];
  if (kline) candidates.push("10 A0", "21 80", "3E 00", "01 00");
  else candidates.push("3E 00", "01 00");
  return candidates.filter(
    (value, index, array) => Boolean(value) && array.indexOf(value) === index,
  );
}

/** A valid KWP/OBD response can still be a negative response (7F ...). */
export function isNegativeResponse(result: ElmResult): boolean {
  const hex = result.hex.toUpperCase();
  if (hex.startsWith("7F")) return true;
  if (hex.length < 6) return false;

  const first = parseInt(hex.slice(0, 2), 16);
  // K-line message: format byte + target + source before the service.
  if (first >= 0x80) return hex.slice(6).startsWith("7F");
  // CAN single frame: PCI length before the service.
  if (first >= 0x01 && first <= 0x07) return hex.slice(2).startsWith("7F");
  return false;
}
