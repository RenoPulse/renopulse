import {
  configureProtocolForProfile,
  Elm327Client,
  isNegativeResponse,
  payloadBytes,
  probeTimeoutMs,
} from "../obd/elm327";
import { PID_DEFINITIONS } from "../obd/pids";
import { round } from "../util";
import { isKlineProtocol, VehicleSessionCore } from "./session-core";
import { findResponse } from "./session-helpers";

const KLINE_KEEPALIVE_MS = 2500;

export class VehicleKlineSession extends VehicleSessionCore {
  protected keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  protected keepaliveInFlight = false;
  protected keepaliveFails = 0;
  protected sessionRecoveryPromise: Promise<boolean> | null = null;
  protected sessionRecoverWarned = false;

  protected async readPidNow(elm: Elm327Client, pid: string): Promise<number | undefined> {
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

  protected async readAdapterVoltageNow(elm: Elm327Client): Promise<number | null> {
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

  protected currentProtocol(): string {
    return this.state.adapter?.protocolCode ?? this.profile?.protocol ?? "";
  }

  protected startKeepalive(): void {
    this.stopKeepalive();
    const profile = this.profile;
    if (!profile?.testerPresent || !isKlineProtocol(this.currentProtocol())) return;

    this.keepaliveFails = 0;
    this.keepaliveTimer = setInterval(() => {
      void this.keepaliveTick();
    }, KLINE_KEEPALIVE_MS);
  }

  protected stopKeepalive(): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
    this.keepaliveFails = 0;
  }

  protected async keepaliveTick(): Promise<void> {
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
  /**
   * Sirius 32 и некоторые другие K-line ЭБУ сбрасывают диагностическую
   * сессию примерно через 5 секунд. TesterPresent поддерживает её, а при
   * потере ответа нужна повторная 5-baud инициализация K-line.
   */
  protected async ensureSession(elm: Elm327Client): Promise<boolean> {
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

  protected recoverSession(): Promise<boolean> {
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

  protected async recoverSessionInternal(): Promise<boolean> {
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
}
