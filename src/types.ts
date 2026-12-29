export type FanSpeed = 1 | 2;

export interface PortInfo {
  path: string;
  manufacturer?: string;
  friendlyName?: string;
  vendorId?: string;
  productId?: string;
  /** Похоже на USB-адаптер ELM327 / vLinker, а не на системный COM1. */
  likelyAdapter: boolean;
}

export interface LiveData {
  coolant?: number;
  rpm?: number;
  speed?: number;
  intake?: number;
  throttle?: number;
  voltage?: number;
  load?: number;
  fuelTrimShort?: number;
  fuelTrimLong?: number;
  runtime?: number;
  maf?: number;
  map?: number;
  fuelPressure?: number;
  timingAdvance?: number;
  fuelLevel?: number;
}

export type DtcKind = "stored" | "pending" | "permanent";

export interface Dtc {
  code: string;
  raw: string;
  description: string;
  kind: DtcKind;
}

export interface AdapterInfo {
  name: string;
  description?: string;
  voltage: number | null;
  protocol: string;
  protocolCode?: string;
}

export interface FanState {
  speed: 0 | FanSpeed;
  until: number | null;
  total: number;
  secondsLeft: number;
  command: string | null;
  error: string | null;
}

export interface DtcState {
  stored: Dtc[];
  pending: Dtc[];
  permanent: Dtc[];
  readAt: number | null;
  /** false, если ЭБУ отклонил все поддерживаемые способы чтения DTC (03/07/0A и KWP 18). */
  supported?: boolean;
}

export interface AdaptationResetState {
  inProgress: boolean;
  lastAt: number | null;
  lastOk: boolean | null;
  lastMessage: string | null;
}

export interface MonitorTest {
  key: string;
  name: string;
  supported: boolean;
  complete: boolean | null;
}

export interface MonitorState {
  mil: boolean | null;
  dtcCount: number | null;
  compressionIgnition: boolean | null;
  readiness: MonitorTest[];
  readAt: number | null;
}

export interface FreezeFrameState {
  dtc: string | null;
  values: Partial<LiveData>;
  raw: string | null;
  readAt: number | null;
}

export interface RecordingState {
  active: boolean;
  startedAt: number | null;
  samples: number;
  lastSampleAt: number | null;
}

export interface VehicleState {
  connected: boolean;
  connecting: boolean;
  demo: boolean;
  port: string | null;
  baudRate: number | null;
  profileId: string | null;
  adapter: AdapterInfo | null;
  vin: string | null;
  ecu: { name: string; address: string | null } | null;
  live: LiveData;
  dtcs: DtcState;
  monitor: MonitorState;
  freezeFrame: FreezeFrameState;
  recording: RecordingState;
  fan: FanState;
  adaptationReset: AdaptationResetState;
  scanning: boolean;
  error: string | null;
  lastUpdate: number;
}

export type LogLevel = "info" | "ok" | "warn" | "error" | "tx" | "rx";

export interface LogEntry {
  id: number;
  time: number;
  level: LogLevel;
  message: string;
}

export interface ConnectOptions {
  port: string;
  baudRate?: number;
  profileId: string;
  simulator?: boolean;
}

export interface FanStartOptions {
  speed: FanSpeed;
  seconds: number;
}

export type FanAction =
  | {
      /** Renault KWP2000: 30 <id> 00 <cycles> — тест выхода, один цикл ≈ 0.5 с. */
      type: "kwp-output";
      id: string;
      cycles: number;
      refreshMs: number;
    }
  | {
      /** UDS: 31 01 <id> — запуск routine, 31 02 <id> — остановка. */
      type: "uds-routine";
      id: string;
      refreshMs?: number;
    }
  | {
      /** Произвольные команды ELM327. */
      type: "raw";
      on: string;
      off?: string;
      refreshMs?: number;
    }
  | {
      /** Профиль только для диагностики: безопасная команда вентилятора неизвестна. */
      type: "none";
      reason?: string;
    };

export interface AdaptationResetConfig {
  /** Команды KWP2000/UDS в порядке отправки (для Renault Sirius 32: ["11 FF"]). */
  commands: string[];
  /** Что будет сброшено — показывается в интерфейсе и в диалоге подтверждения. */
  description?: string;
  /** Предупреждение о последствиях и необходимости переадаптации. */
  warning?: string;
  /** Пауза между командами, мс (по умолчанию 600). */
  delayMs?: number;
}

export interface EcuProfile {
  id: string;
  name: string;
  vehicle: string;
  ecu: string;
  description?: string;
  /** Номер протокола ELM327: 0 auto, 4 KWP 5-baud, 5 KWP fast, 6 CAN 11/500, 7 CAN 29/500. */
  protocol: string;
  protocolCandidates?: string[];
  header?: string;
  session?: string[];
  probe?: string;
  testerPresent?: string;
  /** Команды чтения VIN в порядке приоритета (по умолчанию 09 02, 1A 90, 1A 91). */
  vinCommands?: string[];
  /** Команды сброса адаптаций. Без этого блока функция в профиле недоступна. */
  adaptationReset?: AdaptationResetConfig;
  fan: {
    low: FanAction;
    high: FanAction;
  };
  /** Команды проверены на реальном автомобиле. */
  verified?: boolean;
  notes?: string[];
}
