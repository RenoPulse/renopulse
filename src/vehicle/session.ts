import { Elm327Client, isNegativeResponse, probeTimeoutMs, type ElmResult } from "../obd/elm327";
import { formatError, logToFile } from "../logging";
import { SerialTransport, type Transport } from "../serial/transport";
import { SimulatedTransport } from "../sim/simulator";
import type { ConnectOptions } from "../types";
import { sleep } from "../util";
import { initialIacState, initialState } from "./session-core";
import { VehicleScan } from "./session-scan";

const BAUD_CANDIDATES = [38400, 115200, 9600];

export class VehicleSession extends VehicleScan {
  async connect(options: ConnectOptions): Promise<void> {
    if (this.state.connecting) throw new Error("Подключение уже выполняется");
    if (this.elm) await this.disconnect();

    const profile = this.profiles.find((p) => p.id === options.profileId);
    if (!profile) throw new Error(`Профиль «${options.profileId}» не найден`);

    this.profile = profile;
    this.fanIds = {};
    this.dtcReadable = false;
    this.state = {
      ...initialState(),
      recording: { ...this.state.recording, active: false },
      iac: initialIacState(Boolean(profile.iac)),
      connecting: true,
      demo: Boolean(options.simulator),
      port: options.port,
      baudRate: options.baudRate ?? null,
      profileId: profile.id,
    };
    this.emitState();
    this.log(
      "info",
      options.simulator
        ? `Запуск демо-стенда (виртуальный vLinker FS + ${profile.name})`
        : `Подключение к ${options.port} (${profile.name})`,
    );

    let elm: Elm327Client | null = null;
    try {
      if (options.simulator) {
        const transport = new SimulatedTransport();
        await transport.open();
        this.transport = transport;
        elm = this.createElm(transport);
        this.elm = elm;
      } else {
        const opened = await this.openSerial(options.port, options.baudRate);
        this.transport = opened.transport;
        elm = opened.elm;
        this.elm = elm;
        this.state.baudRate = opened.baudRate;
      }

      const info = await elm.init(profile);
      this.state.adapter = {
        name: info.adapter,
        protocol: info.protocol,
        protocolCode: info.protocolCode,
        voltage: info.voltage,
      };
      this.log("ok", `Адаптер: ${info.adapter} · ${info.protocol}`);

      const sessionTimeout = probeTimeoutMs(profile.protocol);
      for (const sessionCommand of profile.session ?? []) {
        const result = await elm.command(sessionCommand, { timeoutMs: sessionTimeout });
        if (!result.ok || isNegativeResponse(result)) {
          this.log(
            "warn",
            `Сессия «${sessionCommand}» не принята: ${result.error ?? "ЭБУ отклонил запрос"}`,
          );
        }
      }

      await this.detectSupportedPids(elm);
      await this.identify(elm);

      this.state.connected = true;
      this.state.connecting = false;
      this.state.error = null;
      this.emitState();
      this.log("ok", "Связь с автомобилем установлена");
      this.startKeepalive();
      this.startPolling();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("error", `Не удалось подключиться: ${message}`);
      logToFile(`[connect] ${formatError(error)}`);
      try {
        await elm?.close();
      } catch {
        // ignore
      }
      this.stopKeepalive();
      this.elm = null;
      this.transport = null;
      this.state.connecting = false;
      this.state.connected = false;
      this.state.error = message;
      this.emitState();
      throw error;
    }
  }

  protected async openSerial(
    path: string,
    requestedBaud?: number,
  ): Promise<{ transport: SerialTransport; elm: Elm327Client; baudRate: number }> {
    const candidates = requestedBaud ? [requestedBaud] : BAUD_CANDIDATES;
    let lastError: Error | null = null;

    for (const baudRate of candidates) {
      const transport = new SerialTransport(path, baudRate);
      let elm: Elm327Client | null = null;
      try {
        this.log("info", `Проверка ${path} на ${baudRate} бод`);
        await transport.open();
        elm = this.createElm(transport);

        // USB-сериал адаптера может занять время на инициализацию после открытия порта.
        // Пустой CR будит ELM327 и завершает возможную недописанную команду прошлой сессии.
        await sleep(150);
        try {
          await transport.write("\r");
          await sleep(120);
        } catch {
          // Ошибка записи будет поймана на первой настоящей команде.
        }

        let answered = false;
        for (const probe of ["ATI", "ATE0", "ATI"]) {
          try {
            const result = await elm.command(probe, { timeoutMs: probe === "ATI" ? 1800 : 1300 });
            if (result.ok) {
              answered = true;
              break;
            }
          } catch {
            // Пробуем следующую команду синхронизации.
          }
        }
        if (!answered) {
          throw new Error("адаптер не ответил на ATI/ATE0");
        }
        this.log("info", `Порт ${path} открыт на ${baudRate} бод`);
        return { transport, elm, baudRate };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        this.log("warn", `${path} @ ${baudRate}: ${lastError.message}`);
        logToFile(`[serial ${path} @ ${baudRate}] ${formatError(lastError)}`);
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
    }

    const hint =
      lastError?.message.includes("Access denied") || lastError?.message.includes("BUSY")
        ? " Порт занят другой программой (Renault Clip, Forscan, диагностический сканер)."
        : "";
    throw new Error(
      `Не удалось открыть ${path}: ${lastError?.message ?? "нет связи"}.${hint} Проверьте драйвер USB-адаптера и выберите скорость вручную.`,
    );
  }

  async disconnect(): Promise<void> {
    this.assertAdaptationResetIdle();
    await this.stopIacForDisconnect();
    this.stopKeepalive();
    this.stopPolling();
    if (this.recordingActive) this.stopRecording("отключение");
    if (this.state.fan.speed) await this.stopFan("отключение");
    this.clearFanTimers();

    const elm = this.elm;
    this.elm = null;
    this.transport = null;
    this.supportedPids = null;
    this.dtcReadable = false;
    if (elm) {
      try {
        await elm.close();
      } catch {
        // ignore
      }
    }

    this.state = {
      ...initialState(),
      recording: { ...this.state.recording, active: false },
      profileId: this.state.profileId,
      port: this.state.port,
      demo: this.state.demo,
    };
    this.emitState();
    this.log("info", "Отключено");
  }

  async raw(command: string): Promise<ElmResult> {
    this.assertAdaptationResetIdle();
    this.assertIacIdle();
    const elm = this.requireElm();
    const clean = command.trim();
    if (!clean) throw new Error("Пустая команда");
    if (clean.length > 200) throw new Error("Команда слишком длинная");
    if (/[\r\n]/.test(clean)) throw new Error("Команда должна быть одной строкой");
    if (/[^\x20-\x7E]/.test(clean)) throw new Error("Команда содержит недопустимые символы");
    return elm.command(clean, { timeoutMs: 8000 });
  }

  async refreshIdentity(): Promise<void> {
    this.assertAdaptationResetIdle();
    this.assertIacIdle();
    const elm = this.requireElm();
    const vin = await this.readVin(elm);
    if (vin) {
      this.state.vin = vin;
      this.emitState();
    }
    await this.readDtcs();
  }

}
