import type { EcuProfile, LogLevel } from "../types";
import type { Transport } from "../serial/transport";
import { normalizeHex } from "../util";

export interface ElmResult {
  command: string;
  lines: string[];
  /** Все hex-байты ответа без заголовков и номеров строк. */
  hex: string;
  ok: boolean;
  error?: string;
  raw: string;
}

export interface ElmOptions {
  timeoutMs?: number;
  /** Не писать команду/ответ в лог (например, для фонового опроса). */
  quiet?: boolean;
}

export class ElmTimeoutError extends Error {
  constructor(command: string, timeoutMs: number) {
    super(`Адаптер не ответил на «${command}» за ${timeoutMs} мс`);
    this.name = "ElmTimeoutError";
  }
}

interface Pending {
  command: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

type Logger = (level: LogLevel, message: string) => void;
type TraceLogger = (message: string) => void;

const RESYNC_WAIT_MS = 300;

/** K-line 5-baud init can take 3-4 s before the ECU answers the first request. */
const KLINE_PROBE_TIMEOUT_MS = 6500;
const STD_PROBE_TIMEOUT_MS = 3500;

export function probeTimeoutMs(protocol: string): number {
  return protocol === "3" || protocol === "4" || protocol === "5"
    ? KLINE_PROBE_TIMEOUT_MS
    : STD_PROBE_TIMEOUT_MS;
}

/**
 * First request used to verify a profile. K-line ECUs differ: Sirius 32 answers
 * 10 A0 but rejects 3E 00, while many OBD ECUs only answer 01 00.
 */
export function profileProbeCandidates(profile: EcuProfile, protocol: string): string[] {
  const kline = protocol === "3" || protocol === "4" || protocol === "5";
  const candidates = [profile.probe ?? (kline ? "3E 00" : "01 00")];
  if (kline) candidates.push("10 A0", "21 80", "3E 00", "01 00");
  else candidates.push("3E 00", "01 00");
  return candidates.filter(
    (value, index, array) => Boolean(value) && array.indexOf(value) === index,
  );
}

/** A valid KWP/OBD response can still be a negative response (7F ...). */
export function isNegativeResponse(result: ElmResult): boolean {
  const hex = result.hex.toUpperCase();
  if (hex.startsWith("7F")) return true;
  if (hex.length < 6) return false;

  const first = parseInt(hex.slice(0, 2), 16);
  // K-line message: format byte + target + source before the service.
  if (first >= 0x80) return hex.slice(6).startsWith("7F");
  // CAN single frame: PCI length before the service.
  if (first >= 0x01 && first <= 0x07) return hex.slice(2).startsWith("7F");
  return false;
}

const ERROR_TOKENS = [
  "UNABLE TO CONNECT",
  "CAN ERROR",
  "BUS ERROR",
  "BUFFER FULL",
  "<DATA ERROR",
  "DATA ERROR",
  "STOPPED",
  "NO DATA",
  "ERR",
];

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

export async function configureProtocolForProfile(
  elm: Elm327Client,
  profile: EcuProfile,
  protocol: string,
): Promise<void> {
  const iso9141 = protocol === "3";
  const kwp2000 = protocol === "4" || protocol === "5";

  if (iso9141 || kwp2000) {
    // K-line: 10400 бод, фиксированные тайминги.
    await elm.command("ATIB10", { timeoutMs: 2000, quiet: true });
    await elm.command("ATAT0", { timeoutMs: 2000, quiet: true });
    await elm.command("ATST FF", { timeoutMs: 2000, quiet: true });
  } else {
    await elm.command("ATAT1", { timeoutMs: 2000, quiet: true });
  }

  if (profile.header) {
    await elm.command(`ATSH ${spacedHex(profile.header)}`, { timeoutMs: 2000 });
  }

  const header = normalizeHex(profile.header ?? "");
  const targetAddress = header.length === 6 ? header.slice(2, 4) : null;

  if (iso9141) {
    await optionalElmCommand(elm, "ATIIA 33");
    await optionalElmCommand(elm, "ATWM 68 6A F1 01 00");
  } else if (kwp2000) {
    if (protocol === "4") {
      await optionalElmCommand(elm, `ATIIA ${targetAddress ?? "33"}`);
    }
    const wakeup = targetAddress
      ? `${spacedHex(header)} 3E`
      : "C1 33 F1 3E";
    await optionalElmCommand(elm, `ATWM ${wakeup}`);
    await optionalElmCommand(elm, "ATSW 96");
  }
}

async function optionalElmCommand(elm: Elm327Client, command: string): Promise<void> {
  try {
    await elm.command(command, { timeoutMs: 1600, quiet: true });
  } catch {}
}

function traceText(text: string, limit = 1200): string {
  const escaped = text
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
  return escaped.length > limit ? `${escaped.slice(0, limit)}…<${escaped.length - limit} chars>` : escaped;
}

function parseElmResponse(command: string, text: string): ElmResult {
  const raw = text.trim();
  const busInitError = /BUS INIT:.*ERROR/i.test(raw);
  const rawLines = raw
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const normalizedCommand = normalizeCommand(command);
  const lines = rawLines.filter((line) => {
    const normalizedLine = normalizeCommand(line);
    if (normalizedLine === normalizedCommand) return false;
    if (/^SEARCHING/i.test(line)) return false;
    if (/^BUS INIT/i.test(line)) return false;
    return true;
  });

  let error: string | undefined;
  const upperRaw = lines.join(" ").toUpperCase();

  if (lines.some((line) => line === "?")) {
    error = "Адаптер не понимает команду";
  } else if (busInitError && lines.length === 0) {
    error = "BUS INIT: ERROR";
  } else {
    for (const token of ERROR_TOKENS) {
      if (upperRaw.includes(token)) {
        error = token === "NO DATA" ? "Нет ответа от ЭБУ" : token;
        break;
      }
    }
  }

  const hex = joinHexLines(lines);
  const hasOk = lines.some((line) => line.toUpperCase() === "OK");
  const isAtCommand = /^AT/i.test(command.trim());

  return {
    command,
    lines,
    hex,
    ok: !error && ((isAtCommand && lines.length > 0) || hex.length > 0 || hasOk),
    error,
    raw: raw.replace(/\r\n|\r|\n/g, " | "),
  };
}

function normalizeCommand(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function joinHexLines(lines: string[]): string {
  const parts: string[] = [];

  for (const original of lines) {
    // Убираем номер строки ELM ("0: 49 02 ..."), но не сам hex-ответ.
    const line = original.trim().replace(/^\d+:\s*/, "");
    if (!line) continue;

    // Номер кадра вида "014" перед многофреймовым ответом.
    if (/^\d{3}$/.test(line)) continue;

    // Пускаем только строки, целиком состоящие из hex-байтов. Иначе
    // служебные ответы вроде "NO DATA" превращаются в псевдо-hex "DA".
    const frame = line.match(/^([0-9A-F]{2}(?:\s*[0-9A-F]{2})*)$/i);
    if (!frame?.[1]) continue;

    let payload = frame[1];
    // Заголовок CAN, если адаптер всё же показал его: "7E8 06 41 05 7B".
    if (/^[0-9A-F]{3}\s+[0-9A-F]{2}\s+/i.test(payload)) {
      payload = payload.replace(/^[0-9A-F]{3}\s+/i, "");
    }

    const hex = normalizeHex(payload);
    if (hex) parts.push(hex);
  }

  return parts.join("");
}

export function spacedHex(hex: string): string {
  const clean = normalizeHex(hex);
  if (clean.length % 2 !== 0) return clean;
  const bytes: string[] = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(clean.slice(i, i + 2));
  return bytes.join(" ");
}

/** Полезная нагрузка ответа, начиная с байта сервиса. */
export function payloadBytes(result: ElmResult): number[] {
  const bytes: number[] = [];
  for (let i = 0; i + 1 < result.hex.length; i += 2) {
    bytes.push(parseInt(result.hex.slice(i, i + 2), 16));
  }
  return bytes;
}
