import { expect, test } from "bun:test";
import ford from "../profiles/ford-tourneo-connect-2007.json";
import { loadProfiles } from "./profiles";

test("Ford Tourneo Connect profile is embedded as connection-only OBD profile", () => {
  const profiles = loadProfiles();
  const profile = profiles.find((item) => item.id === "ford-tourneo-connect-2007");

  expect(profile).toBeDefined();
  expect(profile?.probe).toBe("01 00");
  expect(profile?.protocolCandidates).toContain("6");
  expect(profile?.protocolCandidates).toContain("0");
  expect(profile?.fan.low.type).toBe("none");
  expect(profile?.fan.high.type).toBe("none");
  expect(ford.vehicle).toContain("Tourneo Connect");
});
