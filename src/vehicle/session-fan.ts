import type { ElmResult } from "../obd/elm327";
import type { FanAction, FanSpeed } from "../types";
import { clamp, hexByte, round } from "../util";
import { fanResponse, nrcText } from "./session-helpers";
import { VehicleFanActions } from "./session-fan-actions";

export class VehicleFan extends VehicleFanActions {
  protected fanRefreshTimer: ReturnType<typeof setInterval> | null = null;
  protected fanTimeout: ReturnType<typeof setTimeout> | null = null;
  protected fanTicker: ReturnType<typeof setInterval> | null = null;
  protected activeFanAction: FanAction | null = null;
  protected activeFanSpeed: FanSpeed | null = null;
  protected fanRefreshFails = 0;
  protected stoppingFanPromise: Promise<void> | null = null;
  protected fanStopGeneration = 0;
  protected lastSecondsLeft = -1;

  async startFan(speed: FanSpeed, seconds: number): Promise<void> {
    this.assertAdaptationResetIdle();
    this.assertIacIdle();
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

  protected async refreshFan(): Promise<void> {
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

  protected fanTick(): void {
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

  protected async stopFanInternal(reason: string): Promise<void> {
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

  protected clearFanTimers(): void {
    if (this.fanRefreshTimer) clearInterval(this.fanRefreshTimer);
    if (this.fanTimeout) clearTimeout(this.fanTimeout);
    if (this.fanTicker) clearInterval(this.fanTicker);
    this.fanRefreshTimer = null;
    this.fanTimeout = null;
    this.fanTicker = null;
  }
}
