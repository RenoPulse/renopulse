import { expect, test } from "bun:test";
import loganProfile from "../../profiles/logan-1-ems3132.json";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import type { Transport } from "../serial/transport";
import type { EcuProfile } from "../types";
import { configureProtocolForProfile, Elm327Client } from "./elm327";

function fakeTransport(
  responder: (command: string, emit: (chunk: string) => void) => void,
) {
  let receive: (chunk: string) => void = () => {};
  const transport: Transport = {
    kind: "simulator",
    label: "elm-test",
    isOpen: true,
    async open() {},
    async close() {},
    onData(handler) {
      receive = handler;
    },
    onClose() {},
    async write(text) {
      responder(text.trim(), (chunk) => receive(chunk));
    },
  };
  return {
    transport,
    emit(chunk: string) {
      receive(chunk);
    },
  };
}

test("unsolicited prompt before first command does not swallow ATI response", async () => {
  const { transport, emit } = fakeTransport((command, respond) => {
    if (command === "ATI") respond("ELM327 v1.5\r>");
  });
  const elm = new Elm327Client(transport);

  emit("\r\r>");
  const result = await elm.command("ATI", { timeoutMs: 300 });

  expect(result.ok).toBe(true);
  expect(result.lines).toContain("ELM327 v1.5");
});

test("adapter identity timeout does not block ECU initialization", async () => {
  const { transport } = fakeTransport((command, respond) => {
    if (command === "ATI") return;
    if (command === "AT@1") return respond("?\r>");
    if (command === "01 00") return respond("41 00 BE 3E B8 13\r>");
    if (command === "ATDP") return respond("ISO 15765-4 (CAN 11/500)\r>");
    if (command === "ATDPN") return respond("6\r>");
    if (command === "ATRV") return respond("12.4V\r>");
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);
  const profile: EcuProfile = {
    id: "ford-test",
    name: "Ford test",
    vehicle: "Ford",
    ecu: "PCM",
    protocol: "6",
    probe: "01 00",
    fan: {
      low: { type: "none" },
      high: { type: "none" },
    },
  };

  const info = await elm.init(profile);

  expect(info.adapter).toBe("ELM327-совместимый адаптер");
  expect(info.protocolUsed).toBe("6");
  expect(info.protocolCode).toBe("6");
  expect(info.voltage).toBe(12.4);
});

test("ISO 9141 uses init address 33 with a custom message header", async () => {
  const commands: string[] = [];
  const { transport } = fakeTransport((command, respond) => {
    commands.push(command);
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);
  const profile: EcuProfile = {
    ...(loganProfile as EcuProfile),
    protocol: "3",
    header: "686AF1",
  };

  await configureProtocolForProfile(elm, profile, profile.protocol);

  expect(commands).toContain("ATSH 68 6A F1");
  expect(commands.filter((command) => command.startsWith("ATIIA "))).toEqual(["ATIIA 33"]);
});

test("Renault K-line fallback uses the ECU physical init and wakeup address", async () => {
  const commands: string[] = [];
  let protocol = "";
  const { transport } = fakeTransport((command, respond) => {
    commands.push(command);
    if (command === "ATI") return respond("vLinker FS\r>");
    if (command.startsWith("ATSP")) {
      protocol = command.slice(4);
      return respond("OK\r>");
    }
    if (command === "3E 00") {
      return respond(protocol === "4" ? "7E 00\r>" : "NO DATA\r>");
    }
    if (command === "10 A0" || command === "21 80" || command === "01 00") {
      return respond("NO DATA\r>");
    }
    if (command === "ATDP") return respond("ISO 14230-4 (KWP 5BAUD)\r>");
    if (command === "ATDPN") return respond("4\r>");
    if (command === "ATRV") return respond("12.4V\r>");
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);

  const info = await elm.init(loganProfile as EcuProfile);

  expect(info.protocolUsed).toBe("4");
  expect(commands).toContain("ATIIA 10");
  expect(commands).toContain("ATWM 81 10 F1 3E");
  expect(commands).toContain("ATSW 96");
  expect(commands.indexOf("ATIIA 10")).toBeGreaterThan(commands.indexOf("ATSP4"));
});

test("Sirius 32 profile selects KWP 5-baud with 10 A0 on address 0x7A", async () => {
  const commands: string[] = [];
  let protocol = "";
  const { transport } = fakeTransport((command, respond) => {
    commands.push(command);
    if (command === "ATI") return respond("ELM327 v2.3\r>");
    if (command.startsWith("ATSP")) {
      protocol = command.slice(4);
      return respond("OK\r>");
    }
    if (command === "10 A0") return respond(protocol === "4" ? "50 3C\r>" : "NO DATA\r>");
    if (command === "3E 00") return respond(protocol === "4" ? "7F 3E 12\r>" : "NO DATA\r>");
    if (command === "ATDP") return respond("ISO 14230-4 (KWP 5BAUD)\r>");
    if (command === "ATDPN") return respond("4\r>");
    if (command === "ATRV") return respond("12.4V\r>");
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);

  const info = await elm.init(siriusProfile as EcuProfile);

  expect(info.protocolUsed).toBe("4");
  expect(commands).toContain("ATSH 81 7A F1");
  expect(commands).toContain("ATIIA 7A");
  expect(commands.indexOf("10 A0")).toBeGreaterThan(commands.indexOf("ATSP4"));
});

test("negative probe responses do not pass ECU detection", async () => {
  const { transport } = fakeTransport((command, respond) => {
    if (command === "ATI") return respond("ELM327 v2.3\r>");
    if (command.startsWith("ATSP")) return respond("OK\r>");
    if (command === "3E 00") return respond("7F 3E 12\r>");
    if (command === "10 A0") return respond("7F 10 12\r>");
    if (command === "21 80") return respond("7F 21 12\r>");
    if (command === "01 00") return respond("7F 01 11\r>");
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);
  const profile: EcuProfile = {
    id: "negative-test",
    name: "Negative test",
    vehicle: "Test",
    ecu: "Test",
    protocol: "4",
    protocolCandidates: ["4"],
    header: "817AF1",
    probe: "3E 00",
    fan: { low: { type: "none" }, high: { type: "none" } },
  };

  await expect(elm.init(profile)).rejects.toThrow("ЭБУ не отвечает");
});

test("continuous K-line response is parsed as hex bytes", async () => {
  const { transport } = fakeTransport((command, respond) => {
    if (command === "21 81") {
      return respond("618158374C4C535241484837483131323430383D27\r>");
    }
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);

  const result = await elm.command("21 81", { timeoutMs: 200 });

  expect(result.ok).toBe(true);
  expect(result.hex).toBe("618158374C4C535241484837483131323430383D27");
});

test("NO DATA is not converted into fake hex bytes", async () => {
  const { transport } = fakeTransport((command, respond) => {
    if (command === "ATSP4") return respond("OK\r>");
    if (command === "01 00") return respond("NO DATA\r>");
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);

  const result = await elm.command("01 00", { timeoutMs: 200 });

  expect(result.ok).toBe(false);
  expect(result.hex).toBe("");
  expect(result.error).toBe("Нет ответа от ЭБУ");
});

test("BUS INIT ERROR is reported instead of being filtered out", async () => {
  const { transport } = fakeTransport((command, respond) => {
    if (command === "ATSP4") return respond("OK\r>");
    if (command === "3E 00") return respond("BUS INIT: ...ERROR\r>");
    respond("OK\r>");
  });
  const elm = new Elm327Client(transport);

  const result = await elm.command("3E 00", { timeoutMs: 200 });

  expect(result.ok).toBe(false);
  expect(result.error).toBe("BUS INIT: ERROR");
});

test("a fragmented late reply is discarded before the next command is written", async () => {
  let finishLateReply: (() => void) | undefined;
  let promptSent = false;
  const { transport } = fakeTransport((command, respond) => {
    if (command === "ATRV") {
      respond("12.");
      finishLateReply = () => {
        respond("4V\r");
        promptSent = true;
        respond(">");
      };
    } else if (command === "ATSP6") {
      expect(promptSent).toBe(true);
      respond("OK\r>");
    }
  });
  const elm = new Elm327Client(transport);

  await expect(elm.command("ATRV", { timeoutMs: 10 })).rejects.toThrow();
  const next = elm.command("ATSP6", { timeoutMs: 100 });
  // Let the queued command reach the recovery wait before sending the prompt.
  await Bun.sleep(0);
  finishLateReply?.();

  expect((await next).lines).toEqual(["OK"]);
});
