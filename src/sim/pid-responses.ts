import { hexByte } from "../util";
import { dtcBytes, supportedPidMask } from "./data";

export interface SimulatorPidState {
  rpm?: number;
  coolant: number;
  voltage: number;
  storedDtcs: string[];
  permanentDtcs: string[];
}

export function pidResponse(pid: string, state: SimulatorPidState): string[] {
    switch (pid) {
      case "00":
        return [`41 00 ${supportedPidMask(0x00)}`];
      case "20":
        return [`41 20 ${supportedPidMask(0x20)}`];
      case "40":
        return [`41 40 ${supportedPidMask(0x40)}`];
      case "01": {
        const count = Math.min(state.storedDtcs.length, 0x7f);
        const a = (count ? 0x80 : 0) | count;
        return [`41 01 ${hexByte(a)} 07 E5 00`];
      }
      case "03":
        return ["41 03 02 00 00 00"];
      case "04":
        return ["41 04 3C"];
      case "05":
        return [`41 05 ${hexByte(Math.round(state.coolant + 40))}`];
      case "06":
        return ["41 06 80"];
      case "07":
        return ["41 07 80"];
      case "0A":
        return ["41 0A 96"];
      case "0B":
        return ["41 0B 2D"];
      case "0C": {
        const raw = Math.round((state.rpm ?? 0) * 4);
        return [`41 0C ${hexByte(raw >> 8)} ${hexByte(raw & 0xff)}`];
      }
      case "0D":
        return ["41 0D 00"];
      case "0E":
        return ["41 0E 94"];
      case "0F":
        return ["41 0F 3C"];
      case "10":
        return ["41 10 00 00"];
      case "11":
        return ["41 11 40"];
      case "1F":
        return ["41 1F 0B B8"];
      case "21":
        return ["41 21 00 00"];
      case "2F":
        return ["41 2F 8A"];
      case "42":
        return [`41 42 ${hexByte(Math.round((state.voltage * 1000) / 256))} ${hexByte(Math.round(state.voltage * 1000) % 256)}`];
      default:
        return ["NO DATA"];
    }
  }

export function freezePidResponse(pid: string, state: SimulatorPidState): string[] {
    if (pid === "02") {
      const dtc = state.storedDtcs[0] ?? state.permanentDtcs[0];
      return [`42 02 ${dtc ? dtcBytes(dtc) : "00 00"}`];
    }

    switch (pid) {
      case "04":
        return ["42 04 55"];
      case "05":
        return ["42 05 83"];
      case "0B":
        return ["42 0B 31"];
      case "0C":
        return ["42 0C 0D AC"];
      case "0D":
        return ["42 0D 00"];
      case "0E":
        return ["42 0E 94"];
      case "0F":
        return ["42 0F 3E"];
      case "10":
        return ["42 10 01 C2"];
      case "11":
        return ["42 11 4D"];
      case "2F":
        return ["42 2F 8A"];
      case "42":
        return ["42 42 2F C8"];
      default:
        return ["NO DATA"];
    }
  }
