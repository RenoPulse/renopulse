import {
  isNegativeResponse,
  payloadBytes,
  spacedHex,
  type Elm327Client,
  type ElmResult,
} from "../obd/elm327";
import type {
  IacActionResult,
  IacAnalysisResult,
  IacConfig,
  IacOperationKind,
  IacSample,
} from "../types";
import { bytesToHex, clamp, hexByte, normalizeHex, round, sleep } from "../util";
import { analyzeIacSamples, classifyIacIdleSample } from "./iac-metrics";
import { VehicleFan } from "./session-fan";
import { findResponse, nrcText, serviceResponseBytes } from "./session-helpers";

interface IacRunControl {
  readonly cancelRequested: boolean;
  throwIfCancelled(): void;
  progress(value: number, phase: string, message?: string): void;
  pause(ms: number): Promise<void>;
}

interface IacRunOutcome {
  message: string;
  details?: string[];
}

interface IacSafetySnapshot {
  rpm?: number;
  speed?: number;
  throttleReleased?: boolean;
  correctionRpm?: number;
}

const ANALYSIS_MAX_SAMPLES = 12_000;
const OUTPUT_STATUS_TEXT: Record<number, string> = {
  1: "выполняется",
  2: "завершён",
  17: "остановлен вручную",
};

function positiveService(result: ElmResult, service: number): number[] {
  const bytes = serviceResponseBytes(result, service);
  if (bytes[0] === 0x7f && bytes[1] === service) {
    throw new Error(`ЭБУ отклонил команду: ${nrcText(bytes[2])}`);
  }
  if (!result.ok) throw new Error(result.error ?? "нет ответа от ЭБУ");
  const expected = (service + 0x40) & 0xff;
  if (bytes[0] !== expected) {
    throw new Error(
      `Неожиданный ответ ЭБУ: ${spacedHex(result.hex).toUpperCase() || result.raw || "пусто"} (ожидался ${hexByte(expected)})`,
    );
  }
  return bytes;
}

function bit(data: number[], firstByte: number, bitOffset: number): boolean | undefined {
  // DDT FirstByte считается от SID и 1-based: byte 3 = первый байт после 61 xx.
  // В Sirius/EMS3132 Requests Endian="Big": BitOffset однобитового параметра
  // отсчитывается от старшего бита байта, то есть offset 0 = маска 0x80.
  const index = firstByte - 3;
  const value = data[index];
  if (value === undefined || bitOffset < 0 || bitOffset > 7) return undefined;
  return ((value >> (7 - bitOffset)) & 1) !== 0;
}

function u16(data: number[], index: number): number | undefined {
  const high = data[index];
  const low = data[index + 1];
  if (high === undefined || low === undefined) return undefined;
  return high * 256 + low;
}

function s8(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  return value >= 0x80 ? value - 0x100 : value;
}

function mean(values: number[]): number | undefined {
  const valid = values.filter((value) => Number.isFinite(value));
  if (!valid.length) return undefined;
  return valid.reduce((sum, value) => sum + value, 0) / valid.length;
}

export class VehicleIac extends VehicleFan {
  protected iacSamples: IacSample[] = [];
  private iacNativePollCounter = 0;

  iacSamplesJson(): { total: number; samples: IacSample[] } {
    return { total: this.iacSamples.length, samples: [...this.iacSamples] };
  }

  iacCsv(): string {
    if (!this.iacSamples.length) return "";
    const header = [
      "timestamp_iso",
      "timestamp_ms",
      "source",
      "rpm",
      "target_rpm",
      "delta_rpm",
      "iac_duty_percent",
      "iac_adaptation_percent",
      "iac_integral_raw",
      "iac_open_steps",
      "iac_close_steps",
      "idle_active",
      "throttle_released",
      "accelerated_idle",
      "aftersales_correction_rpm",
      "injection_ms",
      "enrichment_raw",
      "richness_offset_raw",
      "richness_gain_raw",
      "throttle_potentiometer_deg",
      "closed_throttle_learn_deg",
      "fuel_consumption_lph",
      "ignition_advance_deg",
      "canister_purge_percent",
      "o2_upstream_mv",
      "o2_downstream_mv",
      "knock_noise_raw",
      "knock_correction_max_deg",
      "after_ignition",
      "power_steering_active",
      "ac_request",
      "richness_loop_active",
      "torque_nm",
      "park_neutral",
      "double_richness_loop_active",
      "coolant_c",
      "voltage_v",
      "throttle",
      "speed_kmh",
      "map",
    ].join(",");
    const rows = this.iacSamples.map((sample) =>
      [
        new Date(sample.time).toISOString(),
        sample.time,
        sample.source,
        sample.rpm ?? "",
        sample.targetRpm ?? "",
        sample.deltaRpm ?? "",
        sample.duty ?? "",
        sample.adaptation ?? "",
        sample.integral ?? "",
        sample.openSteps ?? "",
        sample.closeSteps ?? "",
        sample.idleActive === undefined ? "" : sample.idleActive ? 1 : 0,
        sample.throttleReleased === undefined ? "" : sample.throttleReleased ? 1 : 0,
        sample.acceleratedIdle === undefined ? "" : sample.acceleratedIdle ? 1 : 0,
        sample.aftersalesCorrectionRpm ?? "",
        sample.injectionMs ?? "",
        sample.enrichmentRaw ?? "",
        sample.richnessOffsetRaw ?? "",
        sample.richnessGainRaw ?? "",
        sample.throttlePotentiometerDeg ?? "",
        sample.closedThrottleLearnDeg ?? "",
        sample.fuelConsumptionLph ?? "",
        sample.ignitionAdvance ?? "",
        sample.canisterPurgeDuty ?? "",
        sample.o2UpstreamMv ?? "",
        sample.o2DownstreamMv ?? "",
        sample.knockNoiseRaw ?? "",
        sample.knockCorrectionMax ?? "",
        sample.afterIgnition === undefined ? "" : sample.afterIgnition ? 1 : 0,
        sample.powerSteeringActive === undefined ? "" : sample.powerSteeringActive ? 1 : 0,
        sample.acRequest === undefined ? "" : sample.acRequest ? 1 : 0,
        sample.richnessLoopActive === undefined ? "" : sample.richnessLoopActive ? 1 : 0,
        sample.torqueNm ?? "",
        sample.parkNeutral === undefined ? "" : sample.parkNeutral ? 1 : 0,
        sample.doubleRichnessLoopActive === undefined ? "" : sample.doubleRichnessLoopActive ? 1 : 0,
        sample.coolant ?? "",
        sample.voltage ?? "",
        sample.throttle ?? "",
        sample.speed ?? "",
        sample.map ?? "",
      ].join(","),
    );
    return `${header}\r\n${rows.join("\r\n")}\r\n`;
  }

  startIacAnalysis(options: { seconds?: number } = {}): void {
    this.assertIacOperationAllowed();
    const seconds = clamp(Math.round(options.seconds ?? 30), 10, 120);
    this.launchIacOperation("analysis", null, async (control) => {
      const result = await this.runIacAnalysis(seconds, control);
      return { message: result.valid ? "Пассивный анализ РХХ завершён" : "Анализ остановлен: недостаточно валидных данных" };
    });
  }

  startIacOutputTest(options: { cycles?: number; confirm?: boolean }): void {
    if (options.confirm !== true) throw new Error("Тест РХХ требует явного подтверждения пользователя");
    const config = this.requireIacConfig();
    const outputId = normalizeHex(config.outputId ?? "");
    if (!outputId) throw new Error("В профиле не задан ID Output Control для РХХ");
    this.assertIacOperationAllowed();
    const cycles = clamp(Math.round(options.cycles ?? config.outputCycles ?? 6), 1, 10);
    this.launchIacOperation("output-test", `30 ${outputId} 00 ${hexByte(cycles)}`, async (control) =>
      this.runIacOutputTest(outputId, cycles, control),
    );
  }

  startIacRemovalPrep(options: { confirm?: boolean }): void {
    if (options.confirm !== true) throw new Error("Подготовка РХХ к снятию требует явного подтверждения пользователя");
    const config = this.requireIacConfig();
    const outputId = normalizeHex(config.outputId ?? "");
    if (!outputId) throw new Error("В профиле не задан ID Output Control для РХХ");
    this.assertIacOperationAllowed();
    const cycles = 2;
    this.launchIacOperation("removal-prep", `30 ${outputId} 00 ${hexByte(cycles)}`, async (control) => {
      const outcome = await this.runIacOutputTest(outputId, cycles, control);
      return {
        message: "Подготовка к снятию завершена: клапан проверен коротким actuator test и остановлен. Конечное положение штока заводским протоколом не задаётся.",
        details: [
          ...(outcome.details ?? []),
          "Дальше выключите зажигание и подождите около 10 секунд, затем отсоедините разъём РХХ.",
          "Открутите крепёж или снимите фиксатор и извлекайте клапан целиком за корпус, слегка покачивая его.",
          "Не тяните и не вдавливайте шток рукой: внутри шагового мотора есть винтовая механика, которую легко повредить или рассинхронизировать.",
          "Если клапан прикипел от нагара, увлажните посадочное место очистителем карбюратора и аккуратно проворачивайте корпус; не используйте шток как ручку.",
          "После чистки или замены установите клапан с исправным уплотнением, подключите разъём и выполните сброс обучения 11 80 с последующим переобучением на прогретом двигателе.",
        ],
      };
    });
  }

  startIacInstallPrep(options: { confirm?: boolean }): void {
    if (options.confirm !== true) throw new Error("Возврат штока РХХ требует явного подтверждения пользователя");
    const config = this.requireIacConfig();
    const outputId = normalizeHex(config.outputId ?? "");
    if (!outputId) throw new Error("В профиле не задан ID Output Control для РХХ");
    this.assertIacOperationAllowed();
    const cycles = 1;
    this.launchIacOperation("install-prep", `30 ${outputId} 00 ${hexByte(cycles)}`, async (control) => {
      const outcome = await this.runIacOutputTest(outputId, cycles, control, { deadlineMs: 15_000 });
      return {
        message: "Возврат штока РХХ выполнен: полный цикл заводского actuator test завершён, клапан остановлен и возвращён под управление ЭБУ.",
        details: [
          ...(outcome.details ?? []),
          "Проверьте положение штока. При необходимости повторите возврат: выполняется ещё один полный цикл actuator test.",
          "Для гарантированного возврата в исходное положение можно выключить зажигание на 10–15 секунд и включить снова — ЭБУ выполнит самопроверку РХХ.",
          "Устанавливайте клапан за корпус с исправным уплотнением; не вдавливайте шток рукой.",
          "После установки выполните сброс обучения РХХ 11 80, запустите двигатель, прогрейте до 80–90 °C и оставьте на холостом ходу 5–10 минут для переобучения.",
        ],
      };
    });
  }

  startIacTargetTest(options: { steps?: number; confirm?: boolean }): void {
    if (options.confirm !== true) throw new Error("Активный тест РХХ требует явного подтверждения пользователя");
    const config = this.requireIacConfig();
    if (!config.idleIncrease || !config.idleDecrease) {
      throw new Error("В профиле не настроены команды коррекции целевого холостого хода");
    }
    this.assertIacOperationAllowed();
    const steps = clamp(Math.round(options.steps ?? 2), 1, 3);
    this.launchIacOperation("target-test", `${config.idleIncrease} ×${steps}`, async (control) =>
      this.runIacTargetTest(config, steps, control),
    );
  }

  startIacTargetStep(options: { direction?: "increase" | "decrease"; confirm?: boolean }): void {
    if (options.confirm !== true) throw new Error("Изменение коррекции холостого хода требует подтверждения пользователя");
    const config = this.requireIacConfig();
    const direction = options.direction === "decrease" ? "decrease" : "increase";
    const command = direction === "increase" ? config.idleIncrease : config.idleDecrease;
    if (!command) throw new Error("В профиле не настроена команда коррекции холостого хода");
    this.assertIacOperationAllowed();
    this.launchIacOperation("target-step", command, async (control) =>
      this.runIacTargetStep(config, direction, control),
    );
  }

  resetIacAdaptation(options: { confirm?: boolean }): void {
    if (options.confirm !== true) throw new Error("Сброс обучения РХХ требует явного подтверждения пользователя");
    const config = this.requireIacConfig();
    const command = config.adaptationResetCommand;
    if (!command) throw new Error("В профиле не задана команда точечного сброса обучения РХХ");
    this.assertIacOperationAllowed();
    this.launchIacOperation("adaptation-reset", command, async (control) =>
      this.runIacAdaptationReset(command, control),
    );
  }

  cancelIacOperation(): void {
    const operation = this.state.iac.operation;
    if (!operation.running) return;
    operation.cancelRequested = true;
    operation.phase = "Отмена";
    operation.message = "Отмена запрошена — жду завершения текущей команды ELM327";
    operation.updatedAt = Date.now();
    this.emitState();
    this.log("warn", `Отмена операции РХХ «${operation.kind}» запрошена`);
  }

  protected assertIacOperationAllowed(): void {
    this.requireElm();
    if (!this.state.connected || this.state.connecting) throw new Error("Сначала подключитесь к автомобилю");
    this.assertAdaptationResetIdle();
    this.assertIacIdle();
    if (this.state.scanning) throw new Error("Дождитесь завершения поиска ЭБУ");
    if (this.state.fan.speed || this.activeFanAction || this.stoppingFanPromise) {
      throw new Error("Сначала остановите тест вентилятора");
    }
  }

  protected requireIacConfig(): IacConfig {
    const config = this.profile?.iac;
    if (!config?.native) {
      throw new Error(`Для профиля «${this.profile?.name ?? "—"}» заводские команды РХХ не настроены`);
    }
    return config;
  }

  private launchIacOperation(
    kind: Exclude<IacOperationKind, "none">,
    command: string | null,
    runner: (control: IacRunControl) => Promise<IacRunOutcome>,
  ): void {
    const startedAt = Date.now();
    this.state.iac.error = null;
    this.state.iac.operation = {
      kind,
      running: true,
      phase: "Подготовка",
      progress: 0,
      message: "Проверка условий и диагностической сессии",
      command,
      startedAt,
      updatedAt: startedAt,
      finishedAt: null,
      cancelRequested: false,
    };
    this.emitState();

    const control = {
      get cancelRequested() {
        return thisState().cancelRequested;
      },
      throwIfCancelled: () => {
        if (thisState().cancelRequested) throw new Error("Операция отменена пользователем");
      },
      progress: (value: number, phase: string, message?: string) => {
        if (!this.state.iac.operation.running) return;
        this.state.iac.operation.progress = clamp(value, 0, 1);
        this.state.iac.operation.phase = phase;
        if (message !== undefined) this.state.iac.operation.message = message;
        this.state.iac.operation.updatedAt = Date.now();
        this.emitState();
      },
      pause: async (ms: number) => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline) {
          control.throwIfCancelled();
          await sleep(Math.min(100, deadline - Date.now()));
        }
      },
    } satisfies IacRunControl;
    const thisState = () => this.state.iac.operation;

    const task = (async (): Promise<void> => {
      let outcome: IacRunOutcome | null = null;
      let error: Error | null = null;
      this.suspendPolling = true;
      try {
        outcome = await runner(control);
      } catch (caught) {
        error = caught instanceof Error ? caught : new Error(String(caught));
      } finally {
        this.suspendPolling = false;
      }

      const finishedAt = Date.now();
      const cancelled = this.state.iac.operation.cancelRequested;
      const ok = !error && !cancelled;
      const message = error?.message ?? outcome?.message ?? "Операция завершена";
      const errorDetails = (error as (Error & { details?: string[] }) | null)?.details;
      const resultDetails = outcome?.details ?? errorDetails ?? [];
      const finalKind = kind;
      if (finalKind !== "analysis") {
        const action: IacActionResult = {
          kind: finalKind,
          startedAt,
          finishedAt,
          ok,
          message,
          details: resultDetails,
        };
        this.state.iac.lastAction = action;
      }
      this.state.iac.operation = {
        ...this.state.iac.operation,
        running: false,
        phase: ok ? "Готово" : cancelled ? "Отменено" : "Ошибка",
        progress: ok ? 1 : this.state.iac.operation.progress,
        message,
        finishedAt,
        updatedAt: finishedAt,
      };
      if (!ok) this.state.iac.error = message;
      this.log(ok ? "ok" : cancelled ? "warn" : "error", `РХХ/${finalKind}: ${message}`);
      for (const detail of resultDetails) this.log("info", `РХХ: ${detail}`);
      this.emitState();
    })();

    this.iacOperationPromise = task;
    void task.finally(() => {
      if (this.iacOperationPromise === task) this.iacOperationPromise = null;
    });
  }

  private async ensureReadyForIac(elm: Elm327Client): Promise<void> {
    if (!(await this.ensureSession(elm))) {
      throw new Error("ЭБУ не отвечает: не удалось восстановить диагностическую сессию K-line");
    }
  }

  private async readNativeData(
    elm: Elm327Client,
    command: string,
    lid: number,
    timeoutMs = 1800,
  ): Promise<number[] | null> {
    const result = await elm.command(command, { timeoutMs, quiet: true });
    if (!result.ok || isNegativeResponse(result)) return null;
    const bytes = payloadBytes(result);
    const index = findResponse(bytes, 0x61, lid);
    if (index < 0) return null;
    return bytes.slice(index + 2);
  }

  /** Точное декодирование Trame 12 / 21 AB Sirius32-EMS3132 из DDT2000. */
  protected async readIacNativeSnapshot(
    elm: Elm327Client,
    timeoutMs = 1800,
  ): Promise<IacSample | null> {
    const data = await this.readNativeData(elm, "21 AB", 0xab, timeoutMs);
    if (!data || data.length < 10) return null;
    const rpm = u16(data, 0);
    const targetRpm = u16(data, 2);
    const integral = data[4];
    const adaptationRaw = s8(data[5]);
    const dutyRaw = data[6];
    const correctionRaw = data[7];
    const sample: IacSample = {
      time: Date.now(),
      source: "native",
      rpm,
      targetRpm,
      deltaRpm: rpm !== undefined && rpm > 250 && targetRpm !== undefined ? rpm - targetRpm : undefined,
      integral,
      adaptation: adaptationRaw === undefined ? undefined : round(adaptationRaw * 0.392, 2),
      duty: dutyRaw === undefined ? undefined : round(dutyRaw * 0.392, 2),
      aftersalesCorrectionRpm: correctionRaw === undefined ? undefined : correctionRaw * 16,
      openSteps: data[8],
      closeSteps: data[9],
    };
    this.applyIacSample(sample);
    if (rpm !== undefined && rpm <= 250) delete this.state.iac.live.deltaRpm;
    this.state.iac.live.nativeSupported = true;
    return sample;
  }

  /** Trame 10 / 21 A9: RPM, напряжение, давление, дроссель и температуры. */
  private async readIacEngineSnapshot(elm: Elm327Client): Promise<Partial<IacSample> | null> {
    const data = await this.readNativeData(elm, "21 A9", 0xa9, 1800);
    if (!data || data.length < 11) return null;
    const throttlePotentiometerDeg = data[4] === undefined ? undefined : round(data[4] * 0.4, 1);
    const closedThrottleLearnDeg = data[10] === undefined ? undefined : round(data[10] * 0.4, 1);
    const throttle =
      throttlePotentiometerDeg === undefined || closedThrottleLearnDeg === undefined
        ? undefined
        : round(clamp(((throttlePotentiometerDeg - closedThrottleLearnDeg) / Math.max(25, 82 - closedThrottleLearnDeg)) * 100, 0, 100), 1);
    return {
      rpm: u16(data, 0),
      voltage: data[2] === undefined ? undefined : round(data[2] * 0.032 + 8, 2),
      // Формула DDT даёт мбар; в state.live.map используется кПа.
      map: data[3] === undefined ? undefined : round((data[3] * 3.7 + 103) / 10, 1),
      throttle,
      throttlePotentiometerDeg,
      coolant: data[5] === undefined ? undefined : round(data[5] * 0.625 - 40, 1),
      o2UpstreamMv: data[7] === undefined ? undefined : round(data[7] * 9.76, 1),
      o2DownstreamMv: data[8] === undefined ? undefined : round(data[8] * 9.76, 1),
      speed: data[9],
      closedThrottleLearnDeg,
      knockNoiseRaw: data[12],
      knockCorrectionMax: data[13] === undefined ? undefined : round(data[13] * 0.375, 2),
    };
  }

  /** Trame 11 / 21 AA: впрыск, коррекция смеси, зажигание и продувка адсорбера. */
  private async readIacFuelSnapshot(elm: Elm327Client): Promise<Partial<IacSample> | null> {
    const data = await this.readNativeData(elm, "21 AA", 0xaa, 1800);
    if (!data || data.length < 10) return null;
    const injectionRaw = u16(data, 5);
    const fuelConsumptionRaw = u16(data, 10);
    return {
      rpm: u16(data, 0),
      enrichmentRaw: data[2],
      richnessOffsetRaw: data[3],
      richnessGainRaw: data[4],
      injectionMs: injectionRaw === undefined ? undefined : round(injectionRaw * 0.004, 2),
      ignitionAdvance: data[7] === undefined ? undefined : round(data[7] * 0.375 - 23.625, 2),
      canisterPurgeDuty: data[9],
      fuelConsumptionLph: fuelConsumptionRaw === undefined ? undefined : round(fuelConsumptionRaw / 100, 2),
    };
  }

  /** Trame 03 / 21 A2: состояние регулятора и педали. */
  private async readIacFlags(elm: Elm327Client): Promise<Partial<IacSample> | null> {
    const data = await this.readNativeData(elm, "21 A2", 0xa2, 1600);
    if (!data || data.length < 3) return null;
    return {
      afterIgnition: bit(data, 3, 0),
      powerSteeringActive: bit(data, 3, 4),
      throttleReleased: bit(data, 3, 2),
      acRequest: bit(data, 4, 0),
      acceleratedIdle: bit(data, 4, 2),
      parkNeutral: bit(data, 4, 4),
      richnessLoopActive: bit(data, 5, 0),
      idleActive: bit(data, 5, 1),
      doubleRichnessLoopActive: bit(data, 5, 2),
      torqueNm: data[17] === undefined ? undefined : round(data[17] * 2 - 100, 1),
    };
  }

  /** Trame 02 / 21 A1: электрические неисправности выхода регулятора холостого хода. */
  private async readIacOutputFaults(elm: Elm327Client): Promise<boolean> {
    const data = await this.readNativeData(elm, "21 A1", 0xa1, 1800);
    if (!data || data.length < 20) return false;
    const circuit = this.state.iac.live.circuit;
    const shortBattery = bit(data, 18, 0);
    const shortGround = bit(data, 19, 0);
    const openCircuit = bit(data, 20, 0);
    const present = bit(data, 21, 0);
    const memorized = bit(data, 22, 0);
    if (shortBattery !== undefined) circuit.shortToBattery = shortBattery;
    if (shortGround !== undefined) circuit.shortToGround = shortGround;
    if (openCircuit !== undefined) circuit.openCircuit = openCircuit;
    if (present !== undefined) circuit.present = present;
    if (memorized !== undefined) circuit.memorized = memorized;
    circuit.updatedAt = Date.now();
    return true;
  }

  private applyIacSample(sample: IacSample): void {
    const live = this.state.iac.live;
    live.source = sample.source;
    live.readAt = sample.time;
    if (sample.rpm !== undefined) live.rpm = round(sample.rpm, 1);
    if (sample.targetRpm !== undefined) live.targetRpm = round(sample.targetRpm, 1);
    if (sample.deltaRpm !== undefined) live.deltaRpm = round(sample.deltaRpm, 1);
    if (sample.duty !== undefined) live.duty = round(sample.duty, 2);
    if (sample.adaptation !== undefined) live.adaptation = round(sample.adaptation, 2);
    if (sample.integral !== undefined) live.integral = sample.integral;
    if (sample.openSteps !== undefined) live.openSteps = sample.openSteps;
    if (sample.closeSteps !== undefined) live.closeSteps = sample.closeSteps;
    if (sample.idleActive !== undefined) live.idleActive = sample.idleActive;
    if (sample.throttleReleased !== undefined) live.throttleReleased = sample.throttleReleased;
    if (sample.acceleratedIdle !== undefined) live.acceleratedIdle = sample.acceleratedIdle;
    if (sample.aftersalesCorrectionRpm !== undefined) {
      live.aftersalesCorrectionRpm = sample.aftersalesCorrectionRpm;
    }
    if (sample.injectionMs !== undefined) live.injectionMs = sample.injectionMs;
    if (sample.enrichmentRaw !== undefined) live.enrichmentRaw = sample.enrichmentRaw;
    if (sample.richnessOffsetRaw !== undefined) live.richnessOffsetRaw = sample.richnessOffsetRaw;
    if (sample.richnessGainRaw !== undefined) live.richnessGainRaw = sample.richnessGainRaw;
    if (sample.throttlePotentiometerDeg !== undefined) live.throttlePotentiometerDeg = sample.throttlePotentiometerDeg;
    if (sample.closedThrottleLearnDeg !== undefined) live.closedThrottleLearnDeg = sample.closedThrottleLearnDeg;
    if (sample.ignitionAdvance !== undefined) live.ignitionAdvance = sample.ignitionAdvance;
    if (sample.canisterPurgeDuty !== undefined) live.canisterPurgeDuty = sample.canisterPurgeDuty;
    if (sample.fuelConsumptionLph !== undefined) live.fuelConsumptionLph = sample.fuelConsumptionLph;
    if (sample.o2UpstreamMv !== undefined) live.o2UpstreamMv = sample.o2UpstreamMv;
    if (sample.knockNoiseRaw !== undefined) live.knockNoiseRaw = sample.knockNoiseRaw;
    if (sample.knockCorrectionMax !== undefined) live.knockCorrectionMax = sample.knockCorrectionMax;
    if (sample.afterIgnition !== undefined) live.afterIgnition = sample.afterIgnition;
    if (sample.powerSteeringActive !== undefined) live.powerSteeringActive = sample.powerSteeringActive;
    if (sample.acRequest !== undefined) live.acRequest = sample.acRequest;
    if (sample.parkNeutral !== undefined) live.parkNeutral = sample.parkNeutral;
    if (sample.richnessLoopActive !== undefined) live.richnessLoopActive = sample.richnessLoopActive;
    if (sample.doubleRichnessLoopActive !== undefined) live.doubleRichnessLoopActive = sample.doubleRichnessLoopActive;

    if (sample.rpm !== undefined) this.state.live.rpm = round(sample.rpm, 1);
    if (sample.coolant !== undefined) this.state.live.coolant = round(sample.coolant, 1);
    if (sample.voltage !== undefined) this.state.live.voltage = round(sample.voltage, 2);
    if (sample.throttle !== undefined) this.state.live.throttle = round(sample.throttle, 1);
    if (sample.speed !== undefined) this.state.live.speed = round(sample.speed, 1);
    if (sample.map !== undefined) this.state.live.map = round(sample.map, 1);

    // Режим холостого хода вычисляем по последним известным значениям разных рамок:
    // они обновляются с разной частотой, поэтому берём объединённый live-снимок.
    live.idleMode = classifyIacIdleSample({
      speed: this.state.live.speed,
      throttle: this.state.live.throttle,
      throttleReleased: live.throttleReleased,
      idleActive: live.idleActive,
    });
  }

  /** Лёгкое обновление РХХ в фоновом цикле опроса, независимо от запущенного анализа. */
  protected async pollIacNativeLive(elm: Elm327Client): Promise<void> {
    if (!this.profile?.iac?.native || this.state.scanning) return;
    const counter = ++this.iacNativePollCounter;
    const sample = await this.readIacNativeSnapshot(elm, 1400).catch(() => null);
    if (!sample) {
      if (this.state.iac.live.nativeSupported === null) this.state.iac.live.nativeSupported = false;
      return;
    }
    this.state.iac.live.nativeSupported = true;

    // Вспомогательные рамки читаем реже, чтобы не забивать медленную K-line.
    try {
      if (counter % 4 === 1) {
        const engine = await this.readIacEngineSnapshot(elm);
        if (engine) {
          const merged: IacSample = { ...sample, ...engine, time: Date.now() };
          this.applyIacSample(merged);
          Object.assign(sample, engine);
        }
      }
      if (counter % 6 === 2) {
        const flags = await this.readIacFlags(elm);
        if (flags) {
          const merged: IacSample = { ...sample, ...flags, time: Date.now() };
          this.applyIacSample(merged);
          Object.assign(sample, flags);
        }
      }
      if (counter % 8 === 4) {
        const fuel = await this.readIacFuelSnapshot(elm);
        if (fuel) {
          const merged: IacSample = { ...sample, ...fuel, time: Date.now() };
          this.applyIacSample(merged);
          Object.assign(sample, fuel);
        }
      }
      if (counter % 10 === 3) await this.readIacOutputFaults(elm);
    } catch {
      // Фоновый опрос не должен ронять соединение из-за одной неудачной рамки.
    }
  }

  private async readObdSample(elm: Elm327Client): Promise<IacSample | null> {
    const rpm = await this.readPidNow(elm, "0C");
    if (rpm === undefined) return null;
    const sample: IacSample = { time: Date.now(), source: "obd", rpm };
    // Стандартный OBD не знает целевых оборотов и положения РХХ. Для оценки
    // используем типовую цель профиля, но явно помечаем это в интерфейсе.
    const nominal = this.profile?.iac?.nominalIdleRpm ?? 750;
    sample.targetRpm = nominal;
    sample.deltaRpm = rpm > 250 ? rpm - nominal : undefined;
    this.applyIacSample(sample);
    if (rpm <= 250) delete this.state.iac.live.deltaRpm;
    return sample;
  }

  private async enrichSample(elm: Elm327Client, sample: IacSample, counter: number): Promise<IacSample> {
    try {
      if (sample.source === "native") {
        if (counter % 5 === 0) {
          const engine = await this.readIacEngineSnapshot(elm);
          if (engine) Object.assign(sample, engine);
        }
        if (counter % 7 === 0) {
          const flags = await this.readIacFlags(elm);
          if (flags) Object.assign(sample, flags);
        }
        if (counter % 9 === 0) {
          const fuel = await this.readIacFuelSnapshot(elm);
          if (fuel) Object.assign(sample, fuel);
        }
        if (counter % 15 === 0) await this.readIacOutputFaults(elm);
      } else if (counter % 5 === 0) {
        const [coolant, voltage, throttle, speed, map] = await Promise.all([
          this.readPidNow(elm, "05"),
          this.readAdapterVoltageNow(elm).then((value) => value ?? undefined),
          this.readPidNow(elm, "11"),
          this.readPidNow(elm, "0D"),
          this.readPidNow(elm, "0B"),
        ]);
        // Важно: readPidNow выполняется через один сериализованный ELM-клиент,
        // поэтому Promise.all здесь не создаёт параллельного обмена по K-line.
        if (coolant !== undefined) sample.coolant = coolant;
        if (voltage !== undefined) sample.voltage = voltage;
        if (throttle !== undefined) sample.throttle = throttle;
        if (speed !== undefined) sample.speed = speed;
        if (map !== undefined) sample.map = map;
      }
    } catch {
      // Вспомогательные значения не должны обрывать основной анализ.
    }
    this.applyIacSample(sample);
    return sample;
  }

  private async collectIacSamples(
    elm: Elm327Client,
    seconds: number,
    control: IacRunControl,
    phase: string,
    progressBase: number,
    progressSpan: number,
    unsafeReason?: (sample: IacSample) => string | null,
  ): Promise<IacSample[]> {
    const startedAt = Date.now();
    const deadline = startedAt + seconds * 1000;
    const out: IacSample[] = [];
    const useNative = Boolean(this.profile?.iac?.native);
    let counter = 0;

    while (Date.now() < deadline) {
      control.throwIfCancelled();
      counter++;
      const cycleStarted = Date.now();
      let sample = useNative
        ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
        : null;
      if (!sample) sample = await this.readObdSample(elm).catch(() => null);
      if (sample) {
        sample = await this.enrichSample(elm, sample, counter);
        out.push(sample);
        const unsafe = unsafeReason?.(sample);
        if (unsafe) throw new Error(unsafe);
        this.iacSamples.push(sample);
        if (this.iacSamples.length > ANALYSIS_MAX_SAMPLES) {
          this.iacSamples.splice(0, this.iacSamples.length - ANALYSIS_MAX_SAMPLES);
        }
      }
      const elapsed = Date.now() - startedAt;
      control.progress(
        progressBase + progressSpan * clamp(elapsed / (seconds * 1000), 0, 1),
        phase,
        `${phase}: ${Math.max(0, Math.ceil((deadline - Date.now()) / 1000))} с`,
      );
      this.emitState();
      const wait = Math.max(30, 190 - (Date.now() - cycleStarted));
      await control.pause(Math.min(wait, Math.max(0, deadline - Date.now())));
    }
    return out;
  }

  private async setDemoEngine(elm: Elm327Client, running: boolean): Promise<void> {
    if (!this.state.demo) return;
    await elm.command(running ? "ATRPENGINEON" : "ATRPENGINEOFF", {
      timeoutMs: 1200,
      quiet: true,
    }).catch(() => undefined);
  }

  private async runIacAnalysis(seconds: number, control: IacRunControl): Promise<IacAnalysisResult> {
    const elm = this.requireElm();
    control.progress(0.02, "Подготовка", "Проверка диагностической сессии");
    await this.ensureReadyForIac(elm);
    control.throwIfCancelled();

    const demoEngine = this.state.demo;
    if (demoEngine) await this.setDemoEngine(elm, true);
    try {
      this.iacSamples = [];
      const startedAt = Date.now();
      const samples = await this.collectIacSamples(elm, seconds, control, "Пассивный анализ", 0.05, 0.9);
      const finishedAt = Date.now();
      const result = analyzeIacSamples(samples, startedAt, finishedAt, {
        normalDutyMin: this.profile?.iac?.normalDutyMin,
        normalDutyMax: this.profile?.iac?.normalDutyMax,
        nominalIdleRpm: this.profile?.iac?.nominalIdleRpm,
      });
      const circuit = this.state.iac.live.circuit;
      const circuitProblems = [
        circuit.present ? "активная неисправность регулятора" : "",
        circuit.openCircuit ? "обрыв цепи" : "",
        circuit.shortToGround ? "замыкание на массу" : "",
        circuit.shortToBattery ? "замыкание на +АКБ" : "",
      ].filter(Boolean);
      if (circuitProblems.length) {
        result.findings.unshift({
          severity: "critical",
          title: "ЭБУ видит электрическую неисправность цепи РХХ",
          text: `Зафиксировано: ${circuitProblems.join(", ")}. Сначала проверьте разъём, проводку и сопротивление обмоток шагового клапана; корректная регулировка холостого хода при такой неисправности невозможна.`,
        });
      } else if (circuit.memorized) {
        result.findings.unshift({
          severity: "warn",
          title: "В памяти ЭБУ есть неисправность цепи РХХ",
          text: "Активной электрической неисправности сейчас нет, но она была записана ранее. Проверьте окисление контактов и периодический обрыв разъёма/проводки.",
        });
      }
      this.state.iac.lastAnalysis = result;
      control.progress(1, "Готово", result.valid ? "Анализ завершён" : "Анализ завершён с ограничениями");
      return result;
    } finally {
      if (demoEngine) await this.setDemoEngine(elm, false);
    }
  }

  private async readIacSafetySnapshot(elm: Elm327Client): Promise<IacSafetySnapshot> {
    const out: IacSafetySnapshot = {};
    if (this.profile?.iac?.native) {
      const native = await this.readIacNativeSnapshot(elm, 1600).catch(() => null);
      out.rpm = native?.rpm;
      out.correctionRpm = native?.aftersalesCorrectionRpm;
      const engine = await this.readIacEngineSnapshot(elm).catch(() => null);
      out.speed = engine?.speed;
      const flags = await this.readIacFlags(elm).catch(() => null);
      out.throttleReleased = flags?.throttleReleased;
    }
    if (out.rpm === undefined) out.rpm = await this.readPidNow(elm, "0C");
    if (out.speed === undefined) out.speed = await this.readPidNow(elm, "0D");
    return out;
  }

  private assertIacStationarySafety(safety: IacSafetySnapshot, operation: string): void {
    if (safety.rpm === undefined) {
      throw new Error(`Не удалось достоверно прочитать обороты двигателя. ${operation} отменена: нельзя подтвердить состояние двигателя.`);
    }
    if (safety.speed === undefined) {
      throw new Error(`Не удалось достоверно прочитать скорость автомобиля. ${operation} отменена: активные операции РХХ выполняются только на стоящем автомобиле.`);
    }
    if (safety.speed > 2) {
      throw new Error(`Автомобиль движется (${round(safety.speed, 0)} км/ч). ${operation} отменена: активные операции РХХ выполняются только на стоящем автомобиле.`);
    }
  }

  private assertIacCorrectionSafety(safety: IacSafetySnapshot, operation: string): void {
    this.assertIacStationarySafety(safety, operation);
    if ((safety.rpm ?? 0) > 100 && ((safety.rpm ?? 0) < 500 || (safety.rpm ?? 0) > 1200)) {
      throw new Error(`Обороты двигателя вне безопасного диапазона (${Math.round(safety.rpm ?? 0)} об/мин). ${operation} отменена: выполняйте её при заглушённом двигателе или спокойном холостом ходу 500–1200 об/мин.`);
    }
    if ((safety.rpm ?? 0) > 250 && safety.throttleReleased !== true) {
      throw new Error(safety.throttleReleased === false
        ? `Педаль дросселя нажата или ЭБУ не считает её отпущенной. ${operation} отменена.`
        : `Не удалось подтвердить, что педаль дросселя отпущена. ${operation} отменена.`);
    }
  }

  private async runIacOutputTest(
    outputId: string,
    cycles: number,
    control: IacRunControl,
    options: { deadlineMs?: number } = {},
  ): Promise<IacRunOutcome> {
    const elm = this.requireElm();
    control.progress(0.04, "Проверка безопасности", "Проверяю, что двигатель заглушён");
    await this.ensureReadyForIac(elm);

    const safety = await this.readIacSafetySnapshot(elm);
    this.assertIacStationarySafety(safety, "Actuator test РХХ");
    if ((safety.rpm ?? 0) > 300) {
      throw new Error(`Двигатель работает (${Math.round(safety.rpm ?? 0)} об/мин). Actuator test РХХ выполняется только при включённом зажигании и заглушённом двигателе.`);
    }
    const before = this.profile?.iac?.native
      ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
      : null;
    control.throwIfCancelled();

    const startCommand = `30 ${outputId} 00 ${hexByte(cycles)}`;
    const statusCommand = `30 ${outputId} 01 00`;
    const stopCommand = `30 ${outputId} 11 00`;
    let terminalError: Error | null = null;
    let startAttempted = false;
    let stopConfirmed = false;
    let lastStatus: number | undefined;
    let monitorCounter = 0;
    const details: string[] = [];

    try {
      control.progress(0.18, "Запуск actuator test", startCommand);
      startAttempted = true;
      const startResult = await elm.command(startCommand, { timeoutMs: 6000 });
      const startBytes = positiveService(startResult, 0x30);
      if (startBytes[1] !== parseInt(outputId, 16)) {
        details.push(`Предупреждение: в ответе ID ${hexByte(startBytes[1] ?? 0)}, ожидался ${outputId}`);
      }
      lastStatus = startBytes[2];
      details.push(`ЭБУ принял запуск теста: ${bytesToHex(startBytes)}`);

      const totalMs = options.deadlineMs ?? cycles * 700 + 4500;
      const deadline = Date.now() + totalMs;
      while (Date.now() < deadline) {
        control.throwIfCancelled();
        control.progress(
          0.25 + 0.65 * clamp((totalMs - (deadline - Date.now())) / totalMs, 0, 1),
          "Actuator test РХХ",
          `Клапан управляется ЭБУ; статус: ${OUTPUT_STATUS_TEXT[lastStatus ?? -1] ?? "проверяется"}`,
        );
        await control.pause(650);
        const statusResult = await elm.command(statusCommand, { timeoutMs: 2500, quiet: true });
        try {
          const statusBytes = positiveService(statusResult, 0x30);
          lastStatus = statusBytes[2];
        } catch {
          // Некоторые прошивки не поддерживают отдельный запрос статуса.
        }
        monitorCounter++;
        if (monitorCounter % 3 === 0) {
          const rpmNow = await this.readIacNativeSnapshot(elm, 1200).catch(() => null);
          if ((rpmNow?.rpm ?? 0) > 300) {
            throw new Error(`Двигатель был запущен во время actuator test (${Math.round(rpmNow?.rpm ?? 0)} об/мин). Тест немедленно остановлен.`);
          }
        }
        if (lastStatus === 2 || lastStatus === 17) break;
      }

      if (lastStatus === 1) {
        details.push("ЭБУ продолжал сообщать статус Running до конца контрольного времени; тест прекращён командой Stop.");
      } else if (lastStatus !== undefined) {
        details.push(`Финальный статус Output Control: ${OUTPUT_STATUS_TEXT[lastStatus] ?? `код ${lastStatus}`}`);
      }
    } catch (error) {
      terminalError = error instanceof Error ? error : new Error(String(error));
    }

    const completedNaturally = lastStatus === 2 || lastStatus === 17;
    if (startAttempted && completedNaturally) {
      stopConfirmed = true;
      details.push("ЭБУ уже сообщил о завершении/остановке Output Control; дополнительная команда остановки не требуется, управление возвращено ЭБУ.");
    }
    if (startAttempted && !completedNaturally) {
      try {
        const stopResult = await elm.command(stopCommand, { timeoutMs: 3000, quiet: true });
        const stopBytes = positiveService(stopResult, 0x30);
        if (stopBytes[2] !== 2 && stopBytes[2] !== 17) {
          throw new Error(`ЭБУ не подтвердил остановленное состояние (status ${stopBytes[2] ?? "—"})`);
        }
        stopConfirmed = true;
        details.push(`Команда остановки подтверждена: ${stopCommand}, статус ${OUTPUT_STATUS_TEXT[stopBytes[2]!]}`);
      } catch (error) {
        details.push(`Команда остановки не подтверждена: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (terminalError) {
      (terminalError as Error & { details?: string[] }).details = details;
      throw terminalError;
    }
    if (startAttempted && !stopConfirmed) {
      const error = new Error("Actuator test завершён с ошибкой: команда остановки РХХ не подтверждена. Перед повторным запуском выключите зажигание на 10–15 секунд и проверьте связь/питание.");
      (error as Error & { details?: string[] }).details = details;
      throw error;
    }

    await control.pause(700);
    const after = this.profile?.iac?.native
      ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
      : null;
    if (before && after) {
      details.push(
        `RCO до/после: ${before.duty?.toFixed(1) ?? "—"}% → ${after.duty?.toFixed(1) ?? "—"}%; шаги открытия ${before.openSteps ?? "—"} → ${after.openSteps ?? "—"}, закрытия ${before.closeSteps ?? "—"} → ${after.closeSteps ?? "—"}`,
      );
    }
    await this.readIacOutputFaults(elm).catch(() => false);
    const circuit = this.state.iac.live.circuit;
    if (circuit.present || circuit.openCircuit || circuit.shortToBattery || circuit.shortToGround) {
      details.push("Внимание: ЭБУ сообщает электрическую неисправность цепи РХХ — смотрите индикаторы цепи в карточке.");
    } else {
      details.push("ЭБУ не сообщило активную электрическую неисправность цепи РХХ после теста.");
    }

    control.progress(1, "Готово");
    return {
      message: "Actuator test РХХ завершён. Тест проверяет управление клапаном целиком; направление штока по отдельности заводским сервисом 30 не задаётся.",
      details,
    };
  }

  private async writeIdleCorrection(
    elm: Elm327Client,
    command: string,
    control: IacRunControl,
    phase: string,
  ): Promise<number[]> {
    control.throwIfCancelled();
    this.log("warn", `РХХ: сервисная коррекция холостого хода → ${command}`);
    const result = await elm.command(command, { timeoutMs: 5000 });
    const bytes = positiveService(result, 0x3b);
    control.progress(control.cancelRequested ? 0 : 0.5, phase, `ЭБУ подтвердил ${command}: ${bytesToHex(bytes)}`);
    return bytes;
  }

  private async runIacTargetTest(
    config: IacConfig,
    steps: number,
    control: IacRunControl,
  ): Promise<IacRunOutcome> {
    const elm = this.requireElm();
    control.progress(0.03, "Подготовка", "Проверяю сессию и исходные обороты");
    await this.ensureReadyForIac(elm);
    const demoEngine = this.state.demo;
    if (demoEngine) await this.setDemoEngine(elm, true);
    const safety = await this.readIacSafetySnapshot(elm);
    if (safety.rpm === undefined || safety.rpm < 500 || safety.rpm > 1200) {
      if (demoEngine) await this.setDemoEngine(elm, false);
      throw new Error(safety.rpm === undefined
        ? "Не удалось достоверно прочитать обороты двигателя. Активный тест отменён."
        : `Активный тест выполняется только на спокойном холостом ходу (500–1200 об/мин), сейчас ${Math.round(safety.rpm)} об/мин.`);
    }
    try {
      this.assertIacCorrectionSafety(safety, "Активный тест РХХ");
    } catch (error) {
      if (demoEngine) await this.setDemoEngine(elm, false);
      throw error;
    }
    const baselineCorrectionRpm = safety.correctionRpm;

    let applied = 0;
    let correctionAttempted = false;
    let normalRestoreCompleted = false;
    let restorationConfirmed: boolean | null = null;
    const details: string[] = [];
    const targetUnsafeReason = (sample: IacSample): string | null => {
      if ((sample.speed ?? 0) > 2) return `Автомобиль начал движение во время активного теста (${round(sample.speed ?? 0, 0)} км/ч). Тест прерван, восстанавливаю коррекцию.`;
      if (sample.throttleReleased === false) return "Педаль дросселя нажата во время активного теста. Тест прерван, восстанавливаю коррекцию.";
      if ((sample.rpm ?? 0) > 1500) return `Обороты вышли за безопасный диапазон теста (${Math.round(sample.rpm ?? 0)} об/мин). Тест прерван, восстанавливаю коррекцию.`;
      return null;
    };
    try {
      const baseline = await this.collectIacSamples(elm, 4, control, "Исходная точка", 0.04, 0.18, targetUnsafeReason);
      for (let i = 0; i < steps; i++) {
        correctionAttempted = true;
        await this.writeIdleCorrection(elm, config.idleIncrease!, control, "Увеличение цели");
        applied++;
        await control.pause(350);
      }
      details.push(`Целевой холостой ход временно увеличен на ${steps * (config.idleStepRpm ?? 16)} об/мин сервисной коррекцией.`);

      const elevated = await this.collectIacSamples(elm, 7, control, "Наблюдение реакции", 0.24, 0.46, targetUnsafeReason);
      const restoreCount = applied;
      for (let i = 0; i < restoreCount; i++) {
        await this.writeIdleCorrection(elm, config.idleDecrease!, control, "Восстановление коррекции");
        applied--;
        await control.pause(300);
      }
      normalRestoreCompleted = true;
      details.push("Сервисная коррекция возвращена тем же числом обратных шагов.");

      const recovery = await this.collectIacSamples(elm, 4, control, "Контроль восстановления", 0.72, 0.24, targetUnsafeReason);
      const baselineRpm = mean(baseline.map((sample) => sample.rpm).filter((v): v is number => v !== undefined));
      const elevatedRpm = mean(elevated.map((sample) => sample.rpm).filter((v): v is number => v !== undefined));
      const recoveryRpm = mean(recovery.map((sample) => sample.rpm).filter((v): v is number => v !== undefined));
      const delta = baselineRpm !== undefined && elevatedRpm !== undefined ? elevatedRpm - baselineRpm : undefined;
      const restored = baselineRpm !== undefined && recoveryRpm !== undefined ? recoveryRpm - baselineRpm : undefined;
      if (delta !== undefined) {
        details.push(`Средние обороты: исходно ${round(baselineRpm!, 0)}, при увеличенной цели ${round(elevatedRpm!, 0)}, реакция ${delta >= 0 ? "+" : ""}${round(delta, 0)} об/мин.`);
        if (delta < 8) {
          details.push("Реакция оборотов слабая или отсутствует: вероятны загрязнение/подклинивание РХХ, ограничение канала либо проблема регулирования двигателя.");
        } else {
          details.push("ЭБУ и РХХ заметно реагируют на изменение целевых оборотов — базовая цепь управления работает.");
        }
      }
      if (restored !== undefined) {
        details.push(`После возврата коррекции отклонение от исходной точки ${restored >= 0 ? "+" : ""}${round(restored, 0)} об/мин.`);
      }
      const finalSnapshot = this.profile?.iac?.native
        ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
        : null;
      if (baselineCorrectionRpm !== undefined && finalSnapshot?.aftersalesCorrectionRpm !== undefined) {
        restorationConfirmed = finalSnapshot.aftersalesCorrectionRpm === baselineCorrectionRpm;
        if (restorationConfirmed) {
          details.push(`Возврат сервисной коррекции подтверждён ЭБУ: ${finalSnapshot.aftersalesCorrectionRpm} об/мин, как до теста.`);
        } else {
          details.push(`Внимание: ЭБУ показывает сервисную коррекцию ${finalSnapshot.aftersalesCorrectionRpm} об/мин вместо исходных ${baselineCorrectionRpm} об/мин. Не продолжайте активные операции; проверьте значение и при необходимости верните его кнопками ±1 шаг или сбросом адаптаций.`);
        }
      } else {
        details.push("Не удалось повторно прочитать сервисную коррекцию после теста: возврат отправлен, но численно не подтверждён.");
      }
    } catch (error) {
      const caught = error instanceof Error ? error : new Error(String(error));
      (caught as Error & { details?: string[] }).details = details;
      throw caught;
    } finally {
      while (applied > 0) {
        try {
          const restoreResult = await elm.command(config.idleDecrease!, { timeoutMs: 3500, quiet: true });
          positiveService(restoreResult, 0x3b);
          applied--;
        } catch {
          break;
        }
      }
      if (correctionAttempted && !normalRestoreCompleted) {
        if (applied === 0) {
          details.push("После прерывания теста обратные шаги сервисной коррекции были отправлены и подтверждены.");
        } else {
          details.push(`Внимание: после прерывания не удалось подтвердить ${applied} обратных шагов сервисной коррекции. Проверьте значение коррекции в live-данных перед любыми дальнейшими операциями.`);
        }
        const interruptedSnapshot = this.profile?.iac?.native
          ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
          : null;
        if (baselineCorrectionRpm !== undefined && interruptedSnapshot?.aftersalesCorrectionRpm !== undefined) {
          if (interruptedSnapshot.aftersalesCorrectionRpm === baselineCorrectionRpm) {
            details.push(`После прерывания значение сервисной коррекции совпадает с исходным: ${baselineCorrectionRpm} об/мин.`);
          } else {
            details.push(`Внимание после прерывания: ЭБУ показывает сервисную коррекцию ${interruptedSnapshot.aftersalesCorrectionRpm} об/мин вместо исходных ${baselineCorrectionRpm} об/мин. Не продолжайте активные операции до ручной проверки.`);
          }
        } else if (correctionAttempted) {
          details.push("После прерывания не удалось численно подтвердить итоговую сервисную коррекцию.");
        }
      }
      if (demoEngine) await this.setDemoEngine(elm, false);
    }

    control.progress(1, "Готово");
    return {
      message: restorationConfirmed === true
        ? "Активный тест реакции РХХ завершён, возврат сервисной коррекции подтверждён"
        : restorationConfirmed === false
          ? "Активный тест завершён, но возврат сервисной коррекции не подтверждён — проверьте предупреждение в деталях"
          : "Активный тест завершён, возврат коррекции отправлен, но численно не подтверждён",
      details,
    };
  }

  private async runIacTargetStep(
    config: IacConfig,
    direction: "increase" | "decrease",
    control: IacRunControl,
  ): Promise<IacRunOutcome> {
    const elm = this.requireElm();
    control.progress(0.05, "Подготовка", "Проверяю диагностическую сессию");
    await this.ensureReadyForIac(elm);
    const before = this.profile?.iac?.native
      ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
      : null;
    const safety = await this.readIacSafetySnapshot(elm);
    this.assertIacCorrectionSafety(safety, "Изменение сервисной коррекции холостого хода");
    const command = direction === "increase" ? config.idleIncrease! : config.idleDecrease!;
    let writeError: Error | null = null;
    try {
      await this.writeIdleCorrection(elm, command, control, "Изменение коррекции");
    } catch (error) {
      writeError = error instanceof Error ? error : new Error(String(error));
    }
    await sleep(900);
    const after = this.profile?.iac?.native
      ? await this.readIacNativeSnapshot(elm, 1500).catch(() => null)
      : null;
    const step = config.idleStepRpm ?? 16;
    const details = [
      `Отправлена команда ${command}; один шаг по данным DDT равен ${step} об/мин сервисной коррекции целевого холостого хода.`,
      "Это не прямое управление фазами шагового мотора: ЭБУ сам решает, как изменить положение РХХ. Коррекция сохраняется в ЭБУ и может быть отменена противоположной кнопкой или сбросом адаптаций.",
    ];
    let changeConfirmed: boolean | null = null;
    if (before && after) {
      details.push(
        `Сервисная коррекция до/после: ${before.aftersalesCorrectionRpm ?? "—"} → ${after.aftersalesCorrectionRpm ?? "—"} об/мин; RCO ${before.duty?.toFixed(1) ?? "—"}% → ${after.duty?.toFixed(1) ?? "—"}%.`,
      );
      if (before.aftersalesCorrectionRpm !== undefined && after.aftersalesCorrectionRpm !== undefined) {
        changeConfirmed = after.aftersalesCorrectionRpm !== before.aftersalesCorrectionRpm;
        details.push(changeConfirmed
          ? "Изменение сервисной коррекции численно подтверждено повторным чтением ЭБУ."
          : "Сервисная коррекция после команды не изменилась или ЭБУ ещё не обновил значение. Не повторяйте команду несколько раз подряд без проверки показания.");
      } else {
        details.push("Не удалось численно подтвердить изменение сервисной коррекции повторным чтением.");
      }
    } else {
      details.push("Не удалось численно подтвердить изменение сервисной коррекции повторным чтением.");
    }

    if (writeError) {
      const error = new Error(changeConfirmed
        ? `Ответ ЭБУ на команду не подтверждён (${writeError.message}), но сервисная коррекция уже изменилась. Не повторяйте команду вслепую — сначала проверьте текущее значение.`
        : `Команда сервисной коррекции не подтверждена (${writeError.message}). Изменение не подтверждено; проверьте текущее значение перед повтором.`);
      (error as Error & { details?: string[] }).details = details;
      throw error;
    }

    control.progress(1, "Готово");
    return {
      message: direction === "increase"
        ? changeConfirmed === true
          ? "Целевой холостой ход увеличен на один сервисный шаг"
          : "Команда увеличения целевого ХХ принята, но изменение коррекции не подтверждено"
        : changeConfirmed === true
          ? "Целевой холостой ход уменьшен на один сервисный шаг"
          : "Команда уменьшения целевого ХХ принята, но изменение коррекции не подтверждено",
      details,
    };
  }

  private async runIacAdaptationReset(command: string, control: IacRunControl): Promise<IacRunOutcome> {
    const elm = this.requireElm();
    control.progress(0.05, "Проверка безопасности", "Проверяю, что двигатель заглушён");
    await this.ensureReadyForIac(elm);
    const safety = await this.readIacSafetySnapshot(elm);
    this.assertIacStationarySafety(safety, "Сброс обучения РХХ");
    if ((safety.rpm ?? 0) > 300) {
      throw new Error(`Двигатель работает (${Math.round(safety.rpm ?? 0)} об/мин). Сброс обучения РХХ выполняется только при включённом зажигании и заглушённом двигателе.`);
    }
    control.throwIfCancelled();

    control.progress(0.35, "Сброс обучения РХХ", command);
    this.log("warn", `РХХ: точечный сброс обучения регулятора холостого хода → ${command}`);
    const result = await elm.command(command, { timeoutMs: 7000 });
    const bytes = positiveService(result, 0x11);
    await control.pause(800);
    const after = await this.readIacNativeSnapshot(elm, 1600).catch(() => null);
    const resetConfirmed = after?.adaptation === undefined ? null : Math.abs(after.adaptation) < 0.5;
    control.progress(1, "Готово");
    return {
      message: resetConfirmed === true
        ? "Обучение РХХ сброшено командой 11 80 и подтверждено повторным чтением"
        : resetConfirmed === false
          ? "Команда 11 80 подтверждена ЭБУ, но адаптация пока не вернулась к нулю — выполните переобучение и перепроверьте"
          : "Команда 11 80 подтверждена ЭБУ, но повторное чтение адаптации недоступно",
      details: [
        `ЭБУ подтвердил сброс: ${bytesToHex(bytes)}.`,
        after?.adaptation !== undefined ? `Текущая адаптация после сброса: ${after.adaptation.toFixed(1)}%.` : "Повторное чтение адаптации после сброса недоступно.",
        "Далее: выключите зажигание на 10–15 секунд, затем запустите двигатель, прогрейте до 80–90 °C без кондиционера/фар/обогрева и оставьте на холостом ходу 5–10 минут. Затем повторите пассивный анализ.",
      ],
    };
  }

  /** Используется при отключении: мягко отменяет операцию и ждёт выход из ELM-команды. */
  protected async stopIacForDisconnect(): Promise<void> {
    if (!this.state.iac.operation.running) return;
    this.cancelIacOperation();
    const task = this.iacOperationPromise;
    if (!task) return;
    await Promise.race([
      task.catch(() => undefined),
      sleep(20_000),
    ]);
  }
}
