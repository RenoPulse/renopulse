import type { LiveData } from "../types";
import { round } from "../util";
import { VehicleKlineSession } from "./session-kline";

const MAX_RECORDING_SAMPLES = 20_000;
const RECORDING_KEYS: (keyof LiveData)[] = [
  "rpm",
  "coolant",
  "speed",
  "voltage",
  "load",
  "throttle",
  "intake",
  "maf",
  "map",
  "fuelPressure",
  "timingAdvance",
  "fuelTrimShort",
  "fuelTrimLong",
  "fuelLevel",
  "runtime",
];

export class VehicleRecording extends VehicleKlineSession {
  protected recordingRows: string[] = [];
  protected recordingActive = false;

  startRecording(): void {
    if (!this.state.connected) throw new Error("Сначала подключитесь к автомобилю");
    const header = [
      "timestamp_iso",
      "timestamp_ms",
      ...RECORDING_KEYS,
      "fan_speed",
      "fan_seconds_left",
      "connected",
    ].join(",");
    this.recordingRows = [header];
    this.recordingActive = true;
    this.state.recording = {
      active: true,
      startedAt: Date.now(),
      samples: 0,
      lastSampleAt: null,
    };
    this.emitState();
    this.log("ok", "Запись параметров в CSV начата");
  }

  stopRecording(reason = "вручную"): number {
    if (!this.recordingActive) return this.state.recording.samples;
    this.recordingActive = false;
    this.state.recording.active = false;
    this.emitState();
    this.log("info", `Запись параметров остановлена (${reason}), точек: ${this.state.recording.samples}`);
    return this.state.recording.samples;
  }

  recordingCsv(): string {
    return this.recordingRows.length ? `${this.recordingRows.join("\r\n")}\r\n` : "";
  }

  protected captureRecordingSample(): void {
    if (!this.recordingActive) return;
    const now = Date.now();
    const values = RECORDING_KEYS.map((key) => {
      const value = this.state.live[key];
      return value === undefined ? "" : String(round(value, 3));
    });
    const row = [
      new Date(now).toISOString(),
      String(now),
      ...values,
      String(this.state.fan.speed),
      String(this.state.fan.secondsLeft),
      this.state.connected ? "1" : "0",
    ].join(",");
    this.recordingRows.push(row);
    this.state.recording.samples++;
    this.state.recording.lastSampleAt = now;

    if (this.state.recording.samples >= MAX_RECORDING_SAMPLES) {
      this.stopRecording("достигнут лимит точек");
      this.log("warn", `Запись остановлена: лимит ${MAX_RECORDING_SAMPLES} точек`);
    }
  }
}
