import { expect, test } from "bun:test";
import profile from "../../profiles/logan-2-uds.json";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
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

function klineSession(
  ecu: EcuProfile = siriusProfile as EcuProfile,
  respond?: (command: string) => string | undefined,
) {
  const session = new VehicleSession([ecu]);
  const commands: string[] = [];
  let receive: (chunk: string) => void;
  let handler: (command: string) => string | undefined = (command) => {
    if (command.startsWith("AT")) return "OK";
    if (command === "3E") return "7E";
    if (command === "11 FF") return "51 FF";
    return "NO DATA";
  };
  if (respond) {
    const custom = respond;
    handler = (command) => {
      const value = custom(command);
      return value !== undefined ? value : command.startsWith("AT") ? "OK" : "NO DATA";
    };
  }
  const transport: Transport = {
    kind: "simulator",
    label: "kline-test",
    isOpen: true,
    async open() {},
    async close() {},
    onData(callback) { receive = callback; },
    onClose() {},
    async write(text) {
      const command = text.trim();
      commands.push(command);
      const response = handler(command);
      if (response !== undefined) receive(`${response}\r>`);
    },
  };
  session["elm"] = new Elm327Client(transport);
  session["profile"] = ecu;
  session["supportedPids"] = new Set();
  session.state.connected = true;
  session.state.adapter = {
    name: "ELM327 test",
    protocol: "KWP 5BAUD",
    protocolCode: ecu.protocol,
    voltage: 12.4,
  };
  return {
    session,
    commands,
    setHandler(next: (command: string) => string | undefined) { handler = next; },
  };
}

test("adaptation reset refuses without explicit confirmation and sends nothing", async () => {
  const { session, commands } = klineSession();

  await expect(session.resetAdaptations()).rejects.toThrow("подтверждения");
  await expect(session.resetAdaptations({ confirm: false })).rejects.toThrow("подтверждения");

  expect(commands).toEqual([]);
  expect(session.state.adaptationReset.inProgress).toBe(false);
  expect(session.state.adaptationReset.lastAt).toBe(null);
});

test("adaptation reset refuses when profile has no command or car is not connected or fan runs", async () => {
  const noResetProfile: EcuProfile = { ...(profile as EcuProfile), adaptationReset: undefined };
  const noCfg = klineSession(noResetProfile);
  noCfg.session.state.adapter = { ...noCfg.session.state.adapter!, protocolCode: "6" };
  await expect(noCfg.session.resetAdaptations({ confirm: true })).rejects.toThrow("не настроена");
  expect(noCfg.commands).toEqual([]);

  const disconnected = klineSession();
  disconnected.session.state.connected = false;
  await expect(disconnected.session.resetAdaptations({ confirm: true })).rejects.toThrow("подключитесь");
  expect(disconnected.commands).toEqual([]);

  const fanOn = klineSession();
  fanOn.session.state.fan.speed = 1;
  await expect(fanOn.session.resetAdaptations({ confirm: true })).rejects.toThrow("вентилятора");
  expect(fanOn.commands).toEqual([]);
});

test("Sirius adaptation reset sends 11 FF after session check and accepts 51 FF or short 51", async () => {
  for (const reply of ["51 FF", "51"]) {
    const custom = klineSession(siriusProfile as EcuProfile, (command) => {
      if (command === "3E") return "7E";
      if (command === "11 FF") return reply;
      return undefined;
    });

    const result = await custom.session.resetAdaptations({ confirm: true });
    expect(result.lastOk).toBe(true);
    expect(result.inProgress).toBe(false);
    expect(custom.session.state.adaptationReset.lastOk).toBe(true);
    expect(custom.commands.filter((c) => c === "11 FF")).toEqual(["11 FF"]);
    expect(custom.commands[0]).toBe("3E");
    expect(custom.session["suspendPolling"]).toBe(false);
    await custom.session.disconnect();
  }
});

test("adaptation reset rejects negative response and NO DATA without reporting success", async () => {
  const rejected = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return "7E";
    if (command === "11 FF") return "7F 11 22";
    return undefined;
  });
  await expect(rejected.session.resetAdaptations({ confirm: true })).rejects.toThrow("0x22");
  expect(rejected.session.state.adaptationReset.lastOk).toBe(false);
  expect(rejected.session.state.adaptationReset.lastMessage).toContain("0x22");
  expect(rejected.session["suspendPolling"]).toBe(false);

  const silent = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return "7E";
    if (command === "11 FF") return "NO DATA";
    return undefined;
  });
  await expect(silent.session.resetAdaptations({ confirm: true })).rejects.toThrow("Нет подтверждения");
  expect(silent.session.state.adaptationReset.lastOk).toBe(false);
  expect(silent.session["suspendPolling"]).toBe(false);

  const wrongSid = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return "7E";
    if (command === "11 FF") return "50";
    return undefined;
  });
  await expect(wrongSid.session.resetAdaptations({ confirm: true })).rejects.toThrow("ожидался 51");
  expect(wrongSid.session.state.adaptationReset.lastOk).toBe(false);
});

test("adaptation reset restores K-line session if TesterPresent is lost before command", async () => {
  let alive = false;
  const { session, commands } = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return alive ? "7E" : "NO DATA";
    if (command === "10 A0") {
      alive = true;
      return "50";
    }
    if (command === "11 FF") return alive ? "51 FF" : "NO DATA";
    return undefined;
  });
  alive = false;

  const result = await session.resetAdaptations({ confirm: true });
  expect(result.lastOk).toBe(true);
  expect(commands).toContain("ATPC");
  expect(commands).toContain("ATSP4");
  const initIndex = commands.indexOf("10 A0");
  const resetIndex = commands.indexOf("11 FF");
  expect(initIndex).toBeGreaterThan(0);
  expect(resetIndex).toBeGreaterThan(initIndex);
});

test("concurrent resetAdaptations runs 11 FF once and blocks fan, scan and DTC commands", async () => {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { session } = klineSession(siriusProfile as EcuProfile, () => undefined);

  let receive: (chunk: string) => void = () => {};
  const sent: string[] = [];
  const gateTransport: Transport = {
    kind: "simulator",
    label: "gate-test",
    isOpen: true,
    async open() {},
    async close() {},
    onData(handler) { receive = handler; },
    onClose() {},
    async write(text) {
      const command = text.trim();
      sent.push(command);
      if (command.startsWith("AT")) return receive("OK\r>");
      if (command === "3E") return receive("7E\r>");
      if (command === "11 FF") {
        await gate;
        receive("51 FF\r>");
        return;
      }
      return receive("NO DATA\r>");
    },
  };
  session["elm"] = new Elm327Client(gateTransport);

  const first = session.resetAdaptations({ confirm: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(session.state.adaptationReset.inProgress).toBe(true);

  await expect(session.resetAdaptations({ confirm: true })).rejects.toThrow("уже выполняется");
  await expect(session.startFan(1, 10)).rejects.toThrow("сброс адаптаций");
  await expect(session.clearDtcs()).rejects.toThrow("сброс адаптаций");
  await expect(session.scanAddresses()).rejects.toThrow("сброс адаптаций");
  await expect(session.refreshIdentity()).rejects.toThrow("сброс адаптаций");

  release!();
  await first;
  expect(sent.filter((c) => c === "11 FF")).toEqual(["11 FF"]);
  expect(sent.filter((c) => c.startsWith("01 ") || c === "04" || c === "14 FF 00")).toEqual([]);
});

test("parallel session recoveries are mutually exclusive (single ATPC/10 A0 cycle)", async () => {
  let alive = false;
  const { session, commands } = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return alive ? "7E" : "NO DATA";
    if (command === "10 A0") {
      alive = true;
      return "50";
    }
    return undefined;
  });

  const elm = session["elm"]!;
  const results = await Promise.all([
    session["ensureSession"](elm),
    session["ensureSession"](elm),
    session["recoverSession"](),
  ]);

  expect(results).toEqual([true, true, true]);
  expect(commands.filter((c) => c === "ATPC")).toHaveLength(1);
  expect(commands.filter((c) => c === "ATSP4")).toHaveLength(1);
  expect(commands.filter((c) => c === "10 A0")).toHaveLength(1);
  expect(session["sessionRecoveryPromise"]).toBe(null);

  // После завершения блокировка снимается, и новая потеря сессии снова восстанавливается.
  alive = false;
  const again = await session["ensureSession"](elm);
  expect(again).toBe(true);
  expect(commands.filter((c) => c === "ATPC")).toHaveLength(2);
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

test("adaptation reset refuses when engine rpm is above idle threshold on CAN", async () => {
  const canProfile: EcuProfile = {
    ...(profile as EcuProfile),
    adaptationReset: { commands: ["11 FF"] },
  };
  const { session, commands } = klineSession(canProfile, (command) => {
    if (command === "01 0C") return "41 0C 19 00"; // 1600 rpm
    if (command === "11 FF") return "51 FF";
    return undefined;
  });
  session.state.adapter = { name: "test", protocol: "CAN", protocolCode: "6", voltage: 12.5 };
  session["supportedPids"] = new Set([0x0c]);

  await expect(session.resetAdaptations({ confirm: true })).rejects.toThrow("Двигатель работает");
  expect(commands).not.toContain("11 FF");
  expect(session.state.adaptationReset.lastOk).toBe(false);
});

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
