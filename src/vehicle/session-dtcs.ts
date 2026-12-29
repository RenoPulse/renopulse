import { decodeDtc, parseDtcList } from "../obd/dtc";
import { decodeMonitorStatus } from "../obd/diagnostics";
import { isNegativeResponse, payloadBytes, type Elm327Client } from "../obd/elm327";
import { PID_DEFINITIONS } from "../obd/pids";
import type { Dtc, DtcKind, VehicleState } from "../types";
import { normalizeHex, round } from "../util";
import { findResponse, negativeResponseCode, nrcText } from "./session-helpers";
import { VehiclePidPolling } from "./session-pids";

const KWP_DTC_READ_COMMANDS = ["18 00 FF 00", "18 02 FF 00", "18 00 FF FF"];

export class VehicleDtcDiagnostics extends VehiclePidPolling {
  protected async identify(elm: Elm327Client): Promise<void> {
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

  async readDtcs(): Promise<{
    stored: Dtc[];
    pending: Dtc[];
    permanent: Dtc[];
  }> {
    this.assertAdaptationResetIdle();
    this.assertIacIdle();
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
    this.assertIacIdle();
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
}
