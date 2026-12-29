import {
  configureProtocolForProfile,
  Elm327Client,
  isNegativeResponse,
  probeTimeoutMs,
  profileProbeCandidates,
  type ElmResult,
} from "./obd/elm327";
import { listSerialPorts, SerialTransport, type Transport } from "./serial/transport";
import { SimulatedTransport } from "./sim/simulator";
import type { EcuProfile, PortInfo } from "./types";
import { formatError, logToFile } from "./logging";
import { sleep } from "./util";

export type HardwareStepStatus = "ok" | "warn" | "error" | "skipped";

export interface HardwareTestStep {
  key: string;
  title: string;
  status: HardwareStepStatus;
  detail: string;
  advice?: string;
}

export interface HardwareTestResult {
  ok: boolean;
  summary: string;
  steps: HardwareTestStep[];
  port: string | null;
  baudRate: number | null;
  adapter: string | null;
  voltage: number | null;
  testedAt: number;
}

export interface HardwareTestOptions {
  port: string;
  baudRate?: number;
  profileId: string;
  simulator?: boolean;
}

export interface ProfileDetectOptions {
  port: string;
  baudRate?: number;
  simulator?: boolean;
  profileIds?: string[];
}

export interface ProfileDetectCandidate {
  profileId: string;
  name: string;
  vehicle: string;
  ecu: string;
  status: "ok" | "no-response" | "error";
  detail: string;
  protocol?: string;
}

export interface ProfileDetectResult {
  ok: boolean;
  summary: string;
  candidates: ProfileDetectCandidate[];
  recommendedProfileId: string | null;
  port: string | null;
  baudRate: number | null;
  adapter: string | null;
  testedAt: number;
}

const BAUD_CANDIDATES = [38400, 115200, 9600];

export async function runHardwareTest(
  options: HardwareTestOptions,
  profiles: EcuProfile[],
): Promise<HardwareTestResult> {
  const profile = profiles.find((item) => item.id === options.profileId);
  if (!profile) throw new Error("Не выбран профиль ЭБУ");

  const steps: HardwareTestStep[] = [];
  const ports = await listSerialPorts().catch(() => [] as PortInfo[]);
  const simulator = Boolean(options.simulator) || options.port === "__sim__";
  const portInfo = simulator ? null : ports.find((port) => port.path === options.port) ?? null;
  let transport: Transport | null = null;
  let elm: Elm327Client | null = null;
  let baudRate: number | null = null;
  let adapter: string | null = null;
  let voltage: number | null = null;

  logToFile(`[hardware-test] start port=${options.port} baud=${options.baudRate ?? "auto"} profile=${profile.id} simulator=${simulator}`);

  try {
    if (simulator) {
      steps.push({
        key: "driver",
        title: "USB-драйвер",
        status: "skipped",
        detail: "Демо-стенд не использует USB-драйвер.",
      });
      const simulated = new SimulatedTransport();
      await simulated.open();
      transport = simulated;
      baudRate = null;
    } else {
      if (!portInfo) {
        steps.push({
          key: "driver",
          title: "USB-драйвер",
          status: "error",
          detail: ports.length
            ? `Выбранный порт ${options.port} не найден в системе.`
            : "Windows не видит ни одного USB-COM устройства.",
          advice: "Переподключите адаптер, проверьте USB-кабель/порт и установите драйвер чипа адаптера (FTDI, CH340/CH910, CP210x).",
        });
        return finish(steps, options.port, null, null, null);
      }

      const ids = [portInfo.vendorId && `VID ${portInfo.vendorId}`, portInfo.productId && `PID ${portInfo.productId}`]
        .filter(Boolean)
        .join(" · ");
      steps.push({
        key: "driver",
        title: "USB-драйвер",
        status: portInfo.likelyAdapter ? "ok" : "warn",
        detail: [
          `${portInfo.path} найден`,
          portInfo.friendlyName,
          portInfo.manufacturer,
          ids,
        ].filter(Boolean).join(" · "),
        advice: portInfo.likelyAdapter
          ? undefined
          : "Устройство не похоже на типичный ELM327/vLinker. Если дальше тест не пройдёт, проверьте драйвер USB-UART.",
      });

      const opened = await openAndProbe(options.port, options.baudRate);
      if (!opened.ok) {
        steps.push({
          key: "port",
          title: "COM-порт",
          status: "error",
          detail: `Не удалось получить ответ ELM327 через ${options.port}. Попытки: ${opened.attempts.join("; ") || "нет"}`,
          advice: "Если порт не открывается — закройте Renault Clip/Forscan. Если порт открывается, но адаптер молчит — проверьте USB-кабель и попробуйте 38400 или 115200 вручную.",
        });
        return finish(steps, options.port, null, null, null);
      }

      transport = opened.transport;
      elm = opened.elm;
      baudRate = opened.baudRate;
      steps.push({
        key: "port",
        title: "COM-порт",
        status: "ok",
        detail: `${options.port} открыт на ${baudRate} бод.${opened.attempts.length > 1 ? ` Попытки: ${opened.attempts.join("; ")}` : ""}`,
      });
    }

    if (!elm && transport) {
      elm = new Elm327Client(
        transport,
        () => {},
        (message) => logToFile(`[hardware-test elm] ${message}`),
      );
    }
    if (!elm) throw new Error("Не удалось создать клиент адаптера");
    const client = elm;

    const readIdentity = async (command: "ATI" | "AT@1"): Promise<ElmResult> => {
      try {
        return await client.command(command, { timeoutMs: 1800, quiet: command !== "ATI" });
      } catch (error) {
        return {
          command,
          lines: [],
          hex: "",
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          raw: "",
        };
      }
    };

    let identity = await readIdentity("ATI");
    let identityCommand: "ATI" | "AT@1" = "ATI";
    adapter = identity.lines[0]?.trim() || null;
    if (!identity.ok || !adapter) {
      const fallback = await readIdentity("AT@1");
      const fallbackName = fallback.lines[0]?.trim() || null;
      if (fallback.ok && fallbackName) {
        identity = fallback;
        identityCommand = "AT@1";
        adapter = fallbackName;
      }
    }

    if (adapter) {
      const knownName = /vlinker|elm327/i.test(adapter);
      steps.push({
        key: "adapter",
        title: "ELM327-адаптер",
        status: knownName && identityCommand === "ATI" ? "ok" : "warn",
        detail: identityCommand === "ATI"
          ? `Ответ адаптера: ${adapter}`
          : `ATI не отвечает, но ${identityCommand} вернул: ${adapter}`,
        advice: knownName
          ? identityCommand === "ATI"
            ? undefined
            : "ATI на части клонов нестабильна. Это не блокирует диагностику, если остальные шаги проходят."
          : "Адаптер отвечает нестандартным именем. Это может быть клон; важнее, чтобы прошли следующие шаги.",
      });
    } else {
      steps.push({
        key: "adapter",
        title: "ELM327-адаптер",
        status: "warn",
        detail: identity.error ?? "Адаптер не ответил на ATI.",
        advice: "ATI не обязательна для диагностики: адаптер уже ответил на команды синхронизации, поэтому проверка продолжается.",
      });
    }

    await applyFormatting(elm);

    let voltageDetail = "Адаптер не сообщил напряжение.";
    try {
      const rv = await elm.command("ATRV", { timeoutMs: 1800 });
      voltage = parseVoltage(rv);
      if (rv.raw) voltageDetail = `Адаптер ответил «${rv.raw}», напряжение не распознано.`;
    } catch (error) {
      voltageDetail = `Не удалось измерить напряжение: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (voltage !== null && voltage >= 10.5) {
      steps.push({
        key: "power",
        title: "Питание через OBD-кабель",
        status: "ok",
        detail: `На разъёме измерено ${voltage.toFixed(1)} В.`,
      });
    } else if (voltage !== null) {
      steps.push({
        key: "power",
        title: "Питание через OBD-кабель",
        status: "error",
        detail: `На разъёме только ${voltage.toFixed(1)} В.`,
        advice: "Проверьте OBD-удлинитель/кабель, предохранитель диагностического разъёма и контакт pin 16.",
      });
    } else {
      steps.push({
        key: "power",
        title: "Питание через OBD-кабель",
        status: "warn",
        detail: voltageDetail,
        advice: "Некоторые клоны не поддерживают ATRV. Это не доказывает неисправность кабеля.",
      });
    }

    const bus = await probeVehicleBus(elm, profile);
    steps.push(bus.step);

    return finish(steps, options.port, baudRate, adapter, voltage);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logToFile(`[hardware-test] ${formatError(error)}`);
    steps.push({
      key: "internal",
      title: "Самопроверка",
      status: "error",
      detail: message,
    });
    return finish(steps, options.port, baudRate, adapter, voltage);
  } finally {
    try {
      await elm?.close();
    } catch {
      // ignore
    }
    try {
      if (transport && transport.isOpen) await transport.close();
    } catch {
      // ignore
    }
    logToFile("[hardware-test] complete");
  }
}

async function openAndProbe(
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

async function applyFormatting(elm: Elm327Client): Promise<void> {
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

function parseVoltage(result: ElmResult): number | null {
  const match = result.lines.join(" ").match(/(\d+(?:[.,]\d+)?)\s*V/i);
  if (!match?.[1]) return null;
  const voltage = Number(match[1].replace(",", "."));
  return Number.isFinite(voltage) ? voltage : null;
}

function finish(
  steps: HardwareTestStep[],
  port: string,
  baudRate: number | null,
  adapter: string | null,
  voltage: number | null,
): HardwareTestResult {
  const error = steps.find((step) => step.status === "error");
  const warning = steps.find((step) => step.status === "warn");
  const ok = !error;
  return {
    ok,
    summary: error
      ? `${error.title}: ${error.detail}`
      : warning
        ? `Проверка пройдена с замечанием: ${warning.detail}`
        : "USB, адаптер, кабель и связь с ЭБУ работают.",
    steps,
    port,
    baudRate,
    adapter,
    voltage,
    testedAt: Date.now(),
  };
}

export async function detectProfiles(
  options: ProfileDetectOptions,
  profiles: EcuProfile[],
): Promise<ProfileDetectResult> {
  const simulator = Boolean(options.simulator) || options.port === "__sim__";
  const selected = options.profileIds?.length
    ? profiles.filter((p) => options.profileIds!.includes(p.id))
    : profiles.filter((p) => /logan|renault|dacia|k-line|kwp|uds/i.test(`${p.vehicle} ${p.name} ${p.ecu} ${p.description ?? ""}`));
  const candidatesToTest = selected.length ? selected : profiles;

  logToFile(
    `[profile-detect] start port=${options.port} baud=${options.baudRate ?? "auto"} simulator=${simulator} profiles=${candidatesToTest.map((p) => p.id).join(",")}`,
  );

  let transport: Transport | null = null;
  let elm: Elm327Client | null = null;
  let baudRate: number | null = null;
  let adapter: string | null = null;

  try {
    if (simulator) {
      const simulated = new SimulatedTransport();
      await simulated.open();
      transport = simulated;
    } else {
      const opened = await openAndProbe(options.port, options.baudRate);
      if (!opened.ok) {
        return {
          ok: false,
          summary: `Не удалось открыть адаптер: ${opened.attempts.join("; ") || "нет ответа"}`,
          candidates: [],
          recommendedProfileId: null,
          port: options.port,
          baudRate: null,
          adapter: null,
          testedAt: Date.now(),
        };
      }
      transport = opened.transport;
      elm = opened.elm;
      baudRate = opened.baudRate;
    }

    if (!elm && transport) {
      elm = new Elm327Client(
        transport,
        () => {},
        (message) => logToFile(`[profile-detect elm] ${message}`),
      );
    }
    if (!elm) throw new Error("Не удалось создать клиент адаптера");
    const client = elm;

    try {
      const ati = await client.command("ATI", { timeoutMs: 1800, quiet: true });
      adapter = ati.lines[0]?.trim() || null;
    } catch {
      // ignore
    }
    await applyFormatting(client);

    const candidates: ProfileDetectCandidate[] = [];
    for (const profile of candidatesToTest) {
      try {
        const bus = await probeVehicleBus(client, profile);
        if (bus.step.status === "ok") {
          candidates.push({
            profileId: profile.id,
            name: profile.name,
            vehicle: profile.vehicle,
            ecu: profile.ecu,
            status: "ok",
            detail: bus.step.detail,
            protocol: bus.protocol,
          });
          // Проверенный профиль уже дал ответ — не гоняем остальные
          // протоколы и адреса, иначе поиск занимает больше минуты.
          if (profile.verified) break;
        } else {
          candidates.push({
            profileId: profile.id,
            name: profile.name,
            vehicle: profile.vehicle,
            ecu: profile.ecu,
            status: "no-response",
            detail: bus.step.detail,
          });
        }
      } catch (error) {
        candidates.push({
          profileId: profile.id,
          name: profile.name,
          vehicle: profile.vehicle,
          ecu: profile.ecu,
          status: "error",
          detail: shortError(error instanceof Error ? error.message : String(error)),
        });
      }
    }

    const recommended = candidates.find((c) => c.status === "ok") ?? null;
    const okCount = candidates.filter((c) => c.status === "ok").length;
    const summary = recommended
      ? okCount === 1
        ? `Подходит профиль: ${recommended.name}`
        : `Найдено подходящих профилей: ${okCount}. Рекомендуется: ${recommended.name}`
      : "Ни один профиль не получил ответ от ЭБУ. Проверьте зажигание, K-line/CAN и кабель.";

    return {
      ok: Boolean(recommended),
      summary,
      candidates,
      recommendedProfileId: recommended?.profileId ?? null,
      port: options.port,
      baudRate,
      adapter,
      testedAt: Date.now(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logToFile(`[profile-detect] ${formatError(error)}`);
    return {
      ok: false,
      summary: message,
      candidates: [],
      recommendedProfileId: null,
      port: options.port,
      baudRate,
      adapter,
      testedAt: Date.now(),
    };
  } finally {
    try {
      await elm?.close();
    } catch {}
    try {
      if (transport && transport.isOpen) await transport.close();
    } catch {}
    logToFile("[profile-detect] complete");
  }
}

function shortError(message: string): string {
  return message.replace(/\s+/g, " ").slice(0, 140);
}
