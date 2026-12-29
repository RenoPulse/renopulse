import profile from "../../profiles/logan-2-uds.json";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import { Elm327Client } from "../obd/elm327";
import type { Transport } from "../serial/transport";
import type { EcuProfile } from "../types";
import { VehicleSession } from "./session";

export function fanSession() {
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

export function dtcSession(responses: Record<string, string>) {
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

export function klineSession(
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
