import {
  configureProtocolForProfile,
  Elm327Client,
  type ElmResult,
  isNegativeResponse,
  probeTimeoutMs,
  profileProbeCandidates,
} from "../obd/elm327";
import { SerialTransport } from "../serial/transport";
import type { EcuProfile } from "../types";
import { logToFile } from "../logging";
import { sleep } from "../util";
import type { HardwareTestStep } from "./types";

export const BAUD_CANDIDATES = [38400, 115200, 9600];

export async function openAndProbe(
  path: string,
  requestedBaud?: number,
): Promise<
  | { ok: true; transport: SerialTransport; elm: Elm327Client; baudRate: number; attempts: string[] }
  | { ok: false; attempts: string[] }
> {
  const candidates = requestedBaud ? [requestedBaud] : BAUD_CANDIDATES;
  const attempts: string[] = [];

  for (const baudRate of candidates) {
    const transport = new SerialTransport(path, baudRate);
    let elm: Elm327Client | null = null;
    try {
      await transport.open();
      elm = new Elm327Client(
        transport,
        () => {},
        (message) => logToFile(`[hardware-test elm ${transport.label}] ${message}`),
      );
      // После открытия USB-COM части адаптеров нужно короткое время на инициализацию.
      // Пустой CR будит ELM327 и завершает недописанную команду прошлой сессии.
      await sleep(150);
      try {
        await transport.write("\r");
        await sleep(120);
      } catch {
        // Ошибка записи проявится на первой команде ниже.
      }

      let answered = false;
      for (const probe of ["ATI", "ATE0", "ATI"]) {
        try {
          const result = await elm.command(probe, { timeoutMs: probe === "ATI" ? 1700 : 1200 });
          if (result.ok) {
            answered = true;
            break;
          }
        } catch {
          // Пробуем следующую команду синхронизации.
        }
      }
      if (answered) {
        return { ok: true, transport, elm, baudRate, attempts };
      }
      attempts.push(`${baudRate}: порт открыт, ELM327 не ответил`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      attempts.push(`${baudRate}: ${shortError(message)}`);
    }
    try {
      await elm?.close();
    } catch {
      // ignore
    }
    try {
      await transport.close();
    } catch {
      // ignore
    }
  }

  logToFile(`[hardware-test] probe failed ${path}: ${attempts.join(" | ")}`);
  return { ok: false, attempts };
}

export async function applyFormatting(elm: Elm327Client): Promise<void> {
  for (const command of ["ATE0", "ATL0", "ATS0", "ATH0", "ATAL"]) {
    try {
      await elm.command(command, { timeoutMs: 1400, quiet: true });
    } catch {
      // Не все клоны поддерживают полный набор AT-команд.
    }
  }
}

export async function probeVehicleBus(
  elm: Elm327Client,
  profile: EcuProfile,
): Promise<{ step: HardwareTestStep; protocol?: string }> {
  const candidates = [
    profile.protocol,
    ...(profile.protocolCandidates ?? []),
    "0",
  ].filter((value, index, array) => array.indexOf(value) === index);
  const failures: string[] = [];

  for (const protocol of candidates) {
    try {
      // Сбрасываем зависшую K-line инициализацию перед следующей попыткой.
      try {
        await elm.command("ATPC", { timeoutMs: 3000, quiet: true });
      } catch {
        // Некоторые клоны не отвечают на ATPC — пробуем дальше.
      }
      const selected = await elm.command(`ATSP${protocol}`, { timeoutMs: 1400, quiet: true });
      if (!selected.ok) {
        failures.push(`${protocol}: ${selected.error ?? "протокол не принят адаптером"}`);
        continue;
      }
      await applyFormatting(elm);
      await configureProtocolForProfile(elm, profile, protocol);
      const timeoutMs = probeTimeoutMs(protocol);
      let lastFailure = "нет ответа";
      for (const probe of profileProbeCandidates(profile, protocol)) {
        const result = await elm.command(probe, { timeoutMs, quiet: true });
        if (result.ok && !isNegativeResponse(result)) {
          return {
            protocol,
            step: {
              key: "bus",
              title: "Связь с ЭБУ",
              status: "ok",
              detail: `ЭБУ ответил на ${probe} по протоколу ${protocol}.`,
            },
          };
        }
        lastFailure = result.ok ? `ЭБУ отклонил ${probe}` : result.error ?? "нет ответа";
      }
      failures.push(`${protocol}: ${lastFailure}`);
    } catch (error) {
      failures.push(`${protocol}: ${shortError(error instanceof Error ? error.message : String(error))}`);
    }
  }

  return {
    step: {
      key: "bus",
      title: "Связь с ЭБУ",
      status: "error",
      detail: `Адаптер исправен, но ЭБУ не ответил. ${failures.slice(0, 3).join("; ")}`,
      advice: "Включите зажигание, проверьте K-line/CAN и выбор профиля. Для Logan с K-line важны контакты и целостность кабеля до ЭБУ.",
    },
  };
}

export function parseVoltage(result: ElmResult): number | null {
  const match = result.lines.join(" ").match(/(\d+(?:[.,]\d+)?)\s*V/i);
  if (!match?.[1]) return null;
  const voltage = Number(match[1].replace(",", "."));
  return Number.isFinite(voltage) ? voltage : null;
}

export function shortError(message: string): string {
  return message.replace(/\s+/g, " ").slice(0, 140);
}
