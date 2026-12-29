import { Elm327Client } from "../obd/elm327";
import { logToFile } from "../logging";
import type { Transport } from "../serial/transport";
import type {
  AdaptationResetState,
  EcuProfile,
  IacState,
  LogEntry,
  LogLevel,
  VehicleState,
} from "../types";

export const MAX_LOGS = 400;

export function isKlineProtocol(protocol: string): boolean {
  return protocol === "3" || protocol === "4" || protocol === "5";
}

export function initialIacState(configured = false): IacState {
  return {
    configured,
    operation: {
      kind: "none",
      running: false,
      phase: "Готов",
      progress: 0,
      message: "Операция не запущена",
      command: null,
      startedAt: null,
      updatedAt: null,
      finishedAt: null,
      cancelRequested: false,
    },
    live: {
      nativeSupported: null,
      source: "none",
      readAt: null,
      circuit: { updatedAt: null },
    },
    lastAnalysis: null,
    lastAction: null,
    error: null,
  };
}

export function initialState(): VehicleState {
  return {
    connected: false,
    connecting: false,
    demo: false,
    port: null,
    baudRate: null,
    profileId: null,
    adapter: null,
    vin: null,
    ecu: null,
    live: {},
    dtcs: { stored: [], pending: [], permanent: [], readAt: null, supported: true },
    monitor: { mil: null, dtcCount: null, compressionIgnition: null, readiness: [], readAt: null },
    freezeFrame: { dtc: null, values: {}, raw: null, readAt: null },
    recording: { active: false, startedAt: null, samples: 0, lastSampleAt: null },
    fan: { speed: 0, until: null, total: 0, secondsLeft: 0, command: null, error: null },
    adaptationReset: { inProgress: false, lastAt: null, lastOk: null, lastMessage: null },
    iac: initialIacState(),
    scanning: false,
    error: null,
    lastUpdate: Date.now(),
  };
}

export class VehicleSessionCore {
  state: VehicleState = initialState();

  protected profiles: EcuProfile[];
  protected profile: EcuProfile | null = null;
  protected transport: Transport | null = null;
  protected elm: Elm327Client | null = null;
  protected adaptationResetPromise: Promise<AdaptationResetState> | null = null;
  protected iacOperationPromise: Promise<unknown> | null = null;
  protected suspendPolling = false;

  private stateListeners = new Set<(state: VehicleState) => void>();
  private logListeners = new Set<(entry: LogEntry) => void>();
  private logs: LogEntry[] = [];
  private logId = 0;

  constructor(profiles: EcuProfile[]) {
    this.profiles = profiles;
  }

  setProfiles(profiles: EcuProfile[]): void {
    this.profiles = profiles;
  }

  onState(listener: (state: VehicleState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onLog(listener: (entry: LogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  recentLogs(): LogEntry[] {
    return [...this.logs];
  }

  log(level: LogLevel, message: string): void {
    const entry: LogEntry = {
      id: ++this.logId,
      time: Date.now(),
      level,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    for (const listener of this.logListeners) {
      try {
        listener(entry);
      } catch {
        // клиент отключился
      }
    }
  }

  protected emitState(): void {
    this.state.lastUpdate = Date.now();
    for (const listener of this.stateListeners) {
      try {
        listener(this.state);
      } catch {
        // клиент отключился
      }
    }
  }

  protected requireElm(): Elm327Client {
    if (!this.elm?.isOpen) throw new Error("Нет связи с адаптером");
    return this.elm;
  }

  protected createElm(transport: Transport): Elm327Client {
    return new Elm327Client(
      transport,
      (level, message) => this.log(level, message),
      (message) => logToFile(`[elm ${transport.label}] ${message}`),
    );
  }

  protected assertAdaptationResetIdle(): void {
    if (this.adaptationResetPromise || this.state.adaptationReset.inProgress) {
      throw new Error("Идёт сброс адаптаций — дождитесь завершения");
    }
  }

  protected assertIacIdle(): void {
    if (this.iacOperationPromise || this.state.iac?.operation.running) {
      throw new Error("Идёт операция с РХХ — дождитесь завершения или отмените её");
    }
  }
}
