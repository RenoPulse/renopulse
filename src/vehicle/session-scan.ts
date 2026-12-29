import {
  configureProtocolForProfile,
  isNegativeResponse,
  probeTimeoutMs,
  profileProbeCandidates,
  spacedHex,
} from "../obd/elm327";
import { normalizeHex } from "../util";
import { VehicleAdaptations } from "./session-adaptations";

export class VehicleScan extends VehicleAdaptations {
  async scanAddresses(): Promise<{ address: string; name: string; answered: boolean }[]> {
    this.assertAdaptationResetIdle();
    this.assertIacIdle();
    const elm = this.requireElm();
    const profile = this.profile;
    if (!profile) throw new Error("Профиль не выбран");
    const header = normalizeHex(profile.header ?? "");
    if (header.length < 6) {
      throw new Error("Поиск ЭБУ доступен только для K-line профилей");
    }

    const source = header.slice(4, 6);
    const protocol = profile.protocol;
    const probes = profileProbeCandidates(profile, protocol);
    const timeoutMs = probeTimeoutMs(protocol);
    const candidates = [
      { address: "10", name: "Injection (0x10)" },
      { address: "7A", name: "Injection Sirius (0x7A)" },
      { address: "26", name: "BMT / кузов (0x26)" },
      { address: "01", name: "ABS (0x01)" },
      { address: "2C", name: "Airbag (0x2C)" },
      { address: "14", name: "Airbag / кузов (0x14)" },
      { address: "28", name: "Кузов (0x28)" },
    ];

    this.state.scanning = true;
    this.emitState();
    const found: { address: string; name: string; answered: boolean }[] = [];
    try {
      for (const candidate of candidates) {
        const candidateHeader = `81${candidate.address}${source}`;
        try {
          // Смена адреса на K-line требует повторной 5-baud инициализации.
          await elm.command("ATPC", { timeoutMs: 3000, quiet: true });
          await elm.command(`ATSP${protocol}`, { timeoutMs: 2000, quiet: true });
          await configureProtocolForProfile(
            elm,
            { ...profile, header: candidateHeader },
            protocol,
          );

          let answered = false;
          for (const probe of probes) {
            const result = await elm.command(probe, { timeoutMs, quiet: true });
            if (result.ok && !isNegativeResponse(result)) {
              answered = true;
              break;
            }
          }
          found.push({ ...candidate, answered });
          this.log(
            answered ? "ok" : "info",
            `Адрес ${candidate.address} (${candidate.name}): ${answered ? "отвечает" : "нет ответа"}`,
          );
        } catch (error) {
          found.push({ ...candidate, answered: false });
          this.log(
            "info",
            `Адрес ${candidate.address} (${candidate.name}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      // Возвращаем адаптер к профилю, с которого начали поиск.
      try {
        await elm.command("ATPC", { timeoutMs: 3000, quiet: true });
        await elm.command(`ATSP${protocol}`, { timeoutMs: 2000, quiet: true });
        await configureProtocolForProfile(elm, profile, protocol);
        // Поиск адресов сбрасывает сессию — возвращаем её для дальнейших команд.
        for (const sessionCommand of profile.session ?? []) {
          await elm.command(sessionCommand, {
            timeoutMs: probeTimeoutMs(protocol),
            quiet: true,
          });
        }
      } catch {
        // Если адаптер не отвечает, состояние подключения уже будет проверено при следующем запросе.
      }
      await elm.command(`ATSH ${spacedHex(header)}`, { timeoutMs: 2000 }).catch(() => undefined);
      this.state.scanning = false;
      this.emitState();
    }

    return found;
  }
}
