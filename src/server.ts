import { formatError, logFilePath, logToFile } from "./logging";
import { loadProfiles } from "./profiles";
import type { EcuProfile } from "./types";
import { VehicleSession } from "./vehicle/session";
import { handleRequest } from "./server/request";
import type { RunningServer, SerialReservation, StartOptions } from "./server/types";
import { VERSION } from "./server/version";

export type { RunningServer, StartOptions } from "./server/types";
export { logToFile } from "./logging";

export async function startServer(options: StartOptions): Promise<RunningServer> {
  logToFile(
    `===== RenoPulse ${VERSION} запуск pid=${process.pid} platform=${process.platform}/${process.arch} bun=${Bun.version} =====`,
  );
  const profiles: EcuProfile[] = loadProfiles();
  logToFile(`[server] профили: ${profiles.map((profile) => profile.id).join(", ") || "нет"}`);
  const session = new VehicleSession(profiles);
  const serialReservation: SerialReservation = { owner: null };
  const hostname = options.hostname ?? "127.0.0.1";

  session.onLog((entry) => {
    if (entry.level !== "tx" && entry.level !== "rx") {
      logToFile(`[session:${entry.level}] ${entry.message}`);
    }
  });

  let server: Bun.Server<unknown> | null = null;
  let port = options.port;
  let uiSockets = 0;
  let uiWasConnected = false;
  let interfaceCloseTimer: ReturnType<typeof setTimeout> | null = null;

  const interfaceClosed = (): void => {
    if (!uiWasConnected || uiSockets > 0) return;
    if (interfaceCloseTimer) clearTimeout(interfaceCloseTimer);
    interfaceCloseTimer = setTimeout(() => {
      if (uiSockets > 0 || !session.state.fan.speed) return;
      session
        .stopFan("окно интерфейса закрыто")
        .catch((error) => logToFile(`[deadman] ${formatError(error)}`));
    }, 2500);
  };

  for (let attempt = 0; attempt < 20 && !server; attempt++) {
    try {
      server = Bun.serve<{ id: string }>({
        port,
        hostname,
        fetch(request, srv) {
          return handleRequest(request, srv, session, profiles, serialReservation);
        },
        websocket: {
          open(ws) {
            uiSockets++;
            uiWasConnected = true;
            if (interfaceCloseTimer) {
              clearTimeout(interfaceCloseTimer);
              interfaceCloseTimer = null;
            }
            ws.subscribe("state");
            ws.subscribe("log");
            ws.send(
              JSON.stringify({
                type: "hello",
                version: VERSION,
                state: session.state,
                profiles,
                logs: session.recentLogs(),
              }),
            );
          },
          message(ws, message) {
            if (typeof message !== "string") return;
            try {
              const parsed = JSON.parse(message) as { type?: string };
              if (parsed.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
            } catch {
              // ignore
            }
          },
          close(ws) {
            uiSockets = Math.max(0, uiSockets - 1);
            ws.unsubscribe("state");
            ws.unsubscribe("log");
            interfaceClosed();
          },
        },
        error(error) {
          logToFile(`[server] ${error.stack ?? error.message}`);
          return new Response("Internal error", { status: 500 });
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
      if (!/address already in use|EADDRINUSE/i.test(`${message} ${code}`)) {
        logToFile(`[server] ошибка запуска на порту ${port}: ${formatError(error)}`);
        throw error;
      }
      logToFile(`[server] порт ${port} занят, пробую следующий`);
      port++;
    }
  }

  if (!server) {
    throw new Error(`Не удалось занять порт ${options.port}–${options.port + 19}`);
  }

  const running = server;
  session.onState((state) => {
    running.publish("state", JSON.stringify({ type: "state", state }));
  });
  session.onLog((entry) => {
    running.publish("log", JSON.stringify({ type: "log", entry }));
  });

  const url = `http://${hostname}:${port}`;
  logToFile(`[server] доступен на ${url}; файл журнала: ${logFilePath()}`);
  console.log(`RenoPulse ${VERSION} → ${url}`);
  console.log(`Профилей загружено: ${profiles.length}`);
  console.log(`Журнал диагностики: ${logFilePath()}`);

  return { server: running, port, url, session };
}
