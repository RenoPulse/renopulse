import { Elm327Client, type ElmResult } from "../obd/elm327";
import { listSerialPorts, type Transport } from "../serial/transport";
import { SimulatedTransport } from "../sim/simulator";
import type { EcuProfile, PortInfo } from "../types";
import { formatError, logToFile } from "../logging";
import { applyFormatting, openAndProbe, parseVoltage, probeVehicleBus } from "./shared";
import type { HardwareTestOptions, HardwareTestResult, HardwareTestStep } from "./types";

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
