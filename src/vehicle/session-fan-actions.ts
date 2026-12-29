import { spacedHex } from "../obd/elm327";
import type { FanAction, FanSpeed } from "../types";
import { clamp, hexByte, normalizeHex } from "../util";
import { VehicleRecording } from "./session-recording";

export class VehicleFanActions extends VehicleRecording {
  protected fanIds: { low?: string; high?: string } = {};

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

  protected withOverride(action: FanAction, speed: FanSpeed): FanAction {
    const override = speed === 1 ? this.fanIds.low : this.fanIds.high;
    if (!override) return action;
    if (action.type === "kwp-output" || action.type === "uds-routine") {
      return { ...action, id: override };
    }
    return action;
  }

  protected onCommand(action: FanAction): string {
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

  protected offCommand(action: FanAction): string | null {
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
}
