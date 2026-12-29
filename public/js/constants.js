export const STORAGE = {
  port: "renopulse.port",
  profile: "renopulse.profile",
  baud: "renopulse.baud",
  duration: "renopulse.duration",
};

export const LIVE_DEFS = [
  { key: "rpm", name: "Обороты", unit: "об/мин", digits: 0, min: 0, max: 7000 },
  { key: "coolant", name: "Температура ОЖ", unit: "°C", digits: 0, min: 0, max: 120 },
  { key: "speed", name: "Скорость", unit: "км/ч", digits: 0, min: 0, max: 220 },
  { key: "voltage", name: "Напряжение", unit: "В", digits: 1, min: 8, max: 15 },
  { key: "load", name: "Нагрузка", unit: "%", digits: 0, min: 0, max: 100 },
  { key: "throttle", name: "Дроссель", unit: "%", digits: 0, min: 0, max: 100 },
  { key: "intake", name: "Темп. воздуха", unit: "°C", digits: 0, min: -20, max: 80 },
  { key: "maf", name: "Расход воздуха", unit: "г/с", digits: 1, min: 0, max: 120 },
  { key: "map", name: "Давление во впуске", unit: "кПа", digits: 0, min: 0, max: 110 },
  { key: "fuelPressure", name: "Давление топлива", unit: "кПа", digits: 0, min: 0, max: 600 },
  { key: "timingAdvance", name: "Опережение зажигания", unit: "°", digits: 1, min: -20, max: 60 },
  { key: "fuelLevel", name: "Уровень топлива", unit: "%", digits: 0, min: 0, max: 100 },
  { key: "fuelTrimShort", name: "Краткосрочная коррекция", unit: "%", digits: 1, min: -25, max: 25 },
  { key: "fuelTrimLong", name: "Долгосрочная коррекция", unit: "%", digits: 1, min: -25, max: 25 },
  { key: "runtime", name: "Время с запуска", unit: "с", digits: 0, min: 0, max: 600 },
];

export const EMPTY_STATE = {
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
  scanning: false,
  error: null,
  lastUpdate: 0,
};

export const CHART_MAX_SAMPLES = 240;
