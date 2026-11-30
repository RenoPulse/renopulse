import { expect, test } from "bun:test";
import profile from "../../profiles/logan-2-uds.json";
import { Elm327Client } from "../obd/elm327";
import type { Transport } from "../serial/transport";
import type { EcuProfile } from "../types";
import { VehicleSession } from "./session";

function fanSession() {
  const ecu = profile as EcuProfile;
  const session = new VehicleSession([ecu]);
  const commands: string[] = [];
  let receive: (chunk: string) => void;
  let reply: (command: string) => string | undefined = (command) => {
    if (command === "01 0C") return "410C0000";
    if (command === "ATRV") return "12.6V";
    if (command === "31 01 7F 31") {
      return "010\r0: 71 01 7F 31 12\r1: 7F 31 12 00 00\r7F 30 12";
    }
    if (command === "31 02 7F 31") return "71 02 7F 31 12";
    throw new Error(`Unexpected command: ${command}`);
  };
  const transport: Transport = {
    kind: "simulator",
    label: "test",
    isOpen: true,
    async open() {},
    async close() {},
    onData(handler) { receive = handler; },
    onClose() {},
    async write(text) {
      const command = text.trim();
      commands.push(command);
      const response = reply(command);
      if (response !== undefined) receive(`${response}\r>`);
    },
  };
  session["elm"] = new Elm327Client(transport);
  session["profile"] = ecu;
  session.state.connected = true;
  session.setFanIds({ low: "7F31" });
  return {
    session,
    commands,
    intercept(command: string, response: () => string | undefined) {
      const previous = reply;
      reply = (sent) => sent === command ? response() : previous(sent);
    },
    respond(response: string) { receive(`${response}\r>`); },
  };
}

test.each([
  ["01 0C", "410C0000"],
  ["ATRV", "12.6V"],
])("STOP while %s is pending cancels activation and releases polling", async (command, response) => {
  const { session, commands, intercept, respond } = fanSession();
  const pending = Promise.withResolvers<void>();
  intercept(command, () => {
    pending.resolve();
    return undefined;
  });

  const start = session.startFan(1, 10);
  await pending.promise;
  await session.stopFan();
  respond(response);

  await expect(start).rejects.toThrow("СТОП");
  expect(commands).toEqual(command === "01 0C" ? ["01 0C"] : ["01 0C", "ATRV"]);
  expect(session.state.fan.speed).toBe(0);
  expect(session["suspendPolling"]).toBe(false);
});

test("STOP from an activation log listener cancels before the command is sent", async () => {
  const { session, commands } = fanSession();
  session.onLog(({ message }) => {
    if (message.startsWith("Запуск вентилятора")) void session.stopFan();
  });
  await expect(session.startFan(1, 10)).rejects.toThrow("СТОП");
  expect(commands).toEqual(["01 0C", "ATRV"]);
});

test("fan start, refresh and stop accept 7F within routine data but reject a matching NRC", async () => {
  const { session, commands, intercept } = fanSession();
  try {
    await session.stopFan();
    intercept("31 01 7F 31", () => "71 01 7F 31 12\r7E8 03 7F 31 22");
    await expect(session.startFan(1, 10)).rejects.toThrow("0x22");
    intercept("31 01 7F 31", () => "010\r0: 71 01 7F 31 12\r1: 7F 31 12 00 00\r7F 30 12");
    await session.startFan(1, 10);
    expect(session.state.fan.speed).toBe(1);

    for (let i = 0; i < 3; i++) await session["refreshFan"]();
    expect(commands).not.toContain("31 02 7F 31");

    intercept("31 01 7F 31", () => "71 01 7F 31 12\r7F3112");
    intercept("31 02 7F 31", () => "7F 31 22");
    for (let i = 0; i < 3; i++) await session["refreshFan"]();
    expect(commands.at(-1)).toBe("31 02 7F 31");
    expect(session.state.fan.speed).toBe(1);
    expect(session.state.fan.error).toContain("0x22");
  } finally {
    intercept("31 02 7F 31", () => "71 02 7F 31 12");
    await session.stopFan();
  }
  expect(session.state.fan.speed).toBe(0);
});

test("connection-only profile rejects fan activation before touching the vehicle", async () => {
  const { session, commands } = fanSession();
  const ecu = profile as EcuProfile;
  session["profile"] = {
    ...ecu,
    fan: {
      low: { type: "none", reason: "тест вентилятора неизвестен" },
      high: { type: "none", reason: "тест вентилятора неизвестен" },
    },
  };

  await expect(session.startFan(1, 10)).rejects.toThrow("тест вентилятора неизвестен");
  expect(commands).toEqual([]);
  expect(session.state.fan.speed).toBe(0);
});

function dtcSession(responses: Record<string, string>) {
  const session = new VehicleSession([profile as EcuProfile]);
  const commands: string[] = [];
  let receive: (chunk: string) => void;
  const transport: Transport = {
    kind: "simulator",
    label: "dtc-test",
    isOpen: true,
    async open() {},
    async close() {},
    onData(handler) { receive = handler; },
    onClose() {},
    async write(text) {
      const command = text.trim();
      commands.push(command);
      receive(`${responses[command] ?? "NO DATA"}\r>`);
    },
  };
  session["elm"] = new Elm327Client(transport);
  session["profile"] = profile as EcuProfile;
  session.state.connected = true;
  return { session, commands };
}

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
