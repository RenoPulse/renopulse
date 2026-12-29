import { Elm327Client } from "../obd/elm327";
import type { Transport } from "../serial/transport";
import { SimulatedTransport } from "../sim/simulator";
import type { EcuProfile } from "../types";
import { formatError, logToFile } from "../logging";
import { applyFormatting, openAndProbe, probeVehicleBus, shortError } from "./shared";
import type {
  ProfileDetectCandidate,
  ProfileDetectOptions,
  ProfileDetectResult,
} from "./types";

export async function detectProfiles(
  options: ProfileDetectOptions,
  profiles: EcuProfile[],
): Promise<ProfileDetectResult> {
  const simulator = Boolean(options.simulator) || options.port === "__sim__";
  const selected = options.profileIds?.length
    ? profiles.filter((p) => options.profileIds!.includes(p.id))
    : profiles.filter((p) => /logan|renault|dacia|k-line|kwp|uds/i.test(`${p.vehicle} ${p.name} ${p.ecu} ${p.description ?? ""}`));
  const candidatesToTest = selected.length ? selected : profiles;

  logToFile(
    `[profile-detect] start port=${options.port} baud=${options.baudRate ?? "auto"} simulator=${simulator} profiles=${candidatesToTest.map((p) => p.id).join(",")}`,
  );

  let transport: Transport | null = null;
  let elm: Elm327Client | null = null;
  let baudRate: number | null = null;
  let adapter: string | null = null;

  try {
    if (simulator) {
      const simulated = new SimulatedTransport();
      await simulated.open();
      transport = simulated;
    } else {
      const opened = await openAndProbe(options.port, options.baudRate);
      if (!opened.ok) {
        return {
          ok: false,
          summary: `Не удалось открыть адаптер: ${opened.attempts.join("; ") || "нет ответа"}`,
          candidates: [],
          recommendedProfileId: null,
          port: options.port,
          baudRate: null,
          adapter: null,
          testedAt: Date.now(),
        };
      }
      transport = opened.transport;
      elm = opened.elm;
      baudRate = opened.baudRate;
    }

    if (!elm && transport) {
      elm = new Elm327Client(
        transport,
        () => {},
        (message) => logToFile(`[profile-detect elm] ${message}`),
      );
    }
    if (!elm) throw new Error("Не удалось создать клиент адаптера");
    const client = elm;

    try {
      const ati = await client.command("ATI", { timeoutMs: 1800, quiet: true });
      adapter = ati.lines[0]?.trim() || null;
    } catch {
      // ignore
    }
    await applyFormatting(client);

    const candidates: ProfileDetectCandidate[] = [];
    for (const profile of candidatesToTest) {
      try {
        const bus = await probeVehicleBus(client, profile);
        if (bus.step.status === "ok") {
          candidates.push({
            profileId: profile.id,
            name: profile.name,
            vehicle: profile.vehicle,
            ecu: profile.ecu,
            status: "ok",
            detail: bus.step.detail,
            protocol: bus.protocol,
          });
          // Проверенный профиль уже дал ответ — не гоняем остальные
          // протоколы и адреса, иначе поиск занимает больше минуты.
          if (profile.verified) break;
        } else {
          candidates.push({
            profileId: profile.id,
            name: profile.name,
            vehicle: profile.vehicle,
            ecu: profile.ecu,
            status: "no-response",
            detail: bus.step.detail,
          });
        }
      } catch (error) {
        candidates.push({
          profileId: profile.id,
          name: profile.name,
          vehicle: profile.vehicle,
          ecu: profile.ecu,
          status: "error",
          detail: shortError(error instanceof Error ? error.message : String(error)),
        });
      }
    }

    const recommended = candidates.find((c) => c.status === "ok") ?? null;
    const okCount = candidates.filter((c) => c.status === "ok").length;
    const summary = recommended
      ? okCount === 1
        ? `Подходит профиль: ${recommended.name}`
        : `Найдено подходящих профилей: ${okCount}. Рекомендуется: ${recommended.name}`
      : "Ни один профиль не получил ответ от ЭБУ. Проверьте зажигание, K-line/CAN и кабель.";

    return {
      ok: Boolean(recommended),
      summary,
      candidates,
      recommendedProfileId: recommended?.profileId ?? null,
      port: options.port,
      baudRate,
      adapter,
      testedAt: Date.now(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logToFile(`[profile-detect] ${formatError(error)}`);
    return {
      ok: false,
      summary: message,
      candidates: [],
      recommendedProfileId: null,
      port: options.port,
      baudRate,
      adapter,
      testedAt: Date.now(),
    };
  } finally {
    try {
      await elm?.close();
    } catch {}
    try {
      if (transport && transport.isOpen) await transport.close();
    } catch {}
    logToFile("[profile-detect] complete");
  }
}
