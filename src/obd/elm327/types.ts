import type { LogLevel } from "../../types";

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

export interface Pending {
  command: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

export type Logger = (level: LogLevel, message: string) => void;
export type TraceLogger = (message: string) => void;

export const RESYNC_WAIT_MS = 300;
