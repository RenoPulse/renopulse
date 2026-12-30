import { formatError, logFilePath, logToFile, readLogFile } from "../logging";
import { listSerialPorts } from "../serial/transport";
import type { EcuProfile, FanSpeed, IacSample } from "../types";
import { analyzeIacSamples } from "../vehicle/iac-metrics";
import type { VehicleSession } from "../vehicle/session";
import { buildDiagnosticReport } from "../report";
import { detectProfiles, runHardwareTest } from "../hardware-test";
import { json, readJson } from "./http";
import type { SerialReservation } from "./types";
import { VERSION } from "./version";

function sanitizeIacSamples(input: unknown): IacSample[] {
  if (!Array.isArray(input)) throw new Error("Ожидался массив samples");
  if (input.length < 2) throw new Error("В файле слишком мало точек для анализа");
  if (input.length > 20_000) throw new Error("Слишком большой файл: поддерживается до 20 000 точек");
  const samples: IacSample[] = [];
  for (const row of input) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const time = Number(record.time);
    if (!Number.isFinite(time) || time <= 0) continue;
    const sample: IacSample = {
      time,
      source: record.source === "native" ? "native" : "obd",
    };
    const mutable = sample as unknown as Record<string, number | boolean | string>;
    for (const [key, value] of Object.entries(record)) {
      if (key === "time" || key === "source") continue;
      if (typeof value === "number" && Number.isFinite(value)) mutable[key] = value;
      else if (typeof value === "boolean") mutable[key] = value;
    }
    samples.push(sample);
  }
  if (samples.length < 2) throw new Error("Не найдено корректных точек с timestamp");
  samples.sort((a, b) => a.time - b.time);
  return samples;
}

export async function handleApi(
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
        case "/api/iac/samples.json":
          return json({ ok: true, ...session.iacSamplesJson() });
        case "/api/iac/samples.csv": {
          const csv = session.iacCsv();
          if (!csv) return json({ ok: false, error: "CSV РХХ пока пуст — выполните анализ или тест" }, 404);
          return new Response(csv, {
            headers: {
              "Content-Type": "text/csv; charset=utf-8",
              "Content-Disposition": `attachment; filename=renopulse-iac-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`,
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

      case "/api/iac/analyze-samples": {
        const body = await readJson<{ samples?: unknown; profileId?: string }>(request);
        const samples = sanitizeIacSamples(body.samples);
        const profile = profiles.find((item) => item.id === body.profileId) ?? profiles.find((item) => item.id === session.state.profileId);
        const first = samples[0];
        const last = samples[samples.length - 1];
        if (!first || !last) throw new Error("Не найдено корректных точек с timestamp");
        const analysis = analyzeIacSamples(samples, first.time, Math.max(last.time, first.time + 1), {
          normalDutyMin: profile?.iac?.normalDutyMin,
          normalDutyMax: profile?.iac?.normalDutyMax,
          nominalIdleRpm: profile?.iac?.nominalIdleRpm,
        });
        return json({ ok: true, analysis, samples: samples.length });
      }

      case "/api/iac/analysis/start": {
        const body = await readJson<{ seconds?: number }>(request);
        session.startIacAnalysis({ seconds: body.seconds });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/output-test/start": {
        const body = await readJson<{ cycles?: number; confirm?: boolean }>(request);
        if (body.confirm !== true) throw new Error("Требуется явное подтверждение actuator test РХХ");
        session.startIacOutputTest({ cycles: body.cycles, confirm: true });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/removal-prep/start": {
        const body = await readJson<{ confirm?: boolean }>(request);
        if (body.confirm !== true) throw new Error("Требуется явное подтверждение подготовки РХХ к снятию");
        session.startIacRemovalPrep({ confirm: true });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/install-prep/start": {
        const body = await readJson<{ confirm?: boolean }>(request);
        if (body.confirm !== true) throw new Error("Требуется явное подтверждение возврата штока РХХ");
        session.startIacInstallPrep({ confirm: true });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/target-test/start": {
        const body = await readJson<{ steps?: number; confirm?: boolean }>(request);
        if (body.confirm !== true) throw new Error("Требуется явное подтверждение активного теста РХХ");
        session.startIacTargetTest({ steps: body.steps, confirm: true });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/target-step": {
        const body = await readJson<{ direction?: "increase" | "decrease"; confirm?: boolean }>(request);
        if (body.confirm !== true) throw new Error("Требуется явное подтверждение изменения коррекции холостого хода");
        session.startIacTargetStep({ direction: body.direction, confirm: true });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/adaptation/reset": {
        const body = await readJson<{ confirm?: boolean }>(request);
        if (body.confirm !== true) throw new Error("Требуется явное подтверждение сброса обучения РХХ");
        session.resetIacAdaptation({ confirm: true });
        return json({ ok: true, state: session.state });
      }

      case "/api/iac/cancel":
        session.cancelIacOperation();
        return json({ ok: true, state: session.state });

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
          const timeout = new Promise((resolve) => setTimeout(resolve, 25_000));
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
