import type { EcuProfile } from "../../types";
import { normalizeHex } from "../../util";
import type { Elm327Client } from "./client";
import { spacedHex } from "./response";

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
