import type { LiveData } from "../types";

export interface PidDefinition {
  pid: string;
  key: keyof LiveData;
  name: string;
  unit: string;
  min: number;
  max: number;
  /** bytes — данные после «41 <pid>». */
  decode: (bytes: number[]) => number | undefined;
}

function byte(bytes: number[], index: number): number | undefined {
  return bytes[index];
}

export const PID_DEFINITIONS: PidDefinition[] = [
  {
    pid: "05",
    key: "coolant",
    name: "Температура ОЖ",
    unit: "°C",
    min: -40,
    max: 130,
    decode: (b) => (byte(b, 0) === undefined ? undefined : (b[0] as number) - 40),
  },
  {
    pid: "0C",
    key: "rpm",
    name: "Обороты двигателя",
    unit: "об/мин",
    min: 0,
    max: 7000,
    decode: (b) =>
      b.length < 2 ? undefined : ((b[0] as number) * 256 + (b[1] as number)) / 4,
  },
  {
    pid: "0D",
    key: "speed",
    name: "Скорость",
    unit: "км/ч",
    min: 0,
    max: 255,
    decode: (b) => byte(b, 0),
  },
  {
    pid: "0A",
    key: "fuelPressure",
    name: "Давление топлива",
    unit: "кПа",
    min: 0,
    max: 765,
    decode: (b) => (byte(b, 0) === undefined ? undefined : (b[0] as number) * 3),
  },
  {
    pid: "0B",
    key: "map",
    name: "Давление во впуске",
    unit: "кПа",
    min: 0,
    max: 255,
    decode: (b) => byte(b, 0),
  },
  {
    pid: "0E",
    key: "timingAdvance",
    name: "Опережение зажигания",
    unit: "°",
    min: -64,
    max: 63.5,
    decode: (b) => (byte(b, 0) === undefined ? undefined : (b[0] as number) / 2 - 64),
  },
  {
    pid: "10",
    key: "maf",
    name: "Расход воздуха",
    unit: "г/с",
    min: 0,
    max: 655.35,
    decode: (b) =>
      b.length < 2 ? undefined : ((b[0] as number) * 256 + (b[1] as number)) / 100,
  },
  {
    pid: "11",
    key: "throttle",
    name: "Дроссель",
    unit: "%",
    min: 0,
    max: 100,
    decode: (b) => (byte(b, 0) === undefined ? undefined : ((b[0] as number) * 100) / 255),
  },
  {
    pid: "42",
    key: "voltage",
    name: "Напряжение",
    unit: "В",
    min: 8,
    max: 16,
    decode: (b) =>
      b.length < 2 ? undefined : ((b[0] as number) * 256 + (b[1] as number)) / 1000,
  },
  {
    pid: "04",
    key: "load",
    name: "Нагрузка",
    unit: "%",
    min: 0,
    max: 100,
    decode: (b) => (byte(b, 0) === undefined ? undefined : ((b[0] as number) * 100) / 255),
  },
  {
    pid: "0F",
    key: "intake",
    name: "Температура воздуха",
    unit: "°C",
    min: -40,
    max: 120,
    decode: (b) => (byte(b, 0) === undefined ? undefined : (b[0] as number) - 40),
  },
  {
    pid: "06",
    key: "fuelTrimShort",
    name: "Краткосрочная коррекция",
    unit: "%",
    min: -25,
    max: 25,
    decode: (b) =>
      byte(b, 0) === undefined ? undefined : (((b[0] as number) - 128) * 100) / 128,
  },
  {
    pid: "07",
    key: "fuelTrimLong",
    name: "Долгосрочная коррекция",
    unit: "%",
    min: -25,
    max: 25,
    decode: (b) =>
      byte(b, 0) === undefined ? undefined : (((b[0] as number) - 128) * 100) / 128,
  },
  {
    pid: "1F",
    key: "runtime",
    name: "Время с запуска",
    unit: "с",
    min: 0,
    max: 65535,
    decode: (b) =>
      b.length < 2 ? undefined : (b[0] as number) * 256 + (b[1] as number),
  },
  {
    pid: "2F",
    key: "fuelLevel",
    name: "Уровень топлива",
    unit: "%",
    min: 0,
    max: 100,
    decode: (b) => (byte(b, 0) === undefined ? undefined : ((b[0] as number) * 100) / 255),
  },
];

export function findPid(pid: string): PidDefinition | undefined {
  return PID_DEFINITIONS.find((definition) => definition.pid === pid.toUpperCase());
}
