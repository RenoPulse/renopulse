import type { Transport } from "../serial/transport";
import { hexByte, normalizeHex, sleep } from "../util";

const VIN = "VF1LSRA0H12345678";

/**
 * Виртуальный vLinker FS + ЭБУ Renault.
 * Нужен, чтобы проверить интерфейс и сценарии без автомобиля.
 */
export class SimulatedTransport implements Transport {
  readonly kind = "simulator" as const;
  readonly label = "Демо-стенд";

  private opened = false;
  private dataHandler: ((chunk: string) => void) | null = null;
  private closeHandler: ((error?: Error) => void) | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;

  private protocolCode = "6";
  private header = "8110F1";
  private voltage = 12.4;
  private coolant = 88.5;
  private fan: 0 | 1 | 2 = 0;
  private fanUntil = 0;
  private storedDtcs = ["P0420", "P0135"];
  private pendingDtcs: string[] = [];
  private permanentDtcs = ["P0420"];

  get isOpen(): boolean {
    return this.opened;
  }

  onData(handler: (chunk: string) => void): void {
    this.dataHandler = handler;
  }

  onClose(handler: (error?: Error) => void): void {
    this.closeHandler = handler;
  }

  async open(): Promise<void> {
    this.opened = true;
    this.ticker = setInterval(() => this.tick(), 1000);
  }

  async close(): Promise<void> {
    this.opened = false;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  async write(text: string): Promise<void> {
    if (!this.opened) return;
    for (const raw of text.split(/\r|\n/)) {
      const line = raw.trim();
      if (line) void this.handle(line);
    }
  }

  private tick(): void {
    if (!this.opened) return;
    const now = Date.now();
    if (this.fan && now > this.fanUntil) this.fan = 0;
    if (this.fan) {
      this.coolant = Math.max(68, this.coolant - 0.18);
      this.voltage = 12.1;
    } else {
      this.coolant = Math.min(93, this.coolant + 0.03);
      this.voltage = 12.4;
    }
  }

  private emit(lines: string[]): void {
    if (!this.opened) return;
    this.dataHandler?.("\r" + lines.join("\r") + "\r\r>");
  }

  private async handle(raw: string): Promise<void> {
    await sleep(18 + Math.floor(Math.random() * 35));
    const upper = raw.toUpperCase().trim();
    const at = upper.replace(/\s+/g, "");

    if (at.startsWith("AT")) {
      this.handleAt(at);
      return;
    }

    const hex = normalizeHex(upper);
    this.handleObd(hex);
  }

  private handleAt(at: string): void {
    if (at === "ATI") return this.emit(["vLinker FS v2.2.0"]);
    if (at === "AT@1") return this.emit(["vLinker FS"]);
    if (at === "AT@2") return this.emit(["RenoPulse demo"]);
    if (at === "ATZ" || at === "ATWS") return this.emit(["ELM327 v1.5"]);
    if (at === "ATDP") return this.emit([this.protocolText()]);
    if (at === "ATDPN") return this.emit([this.protocolCode]);
    if (at === "ATRV" || at === "ATCV") return this.emit([`${this.voltage.toFixed(1)}V`]);
    if (at === "ATSP0") {
      this.protocolCode = "0";
      return this.emit(["OK"]);
    }
    if (at.startsWith("ATSP")) {
      const code = at.slice(4, 5);
      if (/[0-9A-C]/.test(code)) this.protocolCode = code;
      return this.emit(["OK"]);
    }
    if (at.startsWith("ATSH")) {
      this.header = at.slice(4);
      return this.emit(["OK"]);
    }
    if (at === "ATRTR" || at === "ATRST" || at === "ATPC") return this.emit(["OK"]);
    if (
      /^AT(E0|E1|L0|L1|S0|S1|H0|H1|AT0|AT1|AT2|ST[0-9A-F]{2}|AL|CAF0|CAF1|CFC0|CFC1|TA|KW0|KW1|SW[0-9A-F]{2}|WM[0-9A-F]{2,12}|IIA[0-9A-F]{2}|CRA[0-9A-F]{3,8}|FCSH[0-9A-F]*|FCSD[0-9A-F]*|FCSM[0-9])$/.test(
        at,
      )
    ) {
      return this.emit(["OK"]);
    }
    if (at === "ATIGN") return this.emit(["ON"]);
    if (at === "ATRV") return this.emit([`${this.voltage.toFixed(1)}V`]);
    this.emit(["?"]);
  }

  private protocolText(): string {
    switch (this.protocolCode) {
      case "4":
        return "ISO 14230-4 (KWP 5BAUD)";
      case "5":
        return "ISO 14230-4 (KWP FAST)";
      case "6":
        return "ISO 15765-4 (CAN 11/500)";
      case "7":
        return "ISO 15765-4 (CAN 29/500)";
      default:
        return "AUTO, ISO 15765-4 (CAN 11/500)";
    }
  }

  private handleObd(hex: string): void {
    if (hex.startsWith("01") && hex.length >= 4) {
      return this.handlePid(hex.slice(2, 4));
    }
    if (hex.startsWith("02") && hex.length >= 4) {
      return this.handleFreezePid(hex.slice(2, 4));
    }

    switch (hex) {
      case "03":
        return this.emit([
          this.storedDtcs.length
            ? "43 " + this.storedDtcs.map(dtcBytes).join(" ")
            : "43 00",
        ]);
      case "07":
        return this.emit([
          this.pendingDtcs.length
            ? "47 " + this.pendingDtcs.map(dtcBytes).join(" ")
            : "47 00",
        ]);
      case "0A":
        return this.emit([
          this.permanentDtcs.length
            ? "4A " + this.permanentDtcs.map(dtcBytes).join(" ")
            : "4A 00",
        ]);
      case "04":
        this.storedDtcs = [];
        this.pendingDtcs = [];
        return this.emit(["44"]);
      case "0902":
        return this.emit(this.vinFrames());
      case "0904":
        return this.emit(["49 04 01 33 35 32 37 30 30 30"]);
      case "3E":
      case "3E00":
        return this.emit(["7E 00"]);
      case "10A0":
        return this.emit(["50 A0"]);
      case "1003":
        return this.emit(["50 03"]);
      case "1001":
        return this.emit(["50 01"]);
      case "1A90":
      case "1A91":
        return this.emit(["5A 90 " + asciiBytes(VIN)]);
      case "2180":
        return this.emit(["61 80 " + asciiBytes("S113132000EMS3132")]);
      case "2181":
        return this.emit(["61 81 " + asciiBytes(VIN)]);
      case "11FF":
        return this.emit(["51 FF"]);
      case "18FF00FF":
        return this.emit([
          this.storedDtcs.length
            ? "58 " + hexByte(this.storedDtcs.length) + " " + this.storedDtcs.map((d) => dtcBytes(d) + " FF").join(" ")
            : "58 00",
        ]);
      case "14FF00":
        this.storedDtcs = [];
        return this.emit(["54 FF 00"]);
    }

    if (hex.startsWith("30") && hex.length >= 8) {
      return this.handleKwpOutput(hex);
    }
    if (hex.startsWith("31")) {
      return this.handleRoutine(hex);
    }
    if (hex.startsWith("2F")) {
      return this.emit(["6F " + hex.slice(2)]);
    }

    const service = hex.slice(0, 2) || "00";
    this.emit([`7F ${service} 11`]);
  }

  private handlePid(pid: string): void {
    switch (pid) {
      case "00":
        return this.emit([`41 00 ${supportedPidMask(0x00)}`]);
      case "20":
        return this.emit([`41 20 ${supportedPidMask(0x20)}`]);
      case "40":
        return this.emit([`41 40 ${supportedPidMask(0x40)}`]);
      case "01": {
        const count = Math.min(this.storedDtcs.length, 0x7f);
        const a = (count ? 0x80 : 0) | count;
        return this.emit([`41 01 ${hexByte(a)} 07 E5 00`]);
      }
      case "03":
        return this.emit(["41 03 02 00 00 00"]);
      case "04":
        return this.emit(["41 04 3C"]);
      case "05":
        return this.emit([`41 05 ${hexByte(Math.round(this.coolant + 40))}`]);
      case "06":
        return this.emit(["41 06 80"]);
      case "07":
        return this.emit(["41 07 80"]);
      case "0A":
        return this.emit(["41 0A 96"]);
      case "0B":
        return this.emit(["41 0B 2D"]);
      case "0C":
        return this.emit(["41 0C 00 00"]);
      case "0D":
        return this.emit(["41 0D 00"]);
      case "0E":
        return this.emit(["41 0E 94"]);
      case "0F":
        return this.emit(["41 0F 3C"]);
      case "10":
        return this.emit(["41 10 00 00"]);
      case "11":
        return this.emit(["41 11 40"]);
      case "1F":
        return this.emit(["41 1F 0B B8"]);
      case "21":
        return this.emit(["41 21 00 00"]);
      case "2F":
        return this.emit(["41 2F 8A"]);
      case "42":
        return this.emit([`41 42 ${hexByte(Math.round((this.voltage * 1000) / 256))} ${hexByte(Math.round(this.voltage * 1000) % 256)}`]);
      default:
        return this.emit(["NO DATA"]);
    }
  }

  private handleFreezePid(pid: string): void {
    if (pid === "02") {
      const dtc = this.storedDtcs[0] ?? this.permanentDtcs[0];
      return this.emit([`42 02 ${dtc ? dtcBytes(dtc) : "00 00"}`]);
    }

    switch (pid) {
      case "04":
        return this.emit(["42 04 55"]);
      case "05":
        return this.emit(["42 05 83"]);
      case "0B":
        return this.emit(["42 0B 31"]);
      case "0C":
        return this.emit(["42 0C 0D AC"]);
      case "0D":
        return this.emit(["42 0D 00"]);
      case "0E":
        return this.emit(["42 0E 94"]);
      case "0F":
        return this.emit(["42 0F 3E"]);
      case "10":
        return this.emit(["42 10 01 C2"]);
      case "11":
        return this.emit(["42 11 4D"]);
      case "2F":
        return this.emit(["42 2F 8A"]);
      case "42":
        return this.emit(["42 42 2F C8"]);
      default:
        return this.emit(["NO DATA"]);
    }
  }

  private vinFrames(): string[] {
    const payload = "49 02 01 " + asciiBytes(VIN);
    const bytes = payload.split(" ");
    const frames: string[] = [];
    for (let i = 0; i < bytes.length; i += 8) {
      frames.push(`${frames.length}: ${bytes.slice(i, i + 8).join(" ")}`);
    }
    return frames;
  }

  private handleKwpOutput(hex: string): void {
    const id = hex.slice(2, 4);
    const cycles = parseInt(hex.slice(6, 8), 16);
    if (id !== "9F" && id !== "A0") {
      return this.emit(["7F 30 12"]);
    }
    if (cycles === 0) {
      this.fan = 0;
      this.fanUntil = 0;
    } else {
      this.fan = id === "9F" ? 1 : 2;
      this.fanUntil = Date.now() + Math.max(1, cycles) * 500;
    }
    this.emit([`70 ${id} 00 ${hex.slice(6, 8)}`]);
  }

  private handleRoutine(hex: string): void {
    const sub = hex.slice(2, 4);
    const id = hex.slice(4, 8);
    if (id !== "0203" && id !== "0204") return this.emit(["7F 31 12"]);
    if (sub === "01") {
      this.fan = id === "0203" ? 1 : 2;
      this.fanUntil = Date.now() + 60_000;
      return this.emit([`71 01 ${id}`]);
    }
    if (sub === "02") {
      this.fan = 0;
      this.fanUntil = 0;
      return this.emit([`71 02 ${id}`]);
    }
    this.emit(["7F 31 12"]);
  }
}

function supportedPidMask(basePid: number): string {
  const supported = new Set([
    0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    0x10, 0x11, 0x1f, 0x20, 0x21, 0x2f, 0x40, 0x42,
  ]);
  const bytes = [0, 0, 0, 0];
  for (let pid = basePid + 1; pid <= basePid + 32; pid++) {
    if (!supported.has(pid)) continue;
    const index = pid - basePid - 1;
    const byteIndex = Math.floor(index / 8);
    bytes[byteIndex] = (bytes[byteIndex] as number) | (1 << (7 - (index % 8)));
  }
  return bytes.map(hexByte).join(" ");
}

function asciiBytes(text: string): string {
  return [...text].map((ch) => hexByte(ch.charCodeAt(0))).join(" ");
}

function dtcBytes(code: string): string {
  const letter = code[0] ?? "P";
  const first = parseInt(code[1] ?? "0", 10);
  const type = { P: 0, C: 1, B: 2, U: 3 }[letter as "P" | "C" | "B" | "U"] ?? 0;
  const hi = (type << 6) | (first << 4) | parseInt(code[2] ?? "0", 16);
  const lo = parseInt(code.slice(3, 5), 16);
  return `${hexByte(hi)} ${hexByte(lo)}`;
}
