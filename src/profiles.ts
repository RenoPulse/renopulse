import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { EcuProfile } from "./types";
import logan1 from "../profiles/logan-1-ems3132.json";
import sirius from "../profiles/renault-kline-sirius32.json";
import logan2 from "../profiles/logan-2-uds.json";
import fordTourneoConnect from "../profiles/ford-tourneo-connect-2007.json";

const EMBEDDED: EcuProfile[] = [
  // Проверенный Sirius 32 идёт первым: у Logan I с 0x7A автопоиск
  // не должен тратить время на профили с другим адресом/протоколом.
  sirius as EcuProfile,
  logan1 as EcuProfile,
  logan2 as EcuProfile,
  fordTourneoConnect as EcuProfile,
];

function isValidProfile(value: unknown): value is EcuProfile {
  if (!value || typeof value !== "object") return false;
  const p = value as Partial<EcuProfile>;
  return (
    typeof p.id === "string" &&
    typeof p.name === "string" &&
    typeof p.protocol === "string" &&
    !!p.fan &&
    !!p.fan.low &&
    !!p.fan.high &&
    typeof p.fan.low.type === "string" &&
    typeof p.fan.high.type === "string"
  );
}

function profileDirs(): string[] {
  const dirs = new Set<string>();
  dirs.add(resolve(process.cwd(), "profiles"));
  dirs.add(resolve(dirname(process.execPath), "profiles"));
  // src/profiles.ts -> ../profiles (в dev-режиме)
  dirs.add(resolve(import.meta.dir, "..", "profiles"));
  return [...dirs];
}

/**
 * Встроенные профили + любые *.json из папки profiles рядом с exe/проектом.
 * Пользовательские профили с тем же id заменяют встроенные.
 */
export function loadProfiles(): EcuProfile[] {
  const byId = new Map<string, EcuProfile>();
  for (const profile of EMBEDDED) byId.set(profile.id, profile);

  const seenDirs = new Set<string>();
  for (const dir of profileDirs()) {
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    if (!existsSync(dir)) continue;
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".json"));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const raw = readFileSync(join(dir, file), "utf8");
        const parsed: unknown = JSON.parse(raw);
        if (isValidProfile(parsed)) byId.set(parsed.id, parsed);
      } catch (error) {
        console.warn(`[profiles] не удалось прочитать ${join(dir, file)}:`, error);
      }
    }
  }

  return [...byId.values()];
}

export function findProfile(profiles: EcuProfile[], id: string): EcuProfile | undefined {
  return profiles.find((p) => p.id === id);
}
