import { decodeDtc, parseDtcList } from "../obd/dtc";
import { decodeMonitorStatus, decodeSupportedPids } from "../obd/diagnostics";
import {
  configureProtocolForProfile,
  Elm327Client,
  isNegativeResponse,
  payloadBytes,
  probeTimeoutMs,
  profileProbeCandidates,
  spacedHex,
  type ElmResult,
} from "../obd/elm327";
import { PID_DEFINITIONS } from "../obd/pids";
import { formatError, logToFile } from "../logging";
import { SerialTransport, type Transport } from "../serial/transport";
import { SimulatedTransport } from "../sim/simulator";
import type {
  AdaptationResetConfig,
  AdaptationResetState,
  AdapterInfo,
  ConnectOptions,
  Dtc,
  DtcKind,
  EcuProfile,
  FanAction,
  FanSpeed,
  LiveData,
  LogEntry,
  LogLevel,
  VehicleState,
} from "../types";
import { clamp, hexByte, isAsciiVin, normalizeHex, round, sleep } from "../util";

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

const BAUD_CANDIDATES = [38400, 115200, 9600];
const KWP_DTC_READ_COMMANDS = ["18 00 FF 00", "18 02 FF 00", "18 00 FF FF"];
const KLINE_KEEPALIVE_MS = 2500;
const MAX_LOGS = 400;

function isKlineProtocol(protocol: string): boolean {
  return protocol === "3" || protocol === "4" || protocol === "5";
}
const MAX_RECORDING_SAMPLES = 20_000;
const RECORDING_KEYS: (keyof LiveData)[] = [
  "rpm",
  "coolant",
  "speed",
  "voltage",
  "load",
  "throttle",
  "intake",
  "maf",
  "map",
  "fuelPressure",
  "timingAdvance",
  "fuelTrimShort",
  "fuelTrimLong",
  "fuelLevel",
  "runtime",
];

function initialState(): VehicleState {
  return {
    connected: false,
    connecting: false,
    demo: false,
    port: null,
    baudRate: null,
    profileId: null,
    adapter: null,
    vin: null,
    ecu: null,
    live: {},
    dtcs: { stored: [], pending: [], permanent: [], readAt: null, supported: true },
    monitor: { mil: null, dtcCount: null, compressionIgnition: null, readiness: [], readAt: null },
    freezeFrame: { dtc: null, values: {}, raw: null, readAt: null },
    recording: { active: false, startedAt: null, samples: 0, lastSampleAt: null },
    fan: { speed: 0, until: null, total: 0, secondsLeft: 0, command: null, error: null },
    adaptationReset: { inProgress: false, lastAt: null, lastOk: null, lastMessage: null },
    scanning: false,
    error: null,
    lastUpdate: Date.now(),
  };
}

export class VehicleSession {
  state: VehicleState = initialState();

  private profiles: EcuProfile[];
  private profile: EcuProfile | null = null;
  private transport: Transport | null = null;
  private elm: Elm327Client | null = null;

  private stateListeners = new Set<(state: VehicleState) => void>();
  private logListeners = new Set<(entry: LogEntry) => void>();
  private logs: LogEntry[] = [];
  private logId = 0;

  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pollInFlight = false;
  private suspendPolling = false;

  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private keepaliveInFlight = false;
  private keepaliveFails = 0;
  private sessionRecoveryPromise: Promise<boolean> | null = null;
  private sessionRecoverWarned = false;

  private adaptationResetPromise: Promise<AdaptationResetState> | null = null;

  private fanRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private fanTimeout: ReturnType<typeof setTimeout> | null = null;
  private fanTicker: ReturnType<typeof setInterval> | null = null;
  private activeFanAction: FanAction | null = null;
  private activeFanSpeed: FanSpeed | null = null;
  private fanRefreshFails = 0;
  private stoppingFanPromise: Promise<void> | null = null;
  private fanStopGeneration = 0;
  private lastSecondsLeft = -1;

  private fanIds: { low?: string; high?: string } = {};

  private supportedPids: Set<number> | null = null;
  private dtcReadable = false;
  private recordingRows: string[] = [];
  private recordingActive = false;

  constructor(profiles: EcuProfile[]) {
    this.profiles = profiles;
  }

  setProfiles(profiles: EcuProfile[]): void {
    this.profiles = profiles;
  }

  onState(listener: (state: VehicleState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onLog(listener: (entry: LogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  recentLogs(): LogEntry[] {
    return [...this.logs];
  }

  log(level: LogLevel, message: string): void {
    const entry: LogEntry = {
      id: ++this.logId,
      time: Date.now(),
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    for (const listener of this.logListeners) {
      try {
        listener(entry);
      } catch {
        // клиент отключился
      }
    }
  }

  private emitState(): void {
    this.state.lastUpdate = Date.now();
    for (const listener of this.stateListeners) {
      try {
        listener(this.state);
      } catch {
        // клиент отключился
      }
    }
  }

  private requireElm(): Elm327Client {
    if (!this.elm?.isOpen) throw new Error("Нет связи с адаптером");
    return this.elm;
  }

  private createElm(transport: Transport): Elm327Client {
    return new Elm327Client(
      transport,
      (level, message) => this.log(level, message),
      (message) => logToFile(`[elm ${transport.label}] ${message}`),
    );
  }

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

  private async openSerial(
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

  private async detectSupportedPids(elm: Elm327Client): Promise<void> {
    this.supportedPids = null;
    const supported = new Set<number>();
    let responses = 0;
    let rejected = 0;

    for (const basePid of [0x00, 0x20, 0x40]) {
      try {
        const pid = hexByte(basePid);
        const result = await elm.command(`01 ${pid}`, { timeoutMs: 2200, quiet: true });
        if (!result.ok) continue;
        if (isNegativeResponse(result)) {
          rejected++;
          continue;
        }
        const bytes = payloadBytes(result);
        const index = findResponse(bytes, 0x41, basePid);
        if (index < 0) continue;
        for (const item of decodeSupportedPids(basePid, bytes.slice(index + 2, index + 6))) {
          supported.add(item);
        }
        responses++;
      } catch {
      }
    }

    if (responses && supported.size) {
      this.supportedPids = supported;
      this.log("info", `ЭБУ сообщил о поддержке ${supported.size} стандартных PID`);
      return;
    }

    // K-line ЭБУ (например Sirius 32) может вообще не поддерживать mode 01.
    // Не заваливаем его бесполезными запросами: отключаем опрос PID.
    const protocol = this.state.adapter?.protocolCode ?? this.profile?.protocol ?? "";
    if (isKlineProtocol(protocol) && (rejected > 0 || responses === 0)) {
      this.supportedPids = new Set();
      this.log("info", "ЭБУ не поддерживает стандартные OBD PID — опрос параметров отключён.");
    }
  }

  private isPidSupported(pidHex: string): boolean {
    if (!this.supportedPids) return true;
    return this.supportedPids.has(parseInt(pidHex, 16));
  }

  private async identify(elm: Elm327Client): Promise<void> {
    const profile = this.profile;
    if (!profile) return;

    const headerBytes = normalizeHex(profile.header ?? "");
    const address =
      headerBytes.length >= 6 ? headerBytes.slice(2, 4).toUpperCase() : null;
    this.state.ecu = { name: profile.ecu, address };

    const vin = await this.readVin(elm);
    if (vin) {
      this.state.vin = vin;
      this.log("ok", `VIN: ${vin}`);
    } else {
      this.log("warn", "VIN не прочитан — ЭБУ может не поддерживать mode 09/1A");
    }

    try {
      await this.readDtcs();
    } catch (error) {
      this.log("warn", `Чтение DTC: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async readVin(elm: Elm327Client): Promise<string | null> {
    await this.ensureSession(elm);
    const commands = this.profile?.vinCommands ?? ["09 02", "1A 90", "1A 91"];
    for (const command of commands) {
      try {
        const result = await elm.command(command, { timeoutMs: 6500 });
        if (!result.ok || isNegativeResponse(result)) continue;
        const bytes = payloadBytes(result);
        const text = bytes
          .map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : " "))
          .join("");
        const match = text.match(/[A-HJ-NPR-Z0-9]{17}/i);
        if (match && isAsciiVin(match[0])) return match[0].toUpperCase();
      } catch {
        // пробуем следующий вариант
      }
    }
    return null;
  }

  async disconnect(): Promise<void> {
    this.assertAdaptationResetIdle();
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

  async readDtcs(): Promise<{
    stored: Dtc[];
    pending: Dtc[];
    permanent: Dtc[];
  }> {
    this.assertAdaptationResetIdle();
    const elm = this.requireElm();
    if (!(await this.ensureSession(elm))) {
      this.log("warn", "Не удалось восстановить диагностическую сессию для чтения DTC.");
    }
    this.dtcReadable = false;
    const stored = await this.readDtcService("03", "stored");
    const pending = await this.readDtcService("07", "pending");
    const permanent = await this.readDtcService("0A", "permanent");

    this.state.dtcs = {
      stored,
      pending,
      permanent,
      readAt: Date.now(),
      supported: this.dtcReadable,
    };

    if (!this.dtcReadable) {
      this.log(
        "warn",
        "ЭБУ не поддерживает стандартное чтение DTC (03/07/0A и KWP 18 отклонены) — пустой список не означает отсутствие ошибок",
      );
    } else {
      const total = stored.length + pending.length + permanent.length;
      this.log(
        total ? "warn" : "ok",
        total ? `Найдено кодов неисправностей: ${total}` : "Коды неисправностей не найдены",
      );
    }

    await this.readMonitorStatus().catch((error) => {
      this.log("warn", `Статус MIL/readiness: ${error instanceof Error ? error.message : String(error)}`);
    });
    await this.readFreezeFrame().catch((error) => {
      this.log("warn", `Freeze frame: ${error instanceof Error ? error.message : String(error)}`);
    });

    this.emitState();
    return { stored, pending, permanent };
  }

  private async readMonitorStatus(): Promise<void> {
    const elm = this.requireElm();
    if (!this.isPidSupported("01")) return;

    const result = await elm.command("01 01", { timeoutMs: 3000, quiet: true });
    if (!result.ok || isNegativeResponse(result)) return;
    const bytes = payloadBytes(result);
    const index = findResponse(bytes, 0x41, 0x01);
    if (index < 0) return;
    this.state.monitor = decodeMonitorStatus(bytes.slice(index + 2, index + 6));
  }

  private async readFreezeFrame(): Promise<void> {
    const elm = this.requireElm();
    if (!this.isPidSupported("02")) return;
    const dtcResult = await elm.command("02 02", { timeoutMs: 3000, quiet: true });
    if (!dtcResult.ok) {
      this.state.freezeFrame = { dtc: null, values: {}, raw: null, readAt: Date.now() };
      return;
    }

    const dtcBytes = payloadBytes(dtcResult);
    const dtcIndex = findResponse(dtcBytes, 0x42, 0x02);
    const high = dtcIndex >= 0 ? dtcBytes[dtcIndex + 2] : undefined;
    const low = dtcIndex >= 0 ? dtcBytes[dtcIndex + 3] : undefined;
    if (high === undefined || low === undefined || (high === 0 && low === 0)) {
      this.state.freezeFrame = { dtc: null, values: {}, raw: null, readAt: Date.now() };
      return;
    }

    const decoded = decodeDtc(high, low);
    const frame: VehicleState["freezeFrame"] = {
      dtc: decoded.code,
      values: {},
      raw: decoded.raw,
      readAt: Date.now(),
    };

    const freezePids = ["0C", "0D", "05", "04", "0F", "10", "11", "42", "0B", "0E", "2F"];
    for (const pid of freezePids) {
      if (!this.isPidSupported(pid)) continue;
      const definition = PID_DEFINITIONS.find((item) => item.pid === pid);
      if (!definition) continue;
      const result = await elm.command(`02 ${pid}`, { timeoutMs: 2200, quiet: true });
      if (!result.ok) continue;
      const bytes = payloadBytes(result);
      const index = findResponse(bytes, 0x42, parseInt(pid, 16));
      if (index < 0) continue;
      const value = definition.decode(bytes.slice(index + 2));
      if (value !== undefined && Number.isFinite(value)) {
        frame.values[definition.key] = round(value, 2);
      }
    }

    this.state.freezeFrame = frame;
  }

  private async readDtcService(service: string, kind: DtcKind): Promise<Dtc[]> {
    const elm = this.requireElm();
    let result = await elm.command(service, { timeoutMs: 4000 });

    // На Renault K-line режим 03 часто недоступен — пробуем KWP2000 18.
    if (service === "03" && (!result.ok || negativeResponseCode(result, service) !== undefined)) {
      for (const command of KWP_DTC_READ_COMMANDS) {
        const candidate = await elm.command(command, { timeoutMs: 4500 });
        result = candidate;
        if (
          candidate.ok &&
          negativeResponseCode(candidate, "18") === undefined &&
          !isNegativeResponse(candidate)
        ) {
          break;
        }
      }
    }

    if (!result.ok) {
      if (service !== "03") return [];
      this.log("warn", `Чтение DTC (${service}): ${result.error ?? "нет ответа"}`);
      return [];
    }

    const rejection =
      negativeResponseCode(result, service) ?? negativeResponseCode(result, "18");
    if (rejection !== undefined || isNegativeResponse(result)) {
      if (service !== "03") return [];
      this.log(
        "warn",
        `Чтение DTC отклонено ЭБУ: ${rejection !== undefined ? nrcText(rejection) : "отрицательный ответ"}`,
      );
      return [];
    }

    this.dtcReadable = true;
    return parseDtcList(payloadBytes(result), kind);
  }

  async clearDtcs(): Promise<void> {
    this.assertAdaptationResetIdle();
    const elm = this.requireElm();
    if (!(await this.ensureSession(elm))) {
      throw new Error("ЭБУ не отвечает: не удалось восстановить диагностическую сессию.");
    }
    this.log("warn", "Стирание кодов неисправностей…");

    let result = await elm.command("04", { timeoutMs: 5000 });
    if (!result.ok || negativeResponseCode(result, "04") !== undefined) {
      result = await elm.command("14 FF 00", { timeoutMs: 5000 });
    }
    if (!result.ok) {
      throw new Error(`ЭБУ не подтвердил стирание: ${result.error ?? "нет ответа"}`);
    }

    const rejection = negativeResponseCode(result, "04") ?? negativeResponseCode(result, "14");
    if (rejection !== undefined) {
      throw new Error(`ЭБУ отклонил стирание: ${nrcText(rejection)}`);
    }

    const bytes = payloadBytes(result);
    const nrcIndex = bytes.indexOf(0x7f);
    if (nrcIndex >= 0) {
      throw new Error(`ЭБУ отклонил стирание: ${nrcText(bytes[nrcIndex + 2])}`);
    }

    this.state.dtcs = { stored: [], pending: [], permanent: [], readAt: Date.now() };
    this.state.freezeFrame = { dtc: null, values: {}, raw: null, readAt: Date.now() };
    await this.readMonitorStatus().catch(() => undefined);
    this.emitState();
    this.log("ok", "Коды неисправностей стёрты");
  }

  setFanIds(ids: { low?: string; high?: string }): void {
    const validate = (value: string | undefined, speed: FanSpeed): string | undefined => {
      if (!value) return undefined;
      const action = speed === 1 ? this.profile?.fan.low : this.profile?.fan.high;
      if (action?.type === "none") {
        throw new Error("Для этого профиля нет команд вентилятора — менять ID не нужно");
      }
      const clean = value.trim().toUpperCase().replace(/\s+/g, "");
      if (!/^[0-9A-F]+$/.test(clean) || clean.length % 2 !== 0) {
        throw new Error(`Некорректный ID «${value}»: нужны только hex-байты`);
      }
      if (clean.length < 2 || clean.length > 8) {
        throw new Error(`Некорректный ID «${value}»: нужно 1–4 байта в hex`);
      }

      const expectedLength =
        action?.type === "kwp-output" ? 2 : action?.type === "uds-routine" ? 4 : null;
      if (expectedLength && clean.length !== expectedLength) {
        const bytes = expectedLength / 2;
        const word = bytes === 1 ? "байт" : "байта";
        throw new Error(
          `Некорректный ID «${value}»: для этого профиля нужно ровно ${bytes} ${word} в hex`,
        );
      }
      return clean;
    };
    this.fanIds = { low: validate(ids.low, 1), high: validate(ids.high, 2) };
    this.log(
      "info",
      `ID вентилятора: низкая ${this.fanIds.low ?? "из профиля"}, высокая ${this.fanIds.high ?? "из профиля"}`,
    );
  }

  private async readPidNow(elm: Elm327Client, pid: string): Promise<number | undefined> {
    const definition = PID_DEFINITIONS.find((item) => item.pid === pid);
    if (!definition) return undefined;
    try {
      const result = await elm.command(`01 ${pid}`, { timeoutMs: 1800, quiet: true });
      if (!result.ok) return undefined;
      const bytes = payloadBytes(result);
      const index = findResponse(bytes, 0x41, parseInt(pid, 16));
      if (index < 0) return undefined;
      const value = definition.decode(bytes.slice(index + 2));
      return value !== undefined && Number.isFinite(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private async readAdapterVoltageNow(elm: Elm327Client): Promise<number | null> {
    try {
      const result = await elm.command("ATRV", { timeoutMs: 1500, quiet: true });
      const match = result.lines.join(" ").match(/(\d+(?:[.,]\d+)?)\s*V/i);
      if (!match) return null;
      const voltage = Number(match[1]?.replace(",", "."));
      return Number.isFinite(voltage) ? voltage : null;
    } catch {
      return null;
    }
  }

  startRecording(): void {
    if (!this.state.connected) throw new Error("Сначала подключитесь к автомобилю");
    const header = [
      "timestamp_iso",
      "timestamp_ms",
      ...RECORDING_KEYS,
      "fan_speed",
      "fan_seconds_left",
      "connected",
    ].join(",");
    this.recordingRows = [header];
    this.recordingActive = true;
    this.state.recording = {
      active: true,
      startedAt: Date.now(),
      samples: 0,
      lastSampleAt: null,
    };
    this.emitState();
    this.log("ok", "Запись параметров в CSV начата");
  }

  stopRecording(reason = "вручную"): number {
    if (!this.recordingActive) return this.state.recording.samples;
    this.recordingActive = false;
    this.state.recording.active = false;
    this.emitState();
    this.log("info", `Запись параметров остановлена (${reason}), точек: ${this.state.recording.samples}`);
    return this.state.recording.samples;
  }

  recordingCsv(): string {
    return this.recordingRows.length ? `${this.recordingRows.join("\r\n")}\r\n` : "";
  }

  private captureRecordingSample(): void {
    if (!this.recordingActive) return;
    const now = Date.now();
    const values = RECORDING_KEYS.map((key) => {
      const value = this.state.live[key];
      return value === undefined ? "" : String(round(value, 3));
    });
    const row = [
      new Date(now).toISOString(),
      String(now),
      ...values,
      String(this.state.fan.speed),
      String(this.state.fan.secondsLeft),
      this.state.connected ? "1" : "0",
    ].join(",");
    this.recordingRows.push(row);
    this.state.recording.samples++;
    this.state.recording.lastSampleAt = now;

    if (this.state.recording.samples >= MAX_RECORDING_SAMPLES) {
      this.stopRecording("достигнут лимит точек");
      this.log("warn", `Запись остановлена: лимит ${MAX_RECORDING_SAMPLES} точек`);
    }
  }

  async startFan(speed: FanSpeed, seconds: number): Promise<void> {
    this.assertAdaptationResetIdle();
    const elm = this.requireElm();
    if (!this.state.connected) throw new Error("Сначала подключитесь к автомобилю");
    const profile = this.profile;
    if (!profile) throw new Error("Профиль не выбран");

    const duration = clamp(Math.round(seconds), 5, 120);

    if (this.state.fan.speed) await this.stopFan("перезапуск");
    if (this.state.fan.speed) {
      throw new Error("Предыдущий тест не остановлен. Повторите СТОП и проверьте вентилятор вручную.");
    }

    const baseAction = speed === 1 ? profile.fan.low : profile.fan.high;
    if (baseAction.type === "none") {
      throw new Error(
        baseAction.reason ??
          "Для выбранного профиля тест вентилятора не поддерживается: доступна только диагностика OBD",
      );
    }
    const action = this.withOverride(baseAction, speed);
    const onCommand = this.onCommand(action);

    const stopGeneration = this.fanStopGeneration;
    const checkStopped = () => {
      if (this.fanStopGeneration !== stopGeneration) {
        throw new Error("Запуск вентилятора отменён командой СТОП");
      }
    };

    this.suspendPolling = true;
    let result: ElmResult;
    try {
      if (!(await this.ensureSession(elm))) {
        throw new Error(
          "ЭБУ не отвечает: не удалось восстановить диагностическую сессию. Проверьте зажигание и K-line.",
        );
      }
      const rpmNow = await this.readPidNow(elm, "0C");
      checkStopped();
      if (rpmNow !== undefined) this.state.live.rpm = round(rpmNow, 2);
      const rpm = rpmNow ?? this.state.live.rpm;
      if (rpm !== undefined && rpm > 300) {
        throw new Error(
          "Двигатель работает. Тест вентилятора проводится только при включённом зажигании и заглушённом двигателе.",
        );
      }
      if (rpm === undefined) {
        this.log(
          "warn",
          "Обороты двигателя не прочитаны — запуск возможен только после вашего визуального подтверждения, что двигатель заглушён",
        );
      }

      const voltageNow = await this.readAdapterVoltageNow(elm);
      checkStopped();
      if (voltageNow !== null) this.state.live.voltage = round(voltageNow, 2);
      const voltage = voltageNow ?? this.state.live.voltage ?? this.state.adapter?.voltage ?? null;
      if (voltage !== null && voltage < 11) {
        throw new Error(
          `Напряжение ${voltage.toFixed(1)} В. Включите зажигание и зарядите АКБ — иначе тест небезопасен.`,
        );
      }
      if (voltage === null) {
        this.log(
          "warn",
          "Напряжение АКБ не прочитано — запуск возможен только после вашей проверки состояния аккумулятора",
        );
      }

      this.log("warn", `Запуск вентилятора, скорость ${speed}: ${onCommand}`);
      checkStopped();
      result = await elm.command(onCommand, { timeoutMs: 6000 });
    } finally {
      this.suspendPolling = false;
    }

    const { rejection, positiveService, confirmed } = fanResponse(result, onCommand, action);
    if (rejection !== undefined) {
      throw new Error(
        `ЭБУ отклонил команду (${onCommand}): ${nrcText(rejection)}. Проверьте ID в параметрах теста или профиль ЭБУ.`,
      );
    }
    if (!result.ok) {
      throw new Error(
        `Нет подтверждения от ЭБУ (${onCommand}): ${result.error ?? "нет ответа"}`,
      );
    }

    if (positiveService !== null && !confirmed) {
      throw new Error(
        `ЭБУ не подтвердил включение вентилятора (${onCommand}): нет положительного ответа ${hexByte(positiveService)}`,
      );
    }

    this.activeFanAction = action;
    this.activeFanSpeed = speed;
    this.fanRefreshFails = 0;
    this.lastSecondsLeft = duration;
    this.state.fan = {
      speed,
      until: Date.now() + duration * 1000,
      total: duration,
      secondsLeft: duration,
      command: onCommand,
      error: null,
    };
    this.emitState();
    this.log("ok", `Вентилятор включён: скорость ${speed}, автостоп через ${duration} с`);

    const configuredRefreshMs = "refreshMs" in action ? action.refreshMs : undefined;
    const refreshMs =
      configuredRefreshMs && configuredRefreshMs > 0
        ? clamp(Math.round(configuredRefreshMs), 1000, 30000)
        : 0;
    if (refreshMs > 0) {
      this.fanRefreshTimer = setInterval(() => {
        void this.refreshFan();
      }, refreshMs);
    }

    this.fanTimeout = setTimeout(() => {
      void this.stopFan("таймер");
    }, duration * 1000);

    this.fanTicker = setInterval(() => this.fanTick(), 250);
  }

  private withOverride(action: FanAction, speed: FanSpeed): FanAction {
    const override = speed === 1 ? this.fanIds.low : this.fanIds.high;
    if (!override) return action;
    if (action.type === "kwp-output" || action.type === "uds-routine") {
      return { ...action, id: override };
    }
    return action;
  }

  private onCommand(action: FanAction): string {
    switch (action.type) {
      case "kwp-output": {
        const cycles = clamp(Math.round(action.cycles), 1, 10);
        return `30 ${normalizeHex(action.id)} 00 ${hexByte(cycles)}`;
      }
      case "uds-routine":
        return `31 01 ${spacedHex(action.id)}`;
      case "raw":
        return action.on;
      case "none":
        throw new Error(action.reason ?? "Тест вентилятора не поддерживается этим профилем");
    }
  }

  private offCommand(action: FanAction): string | null {
    switch (action.type) {
      case "kwp-output":
        // Официальной «стоп»-команды у 30 нет; 0 циклов останавливает тест
        // на поддерживающих это ЭБУ, иначе выход отключится сам по таймауту.
        return `30 ${normalizeHex(action.id)} 00 00`;
      case "uds-routine":
        return `31 02 ${spacedHex(action.id)}`;
      case "raw":
        return action.off ?? null;
      case "none":
        return null;
    }
  }

  private async refreshFan(): Promise<void> {
    const action = this.activeFanAction;
    const elm = this.elm;
    if (!action || !elm?.isOpen || !this.state.fan.speed) return;
    const command = this.onCommand(action);
    try {
      const result = await elm.command(command, { timeoutMs: 3500, quiet: true });
      const { rejection, confirmed } = fanResponse(result, command, action);
      if (!result.ok || rejection !== undefined || !confirmed) {
        this.fanRefreshFails++;
        this.log("warn", `Повтор команды вентилятора не принят (${this.fanRefreshFails}/3)`);
        if (this.fanRefreshFails >= 3) {
          await this.stopFan("ЭБУ перестал подтверждать команду");
        }
      } else {
        this.fanRefreshFails = 0;
      }
    } catch (error) {
      this.fanRefreshFails++;
      this.log(
        "warn",
        `Ошибка повтора команды вентилятора: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (this.fanRefreshFails >= 3) await this.stopFan("потеря связи");
    }
  }

  private fanTick(): void {
    if (!this.state.fan.until) return;
    const left = Math.max(0, Math.ceil((this.state.fan.until - Date.now()) / 1000));
    if (left !== this.lastSecondsLeft) {
      this.lastSecondsLeft = left;
      this.state.fan.secondsLeft = left;
      this.emitState();
    }

    if (left <= 0) {
      void this.stopFan("таймер");
      return;
    }

    const rpm = this.state.live.rpm;
    if (rpm !== undefined && rpm > 500) {
      void this.stopFan("двигатель запущен");
      return;
    }
    const coolant = this.state.live.coolant;
    if (coolant !== undefined && coolant > 105) {
      void this.stopFan("перегрев");
      return;
    }
    const voltage = this.state.live.voltage;
    if (voltage !== undefined && voltage < 10.5) {
      void this.stopFan("низкое напряжение");
    }
  }

  async stopFan(reason = "вручную"): Promise<void> {
    if (this.stoppingFanPromise) return this.stoppingFanPromise;
    const task = this.stopFanInternal(reason);
    this.stoppingFanPromise = task;
    try {
      await task;
    } finally {
      if (this.stoppingFanPromise === task) this.stoppingFanPromise = null;
    }
  }

  private async stopFanInternal(reason: string): Promise<void> {
    this.fanStopGeneration++;
    const speed = this.state.fan.speed;
    const action = this.activeFanAction;
    const command = this.state.fan.command;
    this.clearFanTimers();

    if (!speed) {
      this.activeFanAction = null;
      this.activeFanSpeed = null;
      return;
    }

    let stopError: string | null = null;
    if (action && this.elm?.isOpen) {
      const off = this.offCommand(action);
      if (!off) {
        stopError = "в профиле не задана команда остановки";
      } else {
        try {
          const result = await this.elm.command(off, { timeoutMs: 3000 });
          const { rejection, positiveService, confirmed } = fanResponse(result, off, action);
          if (!result.ok) {
            stopError = `команда остановки «${off}»: ${result.error ?? "нет ответа"}`;
          } else if (rejection !== undefined) {
            stopError = `ЭБУ отклонил остановку: ${nrcText(rejection)}`;
          } else if (positiveService !== null && !confirmed) {
            stopError = `ЭБУ не подтвердил остановку ответом ${hexByte(positiveService)}`;
          }
        } catch (error) {
          stopError = `команда остановки не отправлена: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
    } else if (action) {
      stopError = "нет связи с адаптером";
    }

    if (stopError) {
      this.state.fan = {
        speed,
        until: null,
        total: 0,
        secondsLeft: 0,
        command,
        error: stopError,
      };
      this.emitState();
      this.log(
        "error",
        `Остановка вентилятора не подтверждена (${stopError}). Проверьте вентилятор вручную и повторите СТОП.`,
      );
      return;
    }

    this.activeFanAction = null;
    this.activeFanSpeed = null;
    this.state.fan = {
      speed: 0,
      until: null,
      total: 0,
      secondsLeft: 0,
      command: null,
      error: null,
    };
    this.emitState();
    this.log("info", `Тест вентилятора остановлен: ${reason}`);
  }

  private clearFanTimers(): void {
    if (this.fanRefreshTimer) clearInterval(this.fanRefreshTimer);
    if (this.fanTimeout) clearTimeout(this.fanTimeout);
    if (this.fanTicker) clearInterval(this.fanTicker);
    this.fanRefreshTimer = null;
    this.fanTimeout = null;
    this.fanTicker = null;
  }

  private startPolling(): void {
    this.stopPolling();

    const tick = async (): Promise<void> => {
      if (!this.elm?.isOpen || !this.state.connected) return;
      if (this.pollInFlight || this.suspendPolling || this.state.scanning) {
        this.pollTimer = setTimeout(() => void tick(), 250);
        return;
      }

      this.pollInFlight = true;
      try {
        for (const definition of PID_DEFINITIONS) {
          if (!this.elm?.isOpen || this.suspendPolling || !this.state.connected) break;
          if (!this.isPidSupported(definition.pid)) continue;
          const result = await this.elm.command(`01 ${definition.pid}`, {
            timeoutMs: 2600,
            quiet: true,
          });
          if (!result.ok) continue;
          const bytes = payloadBytes(result);
          const index = findResponse(bytes, 0x41, parseInt(definition.pid, 16));
          if (index < 0) continue;
          const value = definition.decode(bytes.slice(index + 2));
          if (value !== undefined && Number.isFinite(value)) {
            this.state.live[definition.key] = round(value, 2);
          }
        }
        this.captureRecordingSample();
        this.emitState();
      } catch (error) {
        this.log(
          "warn",
          `Опрос параметров: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        this.pollInFlight = false;
      }

      if (this.state.connected) {
        this.pollTimer = setTimeout(() => void tick(), 350);
      }
    };

    this.pollTimer = setTimeout(() => void tick(), 50);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private currentProtocol(): string {
    return this.state.adapter?.protocolCode ?? this.profile?.protocol ?? "";
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    const profile = this.profile;
    if (!profile?.testerPresent || !isKlineProtocol(this.currentProtocol())) return;

    this.keepaliveFails = 0;
    this.keepaliveTimer = setInterval(() => {
      void this.keepaliveTick();
    }, KLINE_KEEPALIVE_MS);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
    this.keepaliveFails = 0;
  }

  private async keepaliveTick(): Promise<void> {
    const elm = this.elm;
    const profile = this.profile;
    const testerPresent = profile?.testerPresent;
    if (
      !this.state.connected ||
      !elm?.isOpen ||
      !testerPresent ||
      this.keepaliveInFlight ||
      this.suspendPolling ||
      this.state.scanning
    ) {
      return;
    }

    const protocol = this.currentProtocol();
    this.keepaliveInFlight = true;
    try {
      const result = await elm.command(testerPresent, {
        timeoutMs: probeTimeoutMs(protocol),
        quiet: true,
      });
      if (result.ok && !isNegativeResponse(result)) {
        this.keepaliveFails = 0;
        return;
      }
      this.keepaliveFails++;
    } catch {
      this.keepaliveFails++;
    } finally {
      this.keepaliveInFlight = false;
    }

    if (this.keepaliveFails >= 2) {
      const recovered = await this.recoverSession();
      this.keepaliveFails = 0;
      if (!recovered && !this.sessionRecoverWarned) {
        this.sessionRecoverWarned = true;
        this.log(
          "warn",
          "Сессия ЭБУ потеряна и пока не восстановлена — фоновое восстановление продолжается.",
        );
      }
    }
  }

  /**
   * Sirius 32 и некоторые другие K-line ЭБУ сбрасывают диагностическую
   * сессию примерно через 5 секунд. TesterPresent поддерживает её, а при
   * потере ответа нужна повторная 5-baud инициализация K-line.
   */
  private async ensureSession(elm: Elm327Client): Promise<boolean> {
    const profile = this.profile;
    if (!profile || !isKlineProtocol(this.currentProtocol())) return true;
    const testerPresent = profile.testerPresent;
    if (!testerPresent) return true;

    // Если переинициализация K-line уже идёт, не вклиниваем между ATPC/ATSP свой TesterPresent.
    if (this.sessionRecoveryPromise) return this.sessionRecoveryPromise;

    const protocol = this.currentProtocol();
    try {
      const result = await elm.command(testerPresent, {
        timeoutMs: probeTimeoutMs(protocol),
        quiet: true,
      });
      if (result.ok && !isNegativeResponse(result)) {
        this.keepaliveFails = 0;
        return true;
      }
    } catch {
      // Сессия потеряна — ниже переинициализируем K-line.
    }

    return this.recoverSession();
  }

  private recoverSession(): Promise<boolean> {
    if (this.sessionRecoveryPromise) return this.sessionRecoveryPromise;
    const task = this.recoverSessionInternal();
    this.sessionRecoveryPromise = task;
    void task
      .finally(() => {
        if (this.sessionRecoveryPromise === task) this.sessionRecoveryPromise = null;
      })
      .catch(() => undefined);
    return task;
  }

  private async recoverSessionInternal(): Promise<boolean> {
    const elm = this.elm;
    const profile = this.profile;
    if (!elm?.isOpen || !profile) return false;
    const protocol = this.currentProtocol();
    if (!isKlineProtocol(protocol)) return true;

    this.keepaliveFails = 0;
    try {
      await elm.command("ATPC", { timeoutMs: 3000, quiet: true });
      const selected = await elm.command(`ATSP${protocol}`, {
        timeoutMs: 2000,
        quiet: true,
      });
      if (!selected.ok) return false;
      await configureProtocolForProfile(elm, profile, protocol);

      let sessionAccepted = (profile.session ?? []).length === 0;
      for (const sessionCommand of profile.session ?? []) {
        const result = await elm.command(sessionCommand, {
          timeoutMs: probeTimeoutMs(protocol),
          quiet: true,
        });
        if (result.ok && !isNegativeResponse(result)) sessionAccepted = true;
      }
      if (!sessionAccepted) return false;
      this.sessionRecoverWarned = false;
      this.log("info", "Сессия ЭБУ восстановлена после паузы");
      return true;
    } catch {
      return false;
    }
  }

  private assertAdaptationResetIdle(): void {
    if (this.adaptationResetPromise || this.state.adaptationReset.inProgress) {
      throw new Error("Идёт сброс адаптаций — дождитесь завершения");
    }
  }

  /**
   * Сброс обученных адаптаций ЭБУ строго по командам из профиля.
   * Требует confirm === true, заглушённого двигателя и подтверждающего ответа ЭБУ.
   */
  async resetAdaptations(options?: {
    confirm?: boolean;
  }): Promise<AdaptationResetState> {
    if (options?.confirm !== true) {
      throw new Error("Сброс адаптаций требует явного подтверждения пользователя");
    }
    const elm = this.requireElm();
    if (!this.state.connected || this.state.connecting) {
      throw new Error("Сначала подключитесь к автомобилю");
    }
    if (this.adaptationResetPromise || this.state.adaptationReset.inProgress) {
      throw new Error("Сброс адаптаций уже выполняется");
    }
    if (this.state.scanning) {
      throw new Error("Дождитесь завершения поиска ЭБУ");
    }
    if (this.state.fan.speed || this.activeFanAction || this.stoppingFanPromise) {
      throw new Error("Перед сбросом адаптаций остановите тест вентилятора");
    }

    const profile = this.profile;
    if (!profile) throw new Error("Профиль не выбран");
    const config = profile.adaptationReset;
    const commands = (config?.commands ?? []).map((item) => item.trim()).filter(Boolean);
    if (!config || !commands.length) {
      throw new Error(`Для профиля «${profile.name}» команда сброса адаптаций не настроена`);
    }
    for (const command of commands) {
      const hex = normalizeHex(command);
      if (hex.length < 2 || hex.length % 2 !== 0 || hex.length > 60) {
        throw new Error(`Некорректная команда сброса адаптаций в профиле: «${command}»`);
      }
    }

    const task = this.resetAdaptationsInternal(elm, profile, config, commands);
    this.adaptationResetPromise = task;
    try {
      return await task;
    } finally {
      if (this.adaptationResetPromise === task) this.adaptationResetPromise = null;
    }
  }

  private async resetAdaptationsInternal(
    elm: Elm327Client,
    profile: EcuProfile,
    config: AdaptationResetConfig,
    commands: string[],
  ): Promise<AdaptationResetState> {
    this.state.adaptationReset = {
      inProgress: true,
      lastAt: this.state.adaptationReset.lastAt,
      lastOk: null,
      lastMessage: null,
    };
    this.emitState();

    this.suspendPolling = true;
    try {
      const rpmNow = this.isPidSupported("0C")
        ? await this.readPidNow(elm, "0C")
        : undefined;
      if (rpmNow !== undefined) this.state.live.rpm = round(rpmNow, 2);
      const rpm = rpmNow ?? this.state.live.rpm;
      if (rpm !== undefined && rpm > 300) {
        throw new Error(
          `Двигатель работает (${Math.round(rpm)} об/мин). Сброс адаптаций выполняется только при включённом зажигании и заглушённом двигателе.`,
        );
      }
      if (rpm === undefined) {
        this.log(
          "warn",
          "Обороты двигателя ЭБУ не сообщает — сброс адаптаций выполняется на основании вашего подтверждения, что двигатель заглушён",
        );
      }

      if (!(await this.ensureSession(elm))) {
        throw new Error(
          "ЭБУ не отвечает: не удалось восстановить диагностическую сессию перед сбросом адаптаций",
        );
      }

      const delayMs = clamp(Math.round(config.delayMs ?? 600), 0, 5000);
      const replies: string[] = [];
      for (let i = 0; i < commands.length; i++) {
        const command = commands[i]!;
        const clean = normalizeHex(command).toUpperCase();
        const service = parseInt(clean.slice(0, 2), 16);
        const expectedService = (service + 0x40) & 0xff;

        this.log("warn", `Сброс адаптаций (${i + 1}/${commands.length}): ${command}`);
        const result = await elm.command(command, { timeoutMs: 8000 });
        const bytes = serviceResponseBytes(result, service);

        if (bytes[0] === 0x7f && bytes[1] === service) {
          throw new Error(
            `ЭБУ отклонил команду «${command}»: ${nrcText(bytes[2])}. Адаптации не подтверждены как сброшенные.`,
          );
        }
        if (!result.ok) {
          throw new Error(
            `Нет подтверждения от ЭБУ на «${command}»: ${result.error ?? "нет ответа"}. Проверьте связь — сброс не считается выполненным.`,
          );
        }
        if (isNegativeResponse(result) || bytes[0] !== expectedService) {
          throw new Error(
            `Неожиданный ответ ЭБУ на «${command}»: ${result.hex || result.raw || "пусто"} (ожидался ${hexByte(expectedService)}). Сброс не подтверждён.`,
          );
        }

        const replyHex = spacedHex(result.hex).toUpperCase();
        replies.push(replyHex);
        this.log("ok", `ЭБУ подтвердил «${command}»: ${replyHex}`);
        if (i < commands.length - 1 && delayMs > 0) await sleep(delayMs);
      }

      // ЭБУ мог перезапустить диагностическую сессию после записи адаптаций.
      if (!(await this.ensureSession(elm))) {
        this.log("warn", "После сброса адаптаций сессия не ответила сразу — проверьте связь кнопкой «Обновить».");
      }

      const message = `Адаптации ЭБУ сброшены (${commands.join(", ")} → ${replies.join(", ")})`;
      this.state.adaptationReset = {
        inProgress: false,
        lastAt: Date.now(),
        lastOk: true,
        lastMessage: message,
      };
      this.log("ok", message);
      this.log(
        "warn",
        "Далее нужна переадаптация: допускается неровный холостой ход до обучения ЭБУ (прогрев двигателя и спокойная поездка).",
      );
      return { ...this.state.adaptationReset };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state.adaptationReset = {
        inProgress: false,
        lastAt: Date.now(),
        lastOk: false,
        lastMessage: message,
      };
      this.log("error", `Сброс адаптаций не выполнен: ${message}`);
      // Если команда сброса сбросила сессию K-line, возвращаем связь для дальнейшей диагностики.
      await this.ensureSession(elm).catch(() => false);
      throw error;
    } finally {
      this.suspendPolling = false;
      this.emitState();
    }
  }

  async raw(command: string): Promise<ElmResult> {
    this.assertAdaptationResetIdle();
    const elm = this.requireElm();
    const clean = command.trim();
    if (!clean) throw new Error("Пустая команда");
    if (clean.length > 200) throw new Error("Команда слишком длинная");
    if (/[\r\n]/.test(clean)) throw new Error("Команда должна быть одной строкой");
    if (/[^\x20-\x7E]/.test(clean)) throw new Error("Команда содержит недопустимые символы");
    return elm.command(clean, { timeoutMs: 8000 });
  }

  async scanAddresses(): Promise<{ address: string; name: string; answered: boolean }[]> {
    this.assertAdaptationResetIdle();
    const elm = this.requireElm();
    const profile = this.profile;
    if (!profile) throw new Error("Профиль не выбран");
    const header = normalizeHex(profile.header ?? "");
    if (header.length < 6) {
      throw new Error("Поиск ЭБУ доступен только для K-line профилей");
    }

    const source = header.slice(4, 6);
    const protocol = profile.protocol;
    const probes = profileProbeCandidates(profile, protocol);
    const timeoutMs = probeTimeoutMs(protocol);
    const candidates = [
      { address: "10", name: "Injection (0x10)" },
      { address: "7A", name: "Injection Sirius (0x7A)" },
      { address: "26", name: "BMT / кузов (0x26)" },
      { address: "01", name: "ABS (0x01)" },
      { address: "2C", name: "Airbag (0x2C)" },
      { address: "14", name: "Airbag / кузов (0x14)" },
      { address: "28", name: "Кузов (0x28)" },
    ];

    this.state.scanning = true;
    this.emitState();
    const found: { address: string; name: string; answered: boolean }[] = [];
    try {
      for (const candidate of candidates) {
        const candidateHeader = `81${candidate.address}${source}`;
        try {
          // Смена адреса на K-line требует повторной 5-baud инициализации.
          await elm.command("ATPC", { timeoutMs: 3000, quiet: true });
          await elm.command(`ATSP${protocol}`, { timeoutMs: 2000, quiet: true });
          await configureProtocolForProfile(
            elm,
            { ...profile, header: candidateHeader },
            protocol,
          );

          let answered = false;
          for (const probe of probes) {
            const result = await elm.command(probe, { timeoutMs, quiet: true });
            if (result.ok && !isNegativeResponse(result)) {
              answered = true;
              break;
            }
          }
          found.push({ ...candidate, answered });
          this.log(
            answered ? "ok" : "info",
            `Адрес ${candidate.address} (${candidate.name}): ${answered ? "отвечает" : "нет ответа"}`,
          );
        } catch (error) {
          found.push({ ...candidate, answered: false });
          this.log(
            "info",
            `Адрес ${candidate.address} (${candidate.name}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      // Возвращаем адаптер к профилю, с которого начали поиск.
      try {
        await elm.command("ATPC", { timeoutMs: 3000, quiet: true });
        await elm.command(`ATSP${protocol}`, { timeoutMs: 2000, quiet: true });
        await configureProtocolForProfile(elm, profile, protocol);
        // Поиск адресов сбрасывает сессию — возвращаем её для дальнейших команд.
        for (const sessionCommand of profile.session ?? []) {
          await elm.command(sessionCommand, {
            timeoutMs: probeTimeoutMs(protocol),
            quiet: true,
          });
        }
      } catch {
        // Если адаптер не отвечает, состояние подключения уже будет проверено при следующем запросе.
      }
      await elm.command(`ATSH ${spacedHex(header)}`, { timeoutMs: 2000 }).catch(() => undefined);
      this.state.scanning = false;
      this.emitState();
    }

    return found;
  }

  async refreshIdentity(): Promise<void> {
    this.assertAdaptationResetIdle();
    const elm = this.requireElm();
    const vin = await this.readVin(elm);
    if (vin) {
      this.state.vin = vin;
      this.emitState();
    }
    await this.readDtcs();
  }
}

function negativeResponseCode(result: ElmResult, service: string): number | undefined {
  const requestService = parseInt(service, 16);
  const bytes = serviceResponseBytes(result, requestService);
  if (bytes[0] === 0x7f && bytes[1] === requestService) return bytes[2];
  return undefined;
}

/** Байты ответа начиная с SID, с учётом возможных KWP/CAN заголовков в строке. */
function serviceResponseBytes(result: ElmResult, requestService: number): number[] {
  const bytes = payloadBytes(result);
  if (!bytes.length) return bytes;
  const positive = (requestService + 0x40) & 0xff;
  const isServiceByte = (value: number | undefined) => value === 0x7f || value === positive;
  if (bytes[0] === 0x80 && isServiceByte(bytes[4])) return bytes.slice(4);
  if (bytes[0]! >= 0x81 && bytes[0]! <= 0xbf && isServiceByte(bytes[3])) return bytes.slice(3);
  if (bytes[0]! >= 0x01 && bytes[0]! <= 0x07 && isServiceByte(bytes[1])) return bytes.slice(1);
  return bytes;
}

function findResponse(bytes: number[], service: number, pid: number): number {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === service && bytes[i + 1] === pid) return i;
  }
  return -1;
}

function fanResponse(result: ElmResult, command: string, action: FanAction) {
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

function nrcText(code: number | undefined): string {
  if (code === undefined) return "неизвестная ошибка";
  const text = NRC[code];
  return text ? `${text} (0x${hexByte(code)})` : `код 0x${hexByte(code)}`;
}
