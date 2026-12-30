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

export type IacOperationKind =
  | "none"
  | "analysis"
  | "output-test"
  | "removal-prep"
  | "install-prep"
  | "target-test"
  | "target-step"
  | "adaptation-reset";

export interface IacOperationState {
  kind: IacOperationKind;
  running: boolean;
  phase: string;
  progress: number;
  message: string;
  command: string | null;
  startedAt: number | null;
  updatedAt: number | null;
  finishedAt: number | null;
  cancelRequested: boolean;
}

export interface IacCircuitState {
  present?: boolean;
  memorized?: boolean;
  openCircuit?: boolean;
  shortToGround?: boolean;
  shortToBattery?: boolean;
  updatedAt?: number | null;
}

export interface IacLiveState {
  /** null — поддержка ещё не проверялась на этой машине. */
  nativeSupported: boolean | null;
  source: "native" | "obd" | "none";
  rpm?: number;
  targetRpm?: number;
  deltaRpm?: number;
  duty?: number;
  adaptation?: number;
  integral?: number;
  openSteps?: number;
  closeSteps?: number;
  idleActive?: boolean;
  throttleReleased?: boolean;
  acceleratedIdle?: boolean;
  aftersalesCorrectionRpm?: number;
  injectionMs?: number;
  enrichmentRaw?: number;
  richnessOffsetRaw?: number;
  richnessGainRaw?: number;
  throttlePotentiometerDeg?: number;
  closedThrottleLearnDeg?: number;
  ignitionAdvance?: number;
  canisterPurgeDuty?: number;
  fuelConsumptionLph?: number;
  o2UpstreamMv?: number;
  knockNoiseRaw?: number;
  knockCorrectionMax?: number;
  afterIgnition?: boolean;
  powerSteeringActive?: boolean;
  acRequest?: boolean;
  parkNeutral?: boolean;
  richnessLoopActive?: boolean;
  doubleRichnessLoopActive?: boolean;
  /** Текущий режим по классификатору холостого хода: idle/driving/throttle/inactive/unknown. */
  idleMode?: string;
  readAt?: number | null;
  circuit: IacCircuitState;
}

export interface IacSample {
  time: number;
  source: "native" | "obd";
  rpm?: number;
  targetRpm?: number;
  deltaRpm?: number;
  duty?: number;
  adaptation?: number;
  integral?: number;
  openSteps?: number;
  closeSteps?: number;
  idleActive?: boolean;
  throttleReleased?: boolean;
  acceleratedIdle?: boolean;
  aftersalesCorrectionRpm?: number;
  injectionMs?: number;
  enrichmentRaw?: number;
  richnessOffsetRaw?: number;
  richnessGainRaw?: number;
  throttlePotentiometerDeg?: number;
  closedThrottleLearnDeg?: number;
  ignitionAdvance?: number;
  canisterPurgeDuty?: number;
  fuelConsumptionLph?: number;
  o2UpstreamMv?: number;
  o2DownstreamMv?: number;
  knockNoiseRaw?: number;
  knockCorrectionMax?: number;
  torqueNm?: number;
  afterIgnition?: boolean;
  powerSteeringActive?: boolean;
  acRequest?: boolean;
  parkNeutral?: boolean;
  richnessLoopActive?: boolean;
  doubleRichnessLoopActive?: boolean;
  coolant?: number;
  voltage?: number;
  throttle?: number;
  speed?: number;
  map?: number;
}

export type IacFindingSeverity = "ok" | "info" | "warn" | "critical";

export interface IacFinding {
  severity: IacFindingSeverity;
  title: string;
  text: string;
}

export interface IacAnalysisStats {
  samples: number;
  nativeSamples: number;
  rpmMean?: number;
  targetRpmMean?: number;
  deltaMean?: number;
  deltaAbsMean?: number;
  deltaStd?: number;
  rpmMin?: number;
  rpmMax?: number;
  within25Share?: number;
  within50Share?: number;
  dropCount: number;
  worstDropRpm?: number;
  worstDropAt?: number;
  oscillationCount: number;
  dutyMean?: number;
  dutyMin?: number;
  dutyMax?: number;
  adaptationMean?: number;
  openStepsMean?: number;
  closeStepsMean?: number;
  voltageMean?: number;
  coolantMean?: number;
  injectionMsMean?: number;
  fuelConsumptionLphMean?: number;
  fuelConsumptionLphMax?: number;
  enrichmentRawMean?: number;
  ignitionAdvanceMean?: number;
  canisterPurgeDutyMean?: number;
  canisterPurgeDutyMax?: number;
  o2UpstreamMeanMv?: number;
  o2UpstreamMinMv?: number;
  o2UpstreamMaxMv?: number;
  o2UpstreamSwitchCount?: number;
  acRequestShare?: number;
  powerSteeringActiveShare?: number;
  richnessLoopActiveShare?: number;
  /** Сколько точек реально соответствовало режиму холостого хода. */
  idleValidSamples?: number;
  idleValidShare?: number;
  drivingExcludedSamples?: number;
}

export type IacHypothesisConfidence = "low" | "medium" | "high";

export interface IacHypothesis {
  key: string;
  title: string;
  confidence: IacHypothesisConfidence;
  summary: string;
  evidence: string[];
  recommendations: string[];
}

export interface IacHealthComponent {
  key: string;
  title: string;
  score: number;
  weight: number;
  detail: string;
}

export interface IacHealthScore {
  value: number;
  label: string;
  components: IacHealthComponent[];
}

export interface IacDiagnosticEvent {
  time: number;
  type: "drop" | "load" | "voltage" | "warmup" | "oscillation" | "note";
  severity: IacFindingSeverity;
  title: string;
  text: string;
}

export interface IacLoadResponseEvent {
  time: number;
  source: "ac" | "power-steering" | "accelerated-idle" | "electrical" | "unknown";
  baselineRpm?: number;
  minRpmAfter?: number;
  rpmDip?: number;
  recoveryMs?: number;
  dutyDelta?: number;
  targetDelta?: number;
  voltageMin?: number;
  assessment: "good" | "slow" | "weak" | "unknown";
}

export interface IacLoadResponseSummary {
  events: IacLoadResponseEvent[];
  count: number;
  averageDipRpm?: number;
  averageRecoveryMs?: number;
  weakCount: number;
  slowCount: number;
}

export interface IacPowerQuality {
  lowVoltageShare?: number;
  voltageDropCount: number;
  largestVoltageDrop?: number;
  rpmVoltageCorrelation?: number;
  assessment: "good" | "suspicious" | "bad" | "unknown";
  detail: string;
}

export interface IacWarmupSummary {
  startCoolant?: number;
  endCoolant?: number;
  coolantRise?: number;
  initialTargetRpm?: number;
  finalTargetRpm?: number;
  targetDropRpm?: number;
  coldInstabilityCount: number;
  warmInstabilityCount: number;
  assessment: "normal" | "slow-warmup" | "unstable-cold" | "unstable-warm" | "unknown";
  detail: string;
}

export interface IacAnalysisResult {
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  source: "native" | "obd";
  valid: boolean;
  invalidReason: string | null;
  stats: IacAnalysisStats;
  findings: IacFinding[];
  health?: IacHealthScore;
  hypotheses?: IacHypothesis[];
  recommendations?: string[];
  events?: IacDiagnosticEvent[];
  loadResponse?: IacLoadResponseSummary;
  powerQuality?: IacPowerQuality;
  warmup?: IacWarmupSummary;
}

export interface IacActionResult {
  kind: Exclude<IacOperationKind, "none">;
  startedAt: number;
  finishedAt: number;
  ok: boolean;
  message: string;
  details: string[];
}

export interface IacState {
  configured: boolean;
  operation: IacOperationState;
  live: IacLiveState;
  lastAnalysis: IacAnalysisResult | null;
  lastAction: IacActionResult | null;
  error: string | null;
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
  iac: IacState;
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

export interface IacConfig {
  /** Renault/Siemens KWP2000 native frames 21 AB/21 A9/21 A2/21 A1 доступны. */
  native?: boolean;
  /** ID выхода Vanne RR для сервиса 30 Output Control. */
  outputId?: string;
  /** Число циклов actuator test по умолчанию. */
  outputCycles?: number;
  /** Команды сервисной коррекции целевого холостого хода (3B D1 xx). */
  idleIncrease?: string;
  idleDecrease?: string;
  /** Один шаг коррекции в об/мин по данным DDT. */
  idleStepRpm?: number;
  /** Точечный сброс обучения РХХ (для Sirius/EMS3132: 11 80). */
  adaptationResetCommand?: string;
  /** Ориентировочный нормальный диапазон RCO/заполнения РХХ на прогретом холостом ходу. */
  normalDutyMin?: number;
  normalDutyMax?: number;
  nominalIdleRpm?: number;
}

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
  /** Данные для подробной диагностики РХХ/регулятора холостого хода. */
  iac?: IacConfig;
  fan: {
    low: FanAction;
    high: FanAction;
  };
  /** Команды проверены на реальном автомобиле. */
  verified?: boolean;
  notes?: string[];
}
