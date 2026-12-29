import { expect, test } from "bun:test";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import type { EcuProfile } from "../types";
import { dtcSession, klineSession } from "./session-test-utils";

test("Renault KWP DTC fallback tries documented service 18 variants", async () => {
  const { session, commands } = dtcSession({
    "03": "7F 03 11",
    "18 00 FF 00": "7F 18 12",
    "18 02 FF 00": "58 01 01 35 FF",
    "07": "NO DATA",
    "0A": "NO DATA",
    "01 01": "NO DATA",
    "02 02": "NO DATA",
  });

  const dtcs = await session.readDtcs();

  expect(dtcs.stored.map((dtc) => dtc.code)).toEqual(["P0135"]);
  expect(commands.slice(0, 3)).toEqual(["03", "18 00 FF 00", "18 02 FF 00"]);
  expect(commands).not.toContain("18 FF 00 FF");
});

test("negative mode 04 response falls back to Renault KWP clear DTC", async () => {
  const { session, commands } = dtcSession({
    "04": "7F 04 11",
    "14 FF 00": "54 FF 00",
    "01 01": "NO DATA",
  });

  await session.clearDtcs();

  expect(commands.slice(0, 2)).toEqual(["04", "14 FF 00"]);
  expect(session.state.dtcs.stored).toEqual([]);
});

test("readDtcs marks unsupported service instead of reporting no faults", async () => {
  const { session, commands } = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return "7E";
    if (command === "03" || command === "07" || command === "0A") return `7F${command.replace(" ", "")}11`;
    if (command.startsWith("18 ")) return "7F1811";
    return undefined;
  });

  await session.readDtcs();

  expect(session.state.dtcs.supported).toBe(false);
  expect(session.state.dtcs.stored).toEqual([]);
  expect(commands).not.toContain("02 02");
  expect(session.recentLogs().some((entry) => entry.message.includes("не поддерживает стандартное чтение DTC"))).toBe(true);

  const supported = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return "7E";
    if (command === "03") return "43 00";
    return "7F " + command.slice(0, 2) + " 11";
  });
  await supported.session.readDtcs();
  expect(supported.session.state.dtcs.supported).toBe(true);
  expect(supported.session.recentLogs().some((entry) => entry.message === "Коды неисправностей не найдены")).toBe(true);
});
