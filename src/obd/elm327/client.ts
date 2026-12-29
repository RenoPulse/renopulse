import type { EcuProfile } from "../../types";
import type { Transport } from "../../serial/transport";
import { configureProtocolForProfile } from "./protocol";
import { isNegativeResponse, probeTimeoutMs, profileProbeCandidates } from "./probing";
import { parseElmResponse, traceText } from "./response";
import {
  ElmTimeoutError,
  RESYNC_WAIT_MS,
  type ElmOptions,
  type ElmResult,
  type Logger,
  type Pending,
  type TraceLogger,
} from "./types";

export class Elm327Client {
  private buffer = "";
  private pending: Pending | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private resync = false;
  private finishResync: (() => void) | null = null;
  private closed = false;

  constructor(
    readonly transport: Transport,
    private readonly log: Logger = () => {},
    private readonly trace: TraceLogger = () => {},
  ) {
    transport.onData((chunk) => {
      if (chunk && !this.pending) this.trace(`UNSOLICITED DATA << ${traceText(chunk)}`);
      this.onData(chunk);
    });
    transport.onClose((error) => {
      this.closed = true;
      this.trace(`TRANSPORT CLOSE ${error ? error.stack ?? error.message : "без ошибки"}`);
      if (this.pending) {
        const pending = this.pending;
        this.pending = null;
        clearTimeout(pending.timer);
        pending.reject(error ?? new Error("Соединение с адаптером потеряно"));
      }
    });
  }

  get isOpen(): boolean {
    return !this.closed && this.transport.isOpen;
  }

  async command(command: string, options: ElmOptions = {}): Promise<ElmResult> {
    if (this.closed || !this.transport.isOpen) {
      throw new Error("Адаптер не подключён");
    }
    const run = () => this.exec(command, options);
    const result = this.tail.then(run, run);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Настройка ELM327 и выбор протокола. ATZ намеренно не отправляется:
   * на части USB-адаптеров сброс меняет скорость UART и рвёт связь.
   */
  async init(profile: EcuProfile): Promise<{
    adapter: string;
    protocol: string;
    protocolCode: string;
    voltage: number | null;
    protocolUsed: string;
  }> {
    const adapter = await this.readAdapterIdentity();

    await this.applyFormatting();
    const protocolUsed = await this.selectProtocol(profile);

    const dp = await this.command("ATDP", { timeoutMs: 2000 });
    const dpn = await this.command("ATDPN", { timeoutMs: 2000 });
    const rv = await this.command("ATRV", { timeoutMs: 2000 });

    const voltageText = rv.lines.join(" ");
    const voltageMatch = voltageText.match(/(\d+(?:[.,]\d+)?)\s*V/i);
    const voltage = voltageMatch ? Number(voltageMatch[1]?.replace(",", ".")) : null;

    return {
      adapter,
      protocol: dp.lines.join(" ").trim() || `ELM protocol ${protocolUsed}`,
      protocolCode: dpn.lines.join(" ").trim() || protocolUsed,
      voltage: Number.isFinite(voltage) ? voltage : null,
      protocolUsed,
    };
  }

  /**
   * ATI полезна для отображения имени адаптера, но не должна блокировать подключение:
   * часть клонов отвечает на неё нестабильно или вообще не отвечает.
   */
  private async readAdapterIdentity(): Promise<string> {
    for (const command of ["ATI", "AT@1"]) {
      try {
        const result = await this.command(command, { timeoutMs: 1600, quiet: command !== "ATI" });
        const identity = result.lines.find((line) => line.toUpperCase() !== "OK")?.trim();
        if (result.ok && identity) return identity;
      } catch {
        // Пробуем следующий способ идентификации.
      }
    }
    this.log(
      "warn",
      "Адаптер не ответил на ATI — продолжаю как с ELM327-совместимым (это не блокирует диагностику)",
    );
    return "ELM327-совместимый адаптер";
  }

  private async selectProtocol(profile: EcuProfile): Promise<string> {
    const candidates = [
      profile.protocol,
      ...(profile.protocolCandidates ?? []),
      "0",
    ].filter((value, index, array) => array.indexOf(value) === index);

    const failures: string[] = [];

    for (const protocol of candidates) {
      try {
        // ATPC сбрасывает зависшую инициализацию K-line от предыдущей попытки.
        await this.resetProtocol();
        const selected = await this.command(`ATSP${protocol}`, { timeoutMs: 2000 });
        if (!selected.ok) {
          failures.push(`${protocol}: ${selected.error ?? "протокол не принят адаптером"}`);
          continue;
        }
        // vLinker FS и часть клонов сбрасывают настройки формата при смене протокола.
        await this.applyFormatting();

        await configureProtocolForProfile(this, profile, protocol);

        const timeoutMs = probeTimeoutMs(protocol);
        for (const probe of profileProbeCandidates(profile, protocol)) {
          try {
            const result = await this.command(probe, { timeoutMs });
            if (!result.ok) {
              failures.push(`${protocol}/${probe}: ${result.error ?? "нет ответа"}`);
              continue;
            }
            if (isNegativeResponse(result)) {
              failures.push(`${protocol}/${probe}: ЭБУ отклонил запрос`);
              continue;
            }
            if (protocol !== profile.protocol) {
              this.log(
                "warn",
                `Профиль рассчитывал на протокол ${profile.protocol}, но ЭБУ ответил на ${protocol}. Использую ${protocol}.`,
              );
            }
            return protocol;
          } catch (error) {
            failures.push(
              `${protocol}/${probe}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      } catch (error) {
        failures.push(
          `${protocol}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await this.resetProtocol();
    }

    throw new Error(
      `ЭБУ не отвечает (${failures.slice(-4).join("; ") || "нет ответа"}). Проверьте зажигание, подключение K-line/CAN и профиль.`,
    );
  }

  private async resetProtocol(): Promise<void> {
    try {
      await this.command("ATPC", { timeoutMs: 4000, quiet: true });
    } catch {
      // Сброс не критичен: следующая ATSP всё равно перенастроит адаптер.
    }
  }

  private async applyFormatting(): Promise<void> {
    for (const cmd of ["ATE0", "ATL0", "ATS0", "ATH0", "ATAL"]) {
      try {
        await this.command(cmd, { timeoutMs: 2000, quiet: true });
      } catch {
        // Некоторые клоны не знают ATAL — это не критично.
      }
    }
  }

  async close(): Promise<void> {
    this.trace("CLOSE requested");
    this.closed = true;
    if (this.pending) {
      const pending = this.pending;
      this.pending = null;
      clearTimeout(pending.timer);
      pending.reject(new Error("Соединение закрыто"));
    }
    await this.transport.close();
    this.trace("CLOSE complete");
  }

  private onData(chunk: string): void {
    if (this.resync) {
      const prompt = chunk.indexOf(">");
      if (prompt === -1) return;
      chunk = chunk.slice(prompt + 1);
      this.resync = false;
      this.finishResync?.();
    }

    this.buffer += chunk;
    if (!this.pending) {
      // Без активной команды данные не нужны; защищаем буфер от роста.
      if (this.buffer.length > 4096) this.buffer = "";
      return;
    }

    const prompt = this.buffer.indexOf(">");
    if (prompt === -1) return;

    const text = this.buffer.slice(0, prompt);
    this.buffer = this.buffer.slice(prompt + 1);

    const pending = this.pending;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve(text);
  }

  private async exec(command: string, options: ElmOptions): Promise<ElmResult> {
    if (this.resync) {
      // Wait for the previous command's prompt before writing again. Some
      // adapters stay silent, so fall back to a fresh command after a short wait.
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          this.finishResync = null;
          this.resync = false;
          resolve();
        };
        const timer = setTimeout(finish, RESYNC_WAIT_MS);
        this.finishResync = finish;
      });
    }
    if (!this.isOpen) throw new Error("Адаптер не подключён");

    const timeoutMs = options.timeoutMs ?? 3500;
    const quiet = options.quiet ?? false;
    const startedAt = performance.now();

    return new Promise<ElmResult>((resolve, reject) => {
      // При открытии USB-порта адаптер может прислать boot-мусор или старый prompt.
      // Если не вычистить его, первый ATI мгновенно «завершается» пустым ответом.
      this.buffer = "";

      const timer = setTimeout(() => {
        if (this.pending?.command === command) this.pending = null;
        this.resync = true;
        this.trace(
          `TIMEOUT ${command} after=${timeoutMs}ms partial=${traceText(this.buffer) || "—"}`,
        );
        this.buffer = "";
        reject(new ElmTimeoutError(command, timeoutMs));
      }, timeoutMs);

      this.pending = {
        command,
        timer,
        resolve: (text) => {
          const result = parseElmResponse(command, text);
          this.trace(
            `CMD ${command} ok=${result.ok ? "yes" : "no"} elapsed=${Math.round(performance.now() - startedAt)}ms quiet=${quiet ? "yes" : "no"} error=${result.error ?? "—"} hex=${result.hex || "—"} raw=${result.raw || "—"}`,
          );
          if (!quiet) {
            this.log("tx", `→ ${command}`);
            this.log(result.ok ? "rx" : "warn", `← ${result.raw || result.error || "—"}`);
          }
          resolve(result);
        },
        reject,
      };

      this.trace(`CMD START ${traceText(command)}`);
      this.transport.write(`${command}\r`).catch((error: Error) => {
        if (this.pending?.command === command) {
          this.pending = null;
          clearTimeout(timer);
          this.trace(`WRITE ERROR ${command}: ${error.stack ?? error.message}`);
          reject(error);
        }
      });
    });
  }
}
