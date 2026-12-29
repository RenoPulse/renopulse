import type { Elm327Client } from "../obd/elm327";
import { isNegativeResponse, spacedHex } from "../obd/elm327";
import type { AdaptationResetConfig, AdaptationResetState, EcuProfile } from "../types";
import { clamp, hexByte, normalizeHex, round, sleep } from "../util";
import { nrcText, serviceResponseBytes } from "./session-helpers";
import { VehicleDtcDiagnostics } from "./session-dtcs";

export class VehicleAdaptations extends VehicleDtcDiagnostics {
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
    this.assertIacIdle();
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
}
