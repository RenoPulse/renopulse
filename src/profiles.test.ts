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
  expect(ford.vehicle).toContain("EYPA");
  expect(profile?.protocolCandidates?.[0]).toBe("6");
});

test("verified Sirius profile is tried before generic diagnostic profiles", () => {
  const ids = loadProfiles().map((profile) => profile.id);

  expect(ids.indexOf("renault-kline-sirius32")).toBeLessThan(
    ids.indexOf("logan-1-ems3132"),
  );
  expect(ids.indexOf("renault-kline-sirius32")).toBeLessThan(
    ids.indexOf("ford-tourneo-connect-2007"),
  );
});

test("Renault Logan K7M profile uses EMS3132 physical KWP addressing", () => {
  const profile = loadProfiles().find((item) => item.id === "logan-1-ems3132");

  expect(profile).toBeDefined();
  expect(profile?.vehicle).toContain("Logan");
  expect(profile?.description).toContain("K7M");
  expect(profile?.header).toBe("8110F1");
  expect(profile?.protocolCandidates).toEqual(["5", "4", "0"]);
  expect(profile?.fan.low).toMatchObject({ type: "kwp-output", id: "9F" });
  expect(profile?.fan.high).toMatchObject({ type: "kwp-output", id: "A0" });
});

test("Sirius 32 Logan profile probes 0x7A with 10 A0 and reads VIN via 21 81", () => {
  const profile = loadProfiles().find((item) => item.id === "renault-kline-sirius32");

  expect(profile).toBeDefined();
  expect(profile?.header).toBe("817AF1");
  expect(profile?.protocol).toBe("4");
  expect(profile?.probe).toBe("10 A0");
  expect(profile?.testerPresent).toBe("3E");
  expect(profile?.vinCommands?.[0]).toBe("21 81");
  expect(profile?.fan.low).toMatchObject({ type: "kwp-output", id: "9F" });
  expect(profile?.fan.high).toMatchObject({ type: "kwp-output", id: "A0" });
  expect(profile?.adaptationReset?.commands).toEqual(["11 FF"]);
  expect(profile?.adaptationReset?.description).toContain("адаптац");
});
