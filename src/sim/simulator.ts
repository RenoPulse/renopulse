import type { Transport } from "../serial/transport";
import { hexByte, normalizeHex, sleep } from "../util";
import { asciiBytes, dtcBytes, VIN } from "./data";
import { freezePidResponse, pidResponse } from "./pid-responses";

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
  private engineRunning = false;
  private rpm = 0;
  private targetRpm = 800;
  private iacDuty = 14.5;
  private iacAdaptation = 1.2;
  private iacCorrectionRpm = 0;
  private iacOpenSteps = 18;
  private iacCloseSteps = 12;
  private iacOutputUntil = 0;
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
    if (this.engineRunning) {
      const wave = Math.sin(now / 1700) * 18 + Math.sin(now / 5100) * 10;
      this.rpm = Math.max(620, Math.round(this.targetRpm + wave + (Math.random() - 0.5) * 8));
      this.iacDuty = Math.max(5, Math.min(32, this.iacDuty + (this.targetRpm - this.rpm) * 0.006 + (Math.random() - 0.5) * 0.25));
      this.voltage = this.fan ? 13.7 : 14.1;
    } else {
      this.rpm = 0;
      this.voltage = this.fan ? 12.1 : 12.4;
    }
    if (this.fan) {
      this.coolant = Math.max(68, this.coolant - 0.18);
    } else {
      this.coolant = Math.min(93, this.coolant + 0.03);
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
    if (at === "ATRPENGINEON") {
      this.engineRunning = true;
      this.rpm = this.targetRpm;
      this.voltage = 14.1;
      return this.emit(["OK"]);
    }
    if (at === "ATRPENGINEOFF") {
      this.engineRunning = false;
      this.rpm = 0;
      this.voltage = 12.4;
      return this.emit(["OK"]);
    }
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
      case "1180":
        this.iacAdaptation = 0;
        return this.emit(["51 80"]);
      case "3BD110":
        this.iacCorrectionRpm += 16;
        this.targetRpm += 16;
        this.iacDuty = Math.min(34, this.iacDuty + 1.2);
        return this.emit(["7B D1"]);
      case "3BD120":
        this.iacCorrectionRpm = Math.max(0, this.iacCorrectionRpm - 16);
        this.targetRpm = Math.max(750, this.targetRpm - 16);
        this.iacDuty = Math.max(5, this.iacDuty - 1.2);
        return this.emit(["7B D1"]);
      case "21AB":
        return this.emit([this.iacFrame12()]);
      case "21AA":
        return this.emit([this.iacFrame11()]);
      case "21A9":
        return this.emit([this.iacFrame10()]);
      case "21A2":
        return this.emit(["61 A2 A0 00 C0"]);
      case "21A1":
        return this.emit(["61 A1 " + Array(20).fill("00").join(" ")]);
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

  private pidState() {
    return {
      coolant: this.coolant,
      voltage: this.voltage,
      rpm: this.rpm,
      storedDtcs: this.storedDtcs,
      permanentDtcs: this.permanentDtcs,
    };
  }

  private handlePid(pid: string): void {
    this.emit(pidResponse(pid, this.pidState()));
  }

  private handleFreezePid(pid: string): void {
    this.emit(freezePidResponse(pid, this.pidState()));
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
    const command = hex.slice(4, 6);
    const cycles = parseInt(hex.slice(6, 8), 16);

    if (id === "83") {
      if (command === "00") {
        this.iacOutputUntil = Date.now() + Math.max(1, cycles) * 500;
        this.iacOpenSteps = Math.min(80, this.iacOpenSteps + cycles);
        this.iacCloseSteps = Math.max(0, this.iacCloseSteps - 1);
        return this.emit(["70 83 01"]);
      }
      if (command === "01") {
        return this.emit([Date.now() < this.iacOutputUntil ? "70 83 01" : "70 83 02"]);
      }
      if (command === "11") {
        this.iacOutputUntil = 0;
        return this.emit(["70 83 11"]);
      }
      return this.emit(["7F 30 12"]);
    }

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

  private iacFrame12(): string {
    const rpmRaw = Math.round(this.rpm);
    const targetRaw = Math.round(this.targetRpm);
    const adaptationRaw = Math.round(this.iacAdaptation / 0.392) & 0xff;
    const dutyRaw = Math.round(this.iacDuty / 0.392) & 0xff;
    const correctionRaw = Math.max(0, Math.round(this.iacCorrectionRpm / 16)) & 0xff;
    return [
      "61 AB",
      hexByte(rpmRaw >> 8), hexByte(rpmRaw & 0xff),
      hexByte(targetRaw >> 8), hexByte(targetRaw & 0xff),
      "2E", hexByte(adaptationRaw), hexByte(dutyRaw), hexByte(correctionRaw),
      hexByte(this.iacOpenSteps), hexByte(this.iacCloseSteps),
    ].join(" ");
  }

  private iacFrame11(): string {
    const rpmRaw = Math.round(this.rpm);
    const injectionRaw = Math.round((this.engineRunning ? 3.35 + Math.max(0, this.iacDuty - 12) * 0.025 : 0) / 0.004);
    const ignitionRaw = Math.round((8 + 23.625) / 0.375);
    const purgeWave = Math.sin(Date.now() / 2600);
    const canisterRaw = this.engineRunning && this.coolant > 80 && purgeWave > 0.25 ? Math.round(8 + purgeWave * 10) : 0;
    const consumptionCentiLph = this.engineRunning ? Math.round(82 + Math.max(0, this.iacDuty - 12) * 1.4) : 0;
    return [
      "61 AA",
      hexByte(rpmRaw >> 8), hexByte(rpmRaw & 0xff),
      "53", "80", "80",
      hexByte(injectionRaw >> 8), hexByte(injectionRaw & 0xff),
      hexByte(ignitionRaw), "00", hexByte(canisterRaw), hexByte(consumptionCentiLph >> 8), hexByte(consumptionCentiLph & 0xff),
    ].join(" ");
  }

  private iacFrame10(): string {
    const rpmRaw = Math.round(this.rpm);
    const voltageRaw = Math.round((this.voltage - 8) / 0.032) & 0xff;
    const coolantRaw = Math.round((this.coolant + 40) / 0.625) & 0xff;
    const throttleRaw = 108 + Math.round(Math.sin(Date.now() / 1800) * 1.2);
    const o2UpstreamRaw = this.engineRunning ? Math.round(45 + Math.sin(Date.now() / 700) * 34) : 45;
    const o2DownstreamRaw = this.engineRunning ? Math.round(45 + Math.sin(Date.now() / 2400) * 4) : 45;
    return [
      "61 A9",
      hexByte(rpmRaw >> 8), hexByte(rpmRaw & 0xff),
      hexByte(voltageRaw), "5A", hexByte(throttleRaw), hexByte(coolantRaw), "70",
      hexByte(o2UpstreamRaw), hexByte(o2DownstreamRaw), "00", "2B", "64", "00", "00",
    ].join(" ");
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
