import { isNegativeResponse, payloadBytes, type Elm327Client } from "../obd/elm327";
import { decodeSupportedPids } from "../obd/diagnostics";
import { PID_DEFINITIONS } from "../obd/pids";
import { hexByte, isAsciiVin, normalizeHex, round } from "../util";
import { isKlineProtocol } from "./session-core";
import { VehicleIac } from "./session-iac";
import { findResponse } from "./session-helpers";

export class VehiclePidPolling extends VehicleIac {
  protected supportedPids: Set<number> | null = null;
  protected dtcReadable = false;
  protected pollTimer: ReturnType<typeof setTimeout> | null = null;
  protected pollInFlight = false;

  protected async detectSupportedPids(elm: Elm327Client): Promise<void> {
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

  protected isPidSupported(pidHex: string): boolean {
    if (!this.supportedPids) return true;
    return this.supportedPids.has(parseInt(pidHex, 16));
  }

  protected async readVin(elm: Elm327Client): Promise<string | null> {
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

  protected startPolling(): void {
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
        await this.pollIacNativeLive(this.elm);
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

  protected stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }
}
