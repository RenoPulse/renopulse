import { expect, test } from "bun:test";
import profile from "../../profiles/logan-2-uds.json";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import { Elm327Client } from "../obd/elm327";
import type { Transport } from "../serial/transport";
import type { EcuProfile } from "../types";
import { klineSession } from "./session-test-utils";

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
