import { expect, test } from "bun:test";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import type { EcuProfile } from "../types";
import { VehicleSession } from "./session";

test("demo simulator supports Sirius adaptation reset end-to-end", async () => {
  const sirius = siriusProfile as EcuProfile;
  const session = new VehicleSession([sirius]);
  await session.connect({ port: "__sim__", simulator: true, profileId: sirius.id });

  try {
    expect(session.state.connected).toBe(true);
    const result = await session.resetAdaptations({ confirm: true });
    expect(result.lastOk).toBe(true);
    expect(result.lastMessage).toContain("51 FF");
    expect(session.state.adaptationReset.inProgress).toBe(false);
  } finally {
    await session.disconnect();
  }
});
