import { expect, test } from "bun:test";
import type { Transport } from "../serial/transport";
import type { EcuProfile } from "../types";
import { Elm327Client } from "./elm327";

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
