import { existsSync } from "node:fs";
import { join } from "node:path";
import { formatError, logToFile } from "./logging";
import { startServer } from "./server";

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function value(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1] as string;
  const prefixed = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  if (prefixed) return prefixed.slice(name.length + 3);
  return fallback;
}

const port = Number(value("port", "8787"));
const noOpen = flag("no-open") || process.env.RENOPULSE_NO_OPEN === "1";
const simulate = flag("sim");

if (!Number.isFinite(port) || port < 1 || port > 65535) {
  console.error("Некорректный порт");
  process.exit(1);
}

process.on("uncaughtException", (error) => {
  logToFile(`[uncaught] ${formatError(error)}`);
  console.error(error);
});
process.on("unhandledRejection", (reason) => {
  logToFile(`[unhandled] ${formatError(reason)}`);
  console.error(reason);
});

const running = await startServer({ port, hostname: "127.0.0.1" });

if (simulate) {
  try {
    await running.session.connect({
      port: "__sim__",
      profileId: "logan-1-ems3132",
      simulator: true,
    });
    console.log("Демо-режим: подключён виртуальный ЭБУ");
  } catch (error) {
    console.error("Демо-режим не запустился:", error);
  }
}

if (!noOpen) {
  openBrowser(running.url);
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal}: остановка RenoPulse…`);
  logToFile(`[shutdown] ${signal}`);
  try {
    await running.session.disconnect();
  } catch (error) {
    logToFile(`[shutdown] ошибка отключения: ${formatError(error)}`);
  }
  running.server.stop();
  logToFile("[shutdown] завершено");
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

function openBrowser(url: string): void {
  const local = process.env.LOCALAPPDATA ?? "";
  const programFiles = process.env.ProgramFiles ?? "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "";

  const candidates = [
    join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    join(local, "Google", "Chrome", "Application", "chrome.exe"),
    join(local, "Microsoft", "Edge", "Application", "msedge.exe"),
  ].filter((candidate) => candidate && existsSync(candidate));

  const exe = candidates[0] ?? Bun.which("msedge") ?? Bun.which("chrome");
  if (!exe) {
    Bun.spawn(["cmd", "/c", "start", "", url], {
      stdio: ["ignore", "ignore", "ignore"],
    }).unref();
    return;
  }

  const userDataDir = join(local || process.cwd(), "RenoPulse", "browser");
  try {
    Bun.spawn(
      [
        exe,
        `--app=${url}`,
        `--user-data-dir=${userDataDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--window-size=1500,980",
      ],
      { stdio: ["ignore", "ignore", "ignore"] },
    ).unref();
  } catch (error) {
    logToFile(`[browser] ${formatError(error)}`);
    Bun.spawn(["cmd", "/c", "start", "", url], {
      stdio: ["ignore", "ignore", "ignore"],
    }).unref();
  }
}
