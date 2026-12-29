import { formatError, logFilePath, logToFile, readLogFile } from "./logging";
import { loadProfiles } from "./profiles";
import { listSerialPorts } from "./serial/transport";
import type { EcuProfile, FanSpeed } from "./types";
import { VehicleSession } from "./vehicle/session";
import { buildDiagnosticReport } from "./report";
import { detectProfiles, runHardwareTest } from "./hardware-test";
import indexHtml from "../public/index.html" with { type: "text" };
import appJs from "../public/app.js" with { type: "text" };
import stylesCss from "../public/styles.css" with { type: "text" };
import faviconSvg from "../public/favicon.svg" with { type: "text" };

export interface StartOptions {
  port: number;
  hostname?: string;
}

export interface RunningServer {
  server: Bun.Server<unknown>;
  port: number;
  url: string;
  session: VehicleSession;
}

const VERSION = "1.1.0";
type SerialReservation = { owner: "connect" | "hardware-test" | "profile-detect" | null };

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

function isLocalHostHeader(value: string | null): boolean {
  if (!value) return false;
  const host = value.trim().toLowerCase();
  return (
    host === "localhost" ||
    host.startsWith("localhost:") ||
    host === "127.0.0.1" ||
    host.startsWith("127.0.0.1:") ||
    host === "[::1]" ||
    host.startsWith("[::1]:")
  );
}

function isLocalOrigin(value: string | null): boolean {
  if (!value) return true;
  try {
    const hostname = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
}

async function handleRequest(
  request: Request,
  srv: Bun.Server<unknown>,
  session: VehicleSession,
  profiles: EcuProfile[],
  serialReservation: SerialReservation,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (!isLocalHostHeader(request.headers.get("host")) || !isLocalOrigin(request.headers.get("origin"))) {
    return new Response("Forbidden", { status: 403 });
  }

  if (path === "/ws") {
    const upgraded = srv.upgrade(request, { data: { id: crypto.randomUUID() } });
    return upgraded
      ? (undefined as unknown as Response)
      : new Response("WebSocket upgrade failed", { status: 400 });
  }

  if (path.startsWith("/api/")) {
    return handleApi(request, path, session, profiles, serialReservation);
  }

  const asset = staticAsset(path);
  if (asset) {
    return new Response(asset.body, {
      headers: {
        "Content-Type": asset.type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new Response("Not found", { status: 404 });
}

function staticAsset(path: string): { body: string; type: string } | null {
  switch (path) {
    case "/":
    case "/index.html":
      return { body: indexHtml as unknown as string, type: "text/html; charset=utf-8" };
    case "/app.js":
      return { body: appJs as unknown as string, type: "text/javascript; charset=utf-8" };
    case "/styles.css":
      return { body: stylesCss as unknown as string, type: "text/css; charset=utf-8" };
    case "/favicon.svg":
      return { body: faviconSvg as unknown as string, type: "image/svg+xml" };
    default:
      return null;
  }
}

async function handleApi(
  request: Request,
  path: string,
  session: VehicleSession,
  profiles: EcuProfile[],
  serialReservation: SerialReservation,
): Promise<Response> {
  try {
    if (request.method === "GET") {
      switch (path) {
        case "/api/health":
          return json({ ok: true, version: VERSION, uptime: process.uptime() });
        case "/api/ports":
          return json({ ok: true, ports: await listSerialPorts() });
        case "/api/profiles":
          return json({ ok: true, profiles });
        case "/api/state":
          return json({ ok: true, state: session.state });
        case "/api/logs":
          return json({ ok: true, logs: session.recentLogs() });
        case "/api/loginfo":
          return json({ ok: true, path: logFilePath() });
        case "/api/logfile":
          return new Response(readLogFile(), {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Content-Disposition": "attachment; filename=renopulse.log",
              "Cache-Control": "no-store",
            },
          });
        case "/api/recording.csv": {
          const csv = session.recordingCsv();
          if (!csv) return json({ ok: false, error: "CSV пока пуст — начните запись параметров" }, 404);
          return new Response(csv, {
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": `attachment; filename=renopulse-live-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`,
              "Cache-Control": "no-store",
            },
          });
        }
        case "/api/report":
          return new Response(buildDiagnosticReport(session.state, session.recentLogs()), {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Disposition": `attachment; filename=renopulse-report-${new Date().toISOString().replace(/[:.]/g, "-")}.html`,
              "Cache-Control": "no-store",
            },
          });
      }
      return json({ ok: false, error: "Неизвестный метод API" }, 404);
    }

    if (request.method !== "POST") {
      return json({ ok: false, error: "Метод не поддерживается" }, 405);
    }

    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
    if (!contentType.startsWith("application/json")) {
      return json({ ok: false, error: "POST запросы принимаются только как application/json" }, 415);
    }

    switch (path) {
      case "/api/hardware-test":
      case "/api/profile-detect":
      case "/api/connect": {
        const body = await readJson<{
          port?: string;
          baudRate?: number;
          profileId?: string;
          profileIds?: string[];
          simulator?: boolean;
        }>(request);

        const hardwareTest = path === "/api/hardware-test";
        const profileDetect = path === "/api/profile-detect";
        if (serialReservation.owner) {
          const busyLabel =
            serialReservation.owner === "hardware-test"
              ? "Самопроверка"
              : serialReservation.owner === "profile-detect"
                ? "Подбор профиля"
                : "Подключение";
          throw new Error(`${busyLabel} уже выполняется`);
        }
        if ((hardwareTest || profileDetect) && (session.state.connected || session.state.connecting)) {
          throw new Error("Отключитесь от автомобиля перед проверкой или подбором профиля");
        }

        const simulator = Boolean(body.simulator) || body.port === "__sim__";
        if (!simulator && !body.port) throw new Error("Не выбран COM-порт");
        const port = body.port ?? "__sim__";

        if (profileDetect) {
          serialReservation.owner = "profile-detect";
          try {
            const result = await detectProfiles(
              { port, baudRate: body.baudRate, simulator, profileIds: body.profileIds },
              profiles,
            );
            return json({ ok: true, result });
          } finally {
            serialReservation.owner = null;
          }
        }

        if (!body.profileId) throw new Error("Не выбран профиль ЭБУ");
        const options = {
          port,
          baudRate: body.baudRate,
          profileId: body.profileId,
          simulator,
        };
        serialReservation.owner = hardwareTest ? "hardware-test" : "connect";
        try {
          if (hardwareTest) {
            const result = await runHardwareTest(options, profiles);
            return json({ ok: true, result });
          }
          await session.connect(options);
          return json({ ok: true, state: session.state });
        } finally {
          serialReservation.owner = null;
        }
      }

      case "/api/disconnect":
        await session.disconnect();
        return json({ ok: true, state: session.state });

      case "/api/dtcs/read": {
        const dtcs = await session.readDtcs();
        return json({ ok: true, dtcs, state: session.state });
      }

      case "/api/dtcs/clear":
        await session.clearDtcs();
        return json({ ok: true, state: session.state });

      case "/api/adaptations/reset": {
        const body = await readJson<{ confirm?: boolean }>(request);
        if (body.confirm !== true) {
          throw new Error("Требуется явное подтверждение сброса адаптаций (confirm: true)");
        }
        const result = await session.resetAdaptations({ confirm: true });
        return json({ ok: true, result, state: session.state });
      }

      case "/api/recording/start":
        session.startRecording();
        return json({ ok: true, state: session.state });

      case "/api/recording/stop":
        session.stopRecording("кнопка в интерфейсе");
        return json({ ok: true, state: session.state });

      case "/api/fan/start": {
        const body = await readJson<{ speed?: number; seconds?: number }>(request);
        const speed = Number(body.speed);
        if (speed !== 1 && speed !== 2) throw new Error("Скорость должна быть 1 или 2");
        const seconds = Number(body.seconds ?? 20);
        if (!Number.isFinite(seconds)) throw new Error("Некорректная длительность");
        await session.startFan(speed as FanSpeed, seconds);
        return json({ ok: true, state: session.state });
      }

      case "/api/fan/stop":
        await session.stopFan("кнопка СТОП");
        return json({ ok: true, state: session.state });

      case "/api/fan/ids": {
        const body = await readJson<{ low?: string; high?: string }>(request);
        session.setFanIds({ low: body.low, high: body.high });
        return json({ ok: true });
      }

      case "/api/raw": {
        const body = await readJson<{ command?: string }>(request);
        const result = await session.raw(body.command ?? "");
        return json({
          ok: result.ok,
          command: result.command,
          lines: result.lines,
          hex: result.hex,
          raw: result.raw,
          error: result.error ?? null,
        });
      }

      case "/api/scan": {
        const found = await session.scanAddresses();
        return json({ ok: true, found });
      }

      case "/api/identity":
        await session.refreshIdentity();
        return json({ ok: true, state: session.state });

      case "/api/quit":
        setTimeout(() => {
          const timeout = new Promise((resolve) => setTimeout(resolve, 5000));
          void Promise.race([session.disconnect(), timeout])
            .catch((error) => {
              logToFile(`[quit] ${formatError(error)}`);
            })
            .finally(() => process.exit(0));
        }, 150);
        return json({ ok: true });
    }

    return json({ ok: false, error: "Неизвестный метод API" }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logToFile(`[api ${path}] ${formatError(error)}`);
    return json({ ok: false, error: message }, 400);
  }
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new Error("Некорректный JSON в запросе");
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
