import type { MonitorState, MonitorTest } from "../types";

const CONTINUOUS_TESTS = [
  { key: "misfire", name: "Пропуски зажигания" },
  { key: "fuelSystem", name: "Топливная система" },
  { key: "components", name: "Компоненты" },
] as const;

const SPARK_TESTS = [
  { key: "catalyst", name: "Катализатор" },
  { key: "heatedCatalyst", name: "Подогрев катализатора" },
  { key: "evap", name: "Система EVAP" },
  { key: "secondaryAir", name: "Вторичный воздух" },
  { key: "gpf", name: "Фильтр GPF" },
  { key: "oxygen", name: "Датчик кислорода" },
  { key: "oxygenHeater", name: "Подогрев датчика кислорода" },
  { key: "egr", name: "EGR" },
] as const;

const COMPRESSION_TESTS = [
  { key: "nmhcCatalyst", name: "Катализатор NMHC" },
  { key: "noxAftertreatment", name: "NOx-очистка" },
  { key: "reserved2", name: "Резерв" },
  { key: "boostPressure", name: "Наддув" },
  { key: "reserved4", name: "Резерв" },
  { key: "exhaustSensor", name: "Датчик отработавших газов" },
  { key: "pmFilter", name: "Сажевый фильтр" },
  { key: "egrVvt", name: "EGR/VVT" },
] as const;

function bit(value: number, index: number): boolean {
  return (value & (1 << index)) !== 0;
}

export function decodeMonitorStatus(data: number[]): MonitorState {
  const [a, b, c, d] = data;
  if ([a, b, c, d].some((value) => value === undefined)) {
    return {
      mil: null,
      dtcCount: null,
      compressionIgnition: null,
      readiness: [],
      readAt: Date.now(),
    };
  }

  const compressionIgnition = bit(b as number, 3);
  const readiness: MonitorTest[] = CONTINUOUS_TESTS.map((test, index) => {
    const supported = bit(b as number, index);
    return {
      ...test,
      supported,
      complete: supported ? !bit(b as number, index + 4) : null,
    };
  });

  const nonContinuous = compressionIgnition ? COMPRESSION_TESTS : SPARK_TESTS;
  for (const [index, test] of nonContinuous.entries()) {
    if (test.key.startsWith("reserved")) continue;
    const supported = bit(c as number, index);
    readiness.push({
      ...test,
      supported,
      complete: supported ? !bit(d as number, index) : null,
    });
  }

  return {
    mil: bit(a as number, 7),
    dtcCount: (a as number) & 0x7f,
    compressionIgnition,
    readiness,
    readAt: Date.now(),
  };
}

export function decodeSupportedPids(basePid: number, data: number[]): Set<number> {
  const out = new Set<number>();
  for (let byteIndex = 0; byteIndex < 4; byteIndex++) {
    const value = data[byteIndex];
    if (value === undefined) continue;
    for (let bitIndex = 0; bitIndex < 8; bitIndex++) {
      if ((value & (1 << (7 - bitIndex))) !== 0) {
        out.add(basePid + byteIndex * 8 + bitIndex + 1);
      }
    }
  }
  return out;
}
