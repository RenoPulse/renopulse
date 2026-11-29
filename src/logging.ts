import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const MAX_LOG_BYTES = 10_000_000;

export function logDirectory(): string {
  const base = process.env.LOCALAPPDATA ?? process.env.TEMP ?? process.cwd();
  return join(base, "RenoPulse");
}

export function logFilePath(): string {
  return join(logDirectory(), "renopulse.log");
}

export function logToFile(message: string): void {
  try {
    const dir = logDirectory();
    mkdirSync(dir, { recursive: true });
    const file = logFilePath();
    if (existsSync(file) && statSync(file).size > MAX_LOG_BYTES) {
      copyFileSync(file, `${file}.old`);
      writeFileSync(file, "", "utf8");
    }
    appendFileSync(file, `${new Date().toISOString()} ${singleLine(message)}\n`, "utf8");
  } catch {
    // Логирование не должно ронять приложение.
  }
}

export function readLogFile(): string {
  try {
    const file = logFilePath();
    const current = existsSync(file) ? readFileSync(file, "utf8") : "";
    const oldFile = `${file}.old`;
    const previous = existsSync(oldFile) ? readFileSync(oldFile, "utf8") : "";
    if (!previous) return current;
    return `${previous}\n===== renopulse.log, текущая часть =====\n${current}`;
  } catch {
    return "";
  }
}

export function formatError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

function singleLine(value: string): string {
  return value
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
}
