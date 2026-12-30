import type {
  IacAnalysisResult,
  IacAnalysisStats,
  IacDiagnosticEvent,
  IacFinding,
  IacHealthComponent,
  IacHealthScore,
  IacHypothesis,
  IacLoadResponseEvent,
  IacLoadResponseSummary,
  IacPowerQuality,
  IacSample,
  IacWarmupSummary,
} from "../types";
import { round } from "../util";

export interface IacAnalyzeOptions {
  normalDutyMin?: number;
  normalDutyMax?: number;
  nominalIdleRpm?: number;
}

function mean(values: number[]): number | undefined {
  if (!values.length) return undefined;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function std(values: number[], center: number | undefined): number | undefined {
  if (!values.length || center === undefined) return undefined;
  return Math.sqrt(mean(values.map((value) => (value - center) ** 2)) ?? 0);
}

function finite(values: (number | undefined)[]): number[] {
  return values.filter((value): value is number => value !== undefined && Number.isFinite(value));
}

function trueShare(values: (boolean | undefined)[]): number | undefined {
  const valid = values.filter((value): value is boolean => value !== undefined);
  if (!valid.length) return undefined;
  return valid.filter(Boolean).length / valid.length;
}

function severityRank(severity: IacFinding["severity"]): number {
  return severity === "critical" ? 4 : severity === "warn" ? 3 : severity === "info" ? 2 : 1;
}

function roundedStats(stats: IacAnalysisStats): IacAnalysisStats {
  return Object.fromEntries(
    Object.entries(stats).map(([key, value]) => [
      key,
      typeof value === "number" ? round(value, 3) : value,
    ]),
  ) as IacAnalysisStats;
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function deltaOf(sample: IacSample, fallbackTarget: number): number | undefined {
  if (sample.deltaRpm !== undefined && Number.isFinite(sample.deltaRpm)) return sample.deltaRpm;
  if (sample.rpm === undefined || !Number.isFinite(sample.rpm)) return undefined;
  const target = sample.targetRpm ?? fallbackTarget;
  return Number.isFinite(target) ? sample.rpm - target : undefined;
}

function valuesInWindow(
  samples: IacSample[],
  key: keyof IacSample,
  from: number,
  to: number,
): number[] {
  return samples
    .filter((sample) => sample.time >= from && sample.time <= to)
    .map((sample) => sample[key])
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
}

function pearson(xs: number[], ys: number[]): number | undefined {
  if (xs.length < 5 || xs.length !== ys.length) return undefined;
  const xMean = mean(xs);
  const yMean = mean(ys);
  if (xMean === undefined || yMean === undefined) return undefined;
  let numerator = 0;
  let xPower = 0;
  let yPower = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined || y === undefined) return undefined;
    const dx = x - xMean;
    const dy = y - yMean;
    numerator += dx * dy;
    xPower += dx * dx;
    yPower += dy * dy;
  }
  const denominator = Math.sqrt(xPower * yPower);
  return denominator > 0 ? numerator / denominator : undefined;
}

function fmt(value: number | undefined, digits = 0, unit = ""): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return `${round(value, digits)}${unit}`;
}

function activeLoadSource(sample: IacSample): IacLoadResponseEvent["source"] | null {
  if (sample.acRequest === true) return "ac";
  if (sample.powerSteeringActive === true) return "power-steering";
  if (sample.acceleratedIdle === true) return "accelerated-idle";
  return null;
}

function loadSourceTitle(source: IacLoadResponseEvent["source"]): string {
  switch (source) {
    case "ac": return "кондиционер";
    case "power-steering": return "нагрузка руля";
    case "accelerated-idle": return "запрос ускоренного ХХ";
    case "electrical": return "электрическая нагрузка";
    default: return "нагрузка";
  }
}

function buildLoadEvent(
  samples: IacSample[],
  time: number,
  source: IacLoadResponseEvent["source"],
): IacLoadResponseEvent {
  const beforeRpm = valuesInWindow(samples, "rpm", time - 2200, time - 200);
  const afterRpm = valuesInWindow(samples, "rpm", time + 400, time + 5000);
  const beforeDuty = mean(valuesInWindow(samples, "duty", time - 2200, time - 200));
  const afterDuty = mean(valuesInWindow(samples, "duty", time + 1800, time + 5200));
  const beforeTarget = mean(valuesInWindow(samples, "targetRpm", time - 2200, time - 200));
  const afterTarget = mean(valuesInWindow(samples, "targetRpm", time + 400, time + 5000));
  const baselineRpm = mean(beforeRpm);
  const minRpmAfter = afterRpm.length ? Math.min(...afterRpm) : undefined;
  const rpmDip = baselineRpm !== undefined && minRpmAfter !== undefined
    ? Math.max(0, baselineRpm - minRpmAfter)
    : undefined;
  let recoveryMs: number | undefined;
  if (baselineRpm !== undefined && minRpmAfter !== undefined) {
    const minSample = samples.find((sample) =>
      sample.time >= time + 400 && sample.time <= time + 5000 && sample.rpm === minRpmAfter,
    );
    const recoveryFloor = Math.max(baselineRpm - 35, (beforeTarget ?? baselineRpm) - 35);
    const recovered = samples.find((sample) =>
      sample.time >= (minSample?.time ?? time) &&
      sample.time <= time + 7000 &&
      sample.rpm !== undefined &&
      sample.rpm >= recoveryFloor,
    );
    if (recovered && minSample) recoveryMs = Math.max(0, recovered.time - minSample.time);
  }
  let assessment: IacLoadResponseEvent["assessment"] = "unknown";
  if (baselineRpm !== undefined && minRpmAfter !== undefined) {
    if ((rpmDip ?? 0) >= 90 || minRpmAfter < 600) assessment = "weak";
    else if (recoveryMs === undefined || recoveryMs > 3500) assessment = "slow";
    else if ((rpmDip ?? 0) <= 45 && recoveryMs <= 2500) assessment = "good";
    else assessment = "slow";
  }
  return {
    time,
    source,
    baselineRpm,
    minRpmAfter,
    rpmDip,
    recoveryMs,
    dutyDelta: beforeDuty !== undefined && afterDuty !== undefined ? afterDuty - beforeDuty : undefined,
    targetDelta: beforeTarget !== undefined && afterTarget !== undefined ? afterTarget - beforeTarget : undefined,
    voltageMin: (() => {
      const voltage = valuesInWindow(samples, "voltage", time, time + 5000);
      return voltage.length ? Math.min(...voltage) : undefined;
    })(),
    assessment,
  };
}

interface VoltageDip {
  time: number;
  drop: number;
  min: number;
}

function detectVoltageDips(samples: IacSample[]): VoltageDip[] {
  const dips: VoltageDip[] = [];
  let reference: number | undefined;
  let inDip = false;
  let dipStart = 0;
  let dipMin = Infinity;
  for (const sample of samples) {
    const voltage = sample.voltage;
    if (voltage === undefined || !Number.isFinite(voltage)) continue;
    if (!inDip) {
      reference = reference === undefined ? voltage : Math.max(reference * 0.8 + voltage * 0.2, voltage - 0.05);
      if (reference - voltage >= 0.45) {
        inDip = true;
        dipStart = sample.time;
        dipMin = voltage;
      }
      continue;
    }
    dipMin = Math.min(dipMin, voltage);
    const recovered = reference !== undefined && voltage >= reference - 0.2;
    if (recovered || sample.time - dipStart > 5000) {
      if (reference !== undefined && reference - dipMin >= 0.45) {
        dips.push({ time: dipStart, drop: reference - dipMin, min: dipMin });
      }
      inDip = false;
      reference = voltage;
      dipMin = Infinity;
    }
  }
  const last = samples[samples.length - 1];
  if (inDip && reference !== undefined && last && reference - dipMin >= 0.45) {
    dips.push({ time: dipStart, drop: reference - dipMin, min: dipMin });
  }
  return dips;
}

function analyzeLoadResponse(samples: IacSample[]): IacLoadResponseSummary {
  const events: IacLoadResponseEvent[] = [];
  let previousActive = false;
  let lastExplicitEventAt = -Infinity;
  for (const sample of samples) {
    const source = activeLoadSource(sample);
    const active = source !== null;
    if (active && !previousActive && source && sample.time - lastExplicitEventAt > 5000) {
      const event = buildLoadEvent(samples, sample.time, source);
      events.push(event);
      lastExplicitEventAt = sample.time;
    }
    previousActive = active;
  }
  for (const dip of detectVoltageDips(samples)) {
    if (events.some((event) => Math.abs(event.time - dip.time) < 4500)) continue;
    const event = buildLoadEvent(samples, dip.time, "electrical");
    if ((event.rpmDip ?? 0) >= 30 || event.assessment !== "unknown") events.push(event);
  }
  events.sort((a, b) => a.time - b.time);
  const dips = finite(events.map((event) => event.rpmDip));
  const recoveries = finite(events.map((event) => event.recoveryMs));
  return {
    events,
    count: events.length,
    averageDipRpm: mean(dips),
    averageRecoveryMs: mean(recoveries),
    weakCount: events.filter((event) => event.assessment === "weak").length,
    slowCount: events.filter((event) => event.assessment === "slow").length,
  };
}

function analyzePowerQuality(samples: IacSample[]): IacPowerQuality {
  const voltages = finite(samples.map((sample) => sample.voltage));
  const dips = detectVoltageDips(samples);
  if (voltages.length < 6) {
    return {
      voltageDropCount: dips.length,
      largestVoltageDrop: dips.length ? Math.max(...dips.map((dip) => dip.drop)) : undefined,
      assessment: "unknown",
      detail: "Недостаточно данных напряжения для оценки питания.",
    };
  }
  const low = voltages.filter((value) => value < 13.2).length / voltages.length;
  const pairs = samples
    .map((sample) => {
      const delta = deltaOf(sample, 750);
      return sample.voltage === undefined || delta === undefined ? null : { voltage: sample.voltage, delta };
    })
    .filter((pair): pair is { voltage: number; delta: number } => pair !== null);
  const correlation = pearson(pairs.map((pair) => pair.voltage), pairs.map((pair) => pair.delta));
  const largest = dips.length ? Math.max(...dips.map((dip) => dip.drop)) : undefined;
  let assessment: IacPowerQuality["assessment"] = "good";
  if (low > 0.2 || ((correlation ?? 0) > 0.45 && dips.length > 0) || (largest ?? 0) > 1.2) {
    assessment = "bad";
  } else if (low > 0.05 || (correlation ?? 0) > 0.25 || dips.length >= 2 || (largest ?? 0) > 0.7) {
    assessment = "suspicious";
  }
  const detailParts = [
    `напряжение ниже 13,2 В в ${round(low * 100, 0)}% точек`,
    `просадок ≥0,45 В: ${dips.length}`,
  ];
  if (correlation !== undefined) detailParts.push(`связь ошибки оборотов с напряжением r=${round(correlation, 2)}`);
  return {
    lowVoltageShare: low,
    voltageDropCount: dips.length,
    largestVoltageDrop: largest,
    rpmVoltageCorrelation: correlation,
    assessment,
    detail: detailParts.join("; "),
  };
}

function analyzeWarmup(samples: IacSample[], durationMs: number): IacWarmupSummary {
  const coolant = finite(samples.map((sample) => sample.coolant));
  const firstSample = samples[0];
  const lastSample = samples[samples.length - 1];
  if (!firstSample || !lastSample || coolant.length < 4) {
    return {
      coldInstabilityCount: 0,
      warmInstabilityCount: 0,
      assessment: "unknown",
      detail: "Недостаточно данных температуры для оценки прогрева.",
    };
  }
  const start = firstSample.time;
  const end = lastSample.time;
  const startCoolant = mean(valuesInWindow(samples, "coolant", start, start + 5000));
  const endCoolant = mean(valuesInWindow(samples, "coolant", Math.max(start, end - 5000), end));
  const initialTarget = mean(valuesInWindow(samples, "targetRpm", start, start + 5000));
  const finalTarget = mean(valuesInWindow(samples, "targetRpm", Math.max(start, end - 5000), end));
  let coldInstability = 0;
  let warmInstability = 0;
  for (const sample of samples) {
    const delta = deltaOf(sample, finalTarget ?? initialTarget ?? 750);
    if (delta === undefined || Math.abs(delta) <= 50) continue;
    if ((sample.coolant ?? startCoolant ?? 0) < 70) coldInstability++;
    if ((sample.coolant ?? endCoolant ?? 100) >= 80) warmInstability++;
  }
  const coolantRise = startCoolant !== undefined && endCoolant !== undefined ? endCoolant - startCoolant : undefined;
  const targetDrop = initialTarget !== undefined && finalTarget !== undefined ? initialTarget - finalTarget : undefined;
  let assessment: IacWarmupSummary["assessment"] = "unknown";
  let detail = "Запись слишком короткая или не содержит выраженного участка прогрева.";
  if (warmInstability >= 2) {
    assessment = "unstable-warm";
    detail = "После прогрева остаются значимые отклонения от цели — это уже не нормальное поведение холодного пуска.";
  } else if ((startCoolant ?? 100) < 60 && coldInstability >= 3) {
    assessment = "unstable-cold";
    detail = "На холодную есть заметная нестабильность ХХ; сравните её с поведением после прогрева.";
  } else if (durationMs > 90_000 && coolantRise !== undefined && coolantRise < 5) {
    assessment = "slow-warmup";
    detail = "Температура почти не растёт за длительную запись — проверьте термостат или датчик температуры.";
  } else if ((coolantRise ?? 0) >= 8 || (targetDrop ?? 0) >= 50) {
    assessment = "normal";
    detail = "Видна нормальная динамика прогрева: температура растёт и/или целевые обороты снижаются.";
  }
  return {
    startCoolant,
    endCoolant,
    coolantRise,
    initialTargetRpm: initialTarget,
    finalTargetRpm: finalTarget,
    targetDropRpm: targetDrop,
    coldInstabilityCount: coldInstability,
    warmInstabilityCount: warmInstability,
    assessment,
    detail,
  };
}

function buildHealthScore(
  stats: IacAnalysisStats,
  power: IacPowerQuality,
  load: IacLoadResponseSummary,
  normalDutyMin: number,
  normalDutyMax: number,
): IacHealthScore {
  const components: IacHealthComponent[] = [];
  const add = (key: string, title: string, score: number | undefined, weight: number, detail: string) => {
    if (score === undefined || !Number.isFinite(score)) return;
    components.push({ key, title, score: round(clampValue(score, 0, 100), 0), weight, detail });
  };
  add(
    "stability",
    "Стабильность оборотов",
    stats.within25Share === undefined ? undefined : stats.within25Share * 100,
    35,
    `${fmt((stats.within25Share ?? 0) * 100, 0, "%")} точек в коридоре ±25 об/мин`,
  );
  add(
    "drops",
    "Отсутствие провалов",
    100 - stats.dropCount * 25 - Math.max(0, 620 - (stats.worstDropRpm ?? 800)) / 8,
    20,
    `провалов: ${stats.dropCount}, худший: ${fmt(stats.worstDropRpm, 0, " об/мин")}`,
  );
  if (stats.dutyMean !== undefined) {
    const center = (normalDutyMin + normalDutyMax) / 2;
    const halfSpan = Math.max(1, (normalDutyMax - normalDutyMin) / 2);
    const inside = stats.dutyMean >= normalDutyMin && stats.dutyMean <= normalDutyMax;
    const score = inside
      ? 100 - Math.abs(stats.dutyMean - center) / halfSpan * 10
      : 78 - Math.min(Math.abs(stats.dutyMean - center) - halfSpan, 20) * 3.5;
    add("duty", "Рабочая зона РХХ", score, 15, `средний RCO ${fmt(stats.dutyMean, 1, "%")}, ориентир ${normalDutyMin}–${normalDutyMax}%`);
  }
  if (stats.adaptationMean !== undefined) {
    add(
      "adaptation",
      "Обученное смещение",
      100 - Math.abs(stats.adaptationMean) * 12,
      15,
      `средняя адаптация ${fmt(stats.adaptationMean, 1, "%")}`,
    );
  }
  if (power.assessment !== "unknown") {
    add(
      "power",
      "Питание и генератор",
      power.assessment === "good" ? 92 : power.assessment === "suspicious" ? 62 : 25,
      10,
      power.detail,
    );
  }
  if (stats.richnessLoopActiveShare !== undefined || stats.o2UpstreamSwitchCount !== undefined) {
    let mixtureScore = stats.richnessLoopActiveShare === undefined ? 65 : stats.richnessLoopActiveShare * 100;
    if ((stats.o2UpstreamMinMv ?? 0) !== 0 && (stats.o2UpstreamMaxMv ?? 1000) - (stats.o2UpstreamMinMv ?? 0) < 150) mixtureScore -= 25;
    if ((stats.o2UpstreamSwitchCount ?? 1) === 0) mixtureScore -= 20;
    add("mixture", "Контекст смеси", mixtureScore, 5, `closed loop ${fmt((stats.richnessLoopActiveShare ?? 0) * 100, 0, "%")}, переключений лямбды: ${stats.o2UpstreamSwitchCount ?? "—"}`);
  }
  if (load.count > 0) {
    add(
      "load",
      "Реакция на нагрузку",
      100 - load.weakCount * 35 - load.slowCount * 15,
      15,
      `событий: ${load.count}, слабых: ${load.weakCount}, медленных: ${load.slowCount}`,
    );
  }
  const totalWeight = components.reduce((sum, component) => sum + component.weight, 0);
  const value = totalWeight
    ? round(components.reduce((sum, component) => sum + component.score * component.weight, 0) / totalWeight, 0)
    : 0;
  const label = value >= 85 ? "отличное состояние" : value >= 70 ? "норма" : value >= 50 ? "требуется наблюдение" : "выраженная проблема";
  return { value, label, components };
}

function confidenceFromPoints(points: number): IacHypothesis["confidence"] {
  return points >= 4 ? "high" : points >= 2 ? "medium" : "low";
}

function buildHypotheses(
  stats: IacAnalysisStats,
  power: IacPowerQuality,
  load: IacLoadResponseSummary,
  warmup: IacWarmupSummary,
  normalDutyMin: number,
  normalDutyMax: number,
): IacHypothesis[] {
  const hypotheses: IacHypothesis[] = [];
  const push = (
    key: string,
    title: string,
    points: number,
    summary: string,
    evidence: string[],
    recommendations: string[],
  ) => {
    if (!evidence.length) return;
    hypotheses.push({ key, title, confidence: confidenceFromPoints(points), summary, evidence, recommendations });
  };

  const vacuumEvidence: string[] = [];
  let vacuumPoints = 0;
  if ((stats.deltaMean ?? 0) > 35) {
    vacuumPoints += 2;
    vacuumEvidence.push(`обороты в среднем выше цели на ${fmt(stats.deltaMean, 0, " об/мин")}`);
  }
  if (stats.dutyMean !== undefined && stats.dutyMean < normalDutyMin) {
    vacuumPoints += 2;
    vacuumEvidence.push(`RCO снижен до ${fmt(stats.dutyMean, 1, "%")} при ориентире ${normalDutyMin}–${normalDutyMax}%`);
  }
  if ((stats.adaptationMean ?? 0) <= -4) {
    vacuumPoints += 2;
    vacuumEvidence.push(`адаптация смещена в закрытие: ${fmt(stats.adaptationMean, 1, "%")}`);
  }
  if ((stats.oscillationCount ?? 0) >= 3) {
    vacuumPoints += 1;
    vacuumEvidence.push(`есть ${stats.oscillationCount} циклов колебаний вокруг цели`);
  }
  if ((stats.injectionMsMean ?? 0) > 4.2) {
    vacuumPoints += 1;
    vacuumEvidence.push(`время впрыска повышено: ${fmt(stats.injectionMsMean, 2, " мс")}`);
  }
  push(
    "vacuum-leak",
    "Вероятен подсос неучтённого воздуха",
    vacuumPoints,
    "ЭБУ закрывает регулятор или не может снизить обороты до цели — типичная картина лишнего воздуха после дросселя.",
    vacuumEvidence,
    [
      "Проверьте шланги вакуумного усилителя, вентиляции картера, адсорбера и резиновые заглушки впуска.",
      "Осмотрите уплотнение дросселя и впускного коллектора; дым-тест предпочтительнее опасных аэрозольных проверок.",
      "Проверьте базовый упор дросселя: он не должен быть открыт вручную для маскировки проблемы.",
    ],
  );

  const dirtyEvidence: string[] = [];
  let dirtyPoints = 0;
  if (stats.dutyMean !== undefined && stats.dutyMean > normalDutyMax) {
    dirtyPoints += stats.dutyMean > normalDutyMax + 5 ? 3 : 2;
    dirtyEvidence.push(`RCO выше ожидаемого: ${fmt(stats.dutyMean, 1, "%")}`);
  }
  if ((stats.adaptationMean ?? 0) >= 4) {
    dirtyPoints += 2;
    dirtyEvidence.push(`адаптация смещена в открытие: ${fmt(stats.adaptationMean, 1, "%")}`);
  }
  if ((stats.deltaMean ?? 0) < -35) {
    dirtyPoints += 2;
    dirtyEvidence.push(`обороты ниже цели на ${fmt(Math.abs(stats.deltaMean ?? 0), 0, " об/мин")}`);
  }
  if ((stats.dropCount ?? 0) > 0) {
    dirtyPoints += 1;
    dirtyEvidence.push(`зафиксировано провалов: ${stats.dropCount}`);
  }
  push(
    "dirty-iac-throttle",
    "Загрязнение или подклинивание канала РХХ/дросселя",
    dirtyPoints,
    "Регулятор вынужден работать у края диапазона, чтобы компенсировать недостаток воздуха или повышенное сопротивление механики.",
    dirtyEvidence,
    [
      "Снимите и осмотрите канал холостого хода, посадочное место РХХ и зону упора дросселя.",
      "После чистки выполните точечный сброс обучения РХХ и полное переобучение на прогретом двигателе.",
      "Если шток движется рывками или actuator test даёт ошибку цепи, проверьте сам клапан и разъём.",
    ],
  );

  const powerEvidence: string[] = [];
  let powerPoints = 0;
  if (power.assessment === "bad") powerPoints += 4;
  else if (power.assessment === "suspicious") powerPoints += 2;
  if ((power.lowVoltageShare ?? 0) > 0.05) powerEvidence.push(`напряжение ниже 13,2 В в ${fmt((power.lowVoltageShare ?? 0) * 100, 0, "%")} точек`);
  if (power.voltageDropCount > 0) powerEvidence.push(`просадок напряжения: ${power.voltageDropCount}, максимум ${fmt(power.largestVoltageDrop, 2, " В")}`);
  if ((power.rpmVoltageCorrelation ?? 0) > 0.25) powerEvidence.push(`ошибка оборотов заметно связана с напряжением: r=${fmt(power.rpmVoltageCorrelation, 2)}`);
  push(
    "power-supply",
    "Проблема питания, массы или зарядки влияет на ХХ",
    powerPoints,
    "Просадки напряжения совпадают с ухудшением удержания оборотов; причина может быть вне самого регулятора.",
    powerEvidence,
    [
      "Проверьте клеммы АКБ, массы кузов–двигатель, питание генератора и ремня/натяжение.",
      "Измерьте напряжение на работающем двигателе без нагрузки и с включёнными фарами/обогревом.",
      "Повторите анализ ХХ только после устранения недозаряда или плохого контакта массы.",
    ],
  );

  const mixtureEvidence: string[] = [];
  let mixturePoints = 0;
  if ((stats.richnessLoopActiveShare ?? 1) < 0.7) {
    mixturePoints += 2;
    mixtureEvidence.push(`closed loop активен только в ${fmt((stats.richnessLoopActiveShare ?? 0) * 100, 0, "%")} точек`);
  }
  if ((stats.o2UpstreamMaxMv ?? 1000) - (stats.o2UpstreamMinMv ?? 0) < 150 && stats.o2UpstreamMaxMv !== undefined) {
    mixturePoints += 2;
    mixtureEvidence.push(`лямбда почти не переключается: диапазон ${fmt((stats.o2UpstreamMaxMv ?? 0) - (stats.o2UpstreamMinMv ?? 0), 0, " мВ")}`);
  }
  if ((stats.injectionMsMean ?? 0) > 4.2) {
    mixturePoints += 1;
    mixtureEvidence.push(`время впрыска ${fmt(stats.injectionMsMean, 2, " мс")}`);
  }
  if ((stats.canisterPurgeDutyMax ?? 0) >= 10 && stats.dropCount > 0) {
    mixturePoints += 1;
    mixtureEvidence.push(`провалы совпадают с активной продувкой EVAP до ${fmt(stats.canisterPurgeDutyMax, 0, "%")}`);
  }
  push(
    "mixture",
    "Нестабильность связана со смесью/топливной частью",
    mixturePoints,
    "По косвенным признакам ЭБУ не удерживает нормальное регулирование смеси, что само по себе ухудшает холостой ход.",
    mixtureEvidence,
    [
      "Проверьте сигнал и нагрев лямбды, утечки выпуска перед датчиком и состояние свечей.",
      "Сравните давление топлива и время впрыска с типовыми значениями прогретого двигателя.",
      "При подозрении на EVAP повторите тест после временной сервисной изоляции магистрали адсорбера.",
    ],
  );

  const regulationEvidence: string[] = [];
  let regulationPoints = 0;
  if ((stats.oscillationCount ?? 0) >= 3) {
    regulationPoints += stats.oscillationCount >= 6 ? 3 : 2;
    regulationEvidence.push(`колебаний выше/ниже цели: ${stats.oscillationCount}`);
  }
  if ((stats.deltaStd ?? 0) > 45) {
    regulationPoints += 2;
    regulationEvidence.push(`разброс ошибки ${fmt(stats.deltaStd, 0, " об/мин")}`);
  }
  if (load.slowCount > 0 || load.weakCount > 0) {
    regulationPoints += 2;
    regulationEvidence.push(`реакция на нагрузку: медленных ${load.slowCount}, слабых ${load.weakCount}`);
  }
  push(
    "iac-regulation",
    "Слабая или запаздывающая регуляция холостого хода",
    regulationPoints,
    "Клапан/канал может работать с повышенным сопротивлением либо ЭБУ получает неверные входные данные, поэтому регулирование запаздывает.",
    regulationEvidence,
    [
      "Посмотрите график ошибки и RCO в момент включения нагрузки: обороты должны вернуться к цели за 1–3 секунды.",
      "Выполните actuator test при заглушённом двигателе и проверьте отсутствие ошибок цепи.",
      "Если после чистки и обучения реакция остаётся медленной, проверьте механику клапана и проводку.",
    ],
  );

  if (warmup.assessment === "unstable-cold" || warmup.assessment === "slow-warmup" || warmup.assessment === "unstable-warm") {
    push(
      "warmup",
      warmup.assessment === "slow-warmup" ? "Подозрение на медленный прогрев" : "Прогрев влияет на стабильность ХХ",
      warmup.assessment === "unstable-warm" ? 3 : 2,
      warmup.detail,
      [
        `температура: ${fmt(warmup.startCoolant, 0, " °C")} → ${fmt(warmup.endCoolant, 0, " °C")}`,
        `цель ХХ: ${fmt(warmup.initialTargetRpm, 0)} → ${fmt(warmup.finalTargetRpm, 0)} об/мин`,
        `нестабильных точек холодный/прогретый: ${warmup.coldInstabilityCount}/${warmup.warmInstabilityCount}`,
      ],
      warmup.assessment === "slow-warmup"
        ? ["Проверьте термостат, датчик температуры ОЖ и соответствие показаний реальной температуре."]
        : ["Сравните холодный и прогретый анализы; если проблема исчезает после 80–90 °C, сначала проверяйте прогревочные режимы, свечи и подсос на холодную."],
    );
  }

  const rank = { high: 3, medium: 2, low: 1 };
  return hypotheses.sort((a, b) => rank[b.confidence] - rank[a.confidence]);
}

function uniqueRecommendations(hypotheses: IacHypothesis[], power: IacPowerQuality): string[] {
  const out: string[] = [];
  for (const hypothesis of hypotheses.slice(0, 3)) {
    const first = hypothesis.recommendations[0];
    if (first && !out.includes(first)) out.push(first);
  }
  if (power.assessment !== "good" && power.assessment !== "unknown") {
    const item = "Перед выводами о механике РХХ исключите просадки питания и плохую массу.";
    if (!out.includes(item)) out.push(item);
  }
  if (!out.length) {
    out.push("Сохраните текущий анализ как эталонный снимок и повторяйте сравнение после обслуживания или изменения симптомов.");
  }
  return out.slice(0, 5);
}

export type IacIdleMode = "idle" | "driving" | "throttle" | "inactive" | "unknown";

/**
 * Классификация точки записи по режиму работы двигателя. Для корректной
 * статистики холостого хода важен не сам факт нейтрали (датчика передачи на
 * МКПП нет), а режим регулирования ХХ: автомобиль стоит, педаль отпущена и ЭБУ
 * подтверждает активную регуляцию. Отсутствующие сигналы не дисквалифицируют
 * точку: часть профилей/адаптеров не даёт всех битов.
 */
export function classifyIacIdleSample(
  sample: Pick<IacSample, "speed" | "throttle" | "throttleReleased" | "idleActive">,
): IacIdleMode {
  if ((sample.speed ?? 0) > 2) return "driving";
  if (sample.throttleReleased === false || (sample.throttle ?? 0) > 3) return "throttle";
  if (sample.idleActive === false) return "inactive";
  if (
    sample.speed === undefined &&
    sample.throttle === undefined &&
    sample.throttleReleased === undefined &&
    sample.idleActive === undefined
  ) {
    return "unknown";
  }
  return "idle";
}

/**
 * Скорость, педаль и биты регуляции приходят реже основных оборотов
 * (обогащение раз в несколько циклов). Чтобы классифицировать каждую точку,
 * значения этих сигналов переносятся вперёд максимум на 4 секунды.
 */
export function carryForwardIacSignals(samples: IacSample[]): IacSample[] {
  const keys = ["speed", "throttle", "throttleReleased", "idleActive", "acRequest", "powerSteeringActive", "acceleratedIdle"] as const;
  const last = new Map<string, { value: number | boolean; time: number }>();
  return samples.map((sample) => {
    const out = { ...sample };
    for (const key of keys) {
      const value = sample[key];
      if (value !== undefined) {
        last.set(key, { value, time: sample.time });
      } else {
        const carried = last.get(key);
        if (carried && sample.time - carried.time <= 4000) {
          (out as Record<string, unknown>)[key] = carried.value;
        }
      }
    }
    return out;
  });
}

/**
 * Офлайн-анализ записанного участка холостого хода. Пороговые значения
 * консервативные и предназначены для практической диагностики бензинового
 * Renault K7M/K7J с механическим дросселем, а не для абсолютной нормы всех ЭБУ.
 */
export function analyzeIacSamples(
  samples: IacSample[],
  startedAt: number,
  finishedAt: number,
  options: IacAnalyzeOptions = {},
): IacAnalysisResult {
  const source = samples.some((sample) => sample.source === "native") ? "native" : "obd";
  const engineSamples = samples.filter((sample) => sample.rpm !== undefined && sample.rpm > 250);
  const classified = carryForwardIacSignals(engineSamples).map((sample) => ({
    sample,
    mode: classifyIacIdleSample(sample),
  }));
  const validSamples = classified
    .filter(({ mode }) => mode === "idle" || mode === "unknown")
    .map(({ sample }) => sample);
  const excludedDriving = classified.filter(({ mode }) => mode === "driving").length;
  const excludedThrottle = classified.filter(({ mode }) => mode === "throttle").length;
  const excludedInactive = classified.filter(({ mode }) => mode === "inactive").length;
  const excludedTotal = excludedDriving + excludedThrottle + excludedInactive;
  const stats: IacAnalysisStats = {
    samples: samples.length,
    nativeSamples: samples.filter((sample) => sample.source === "native").length,
    dropCount: 0,
    oscillationCount: 0,
  };
  if (engineSamples.length) {
    stats.idleValidSamples = validSamples.length;
    stats.idleValidShare = validSamples.length / engineSamples.length;
    if (excludedDriving) stats.drivingExcludedSamples = excludedDriving;
  }
  const findings: IacFinding[] = [];
  const events: IacDiagnosticEvent[] = [];
  const base = {
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
    source,
  } as const;

  if (validSamples.length < 12) {
    return {
      ...base,
      valid: false,
      invalidReason: `Мало точек, соответствующих режиму холостого хода: ${validSamples.length}. Анализ запускайте на стоящем автомобиле с работающим двигателем, не трогая педаль газа; участки движения и нажатой педали исключаются из статистики.`,
      stats,
      findings: [
        {
          severity: "warn",
          title: "Недостаточно данных",
          text: "ЭБУ почти не сообщал обороты выше 250 об/мин. Проверьте, что двигатель работал весь тест, а зажигание не выключалось.",
        },
      ],
    };
  }

  const rpm = finite(validSamples.map((sample) => sample.rpm));
  const target = finite(validSamples.map((sample) => sample.targetRpm));
  const deltas = validSamples
    .map((sample) => {
      if (sample.deltaRpm !== undefined) return sample.deltaRpm;
      if (sample.rpm === undefined || sample.targetRpm === undefined) return undefined;
      return sample.rpm - sample.targetRpm;
    })
    .filter((value): value is number => value !== undefined);
  const duty = finite(validSamples.map((sample) => sample.duty));
  const adaptation = finite(validSamples.map((sample) => sample.adaptation));
  const openSteps = finite(validSamples.map((sample) => sample.openSteps));
  const closeSteps = finite(validSamples.map((sample) => sample.closeSteps));
  const voltage = finite(validSamples.map((sample) => sample.voltage));
  const coolant = finite(validSamples.map((sample) => sample.coolant));
  const injection = finite(validSamples.map((sample) => sample.injectionMs));
  const fuelConsumption = finite(validSamples.map((sample) => sample.fuelConsumptionLph));
  const enrichment = finite(validSamples.map((sample) => sample.enrichmentRaw));
  const ignition = finite(validSamples.map((sample) => sample.ignitionAdvance));
  const canister = finite(validSamples.map((sample) => sample.canisterPurgeDuty));
  const o2Upstream = finite(validSamples.map((sample) => sample.o2UpstreamMv));

  stats.rpmMean = mean(rpm);
  stats.targetRpmMean = mean(target);
  stats.deltaMean = mean(deltas);
  stats.deltaAbsMean = mean(deltas.map(Math.abs));
  stats.deltaStd = std(deltas, stats.deltaMean);
  stats.rpmMin = Math.min(...rpm);
  stats.rpmMax = Math.max(...rpm);
  stats.dutyMean = mean(duty);
  stats.dutyMin = duty.length ? Math.min(...duty) : undefined;
  stats.dutyMax = duty.length ? Math.max(...duty) : undefined;
  stats.adaptationMean = mean(adaptation);
  stats.openStepsMean = mean(openSteps);
  stats.closeStepsMean = mean(closeSteps);
  stats.voltageMean = mean(voltage);
  stats.coolantMean = mean(coolant);
  stats.injectionMsMean = mean(injection);
  stats.fuelConsumptionLphMean = mean(fuelConsumption);
  stats.fuelConsumptionLphMax = fuelConsumption.length ? Math.max(...fuelConsumption) : undefined;
  stats.enrichmentRawMean = mean(enrichment);
  stats.ignitionAdvanceMean = mean(ignition);
  stats.canisterPurgeDutyMean = mean(canister);
  stats.canisterPurgeDutyMax = canister.length ? Math.max(...canister) : undefined;
  stats.o2UpstreamMeanMv = mean(o2Upstream);
  stats.o2UpstreamMinMv = o2Upstream.length ? Math.min(...o2Upstream) : undefined;
  stats.o2UpstreamMaxMv = o2Upstream.length ? Math.max(...o2Upstream) : undefined;
  let o2Side: -1 | 0 | 1 = 0;
  let o2Switches = 0;
  for (const sample of validSamples) {
    if (sample.o2UpstreamMv === undefined) continue;
    const nextSide: -1 | 0 | 1 = sample.o2UpstreamMv < 350 ? -1 : sample.o2UpstreamMv > 550 ? 1 : o2Side;
    if (o2Side !== 0 && nextSide !== 0 && nextSide !== o2Side) o2Switches++;
    if (nextSide !== 0) o2Side = nextSide;
  }
  if (o2Upstream.length) stats.o2UpstreamSwitchCount = o2Switches;
  stats.acRequestShare = trueShare(validSamples.map((sample) => sample.acRequest));
  stats.powerSteeringActiveShare = trueShare(validSamples.map((sample) => sample.powerSteeringActive));
  stats.richnessLoopActiveShare = trueShare(validSamples.map((sample) => sample.richnessLoopActive));

  if (deltas.length) {
    stats.within25Share = deltas.filter((value) => Math.abs(value) <= 25).length / deltas.length;
    stats.within50Share = deltas.filter((value) => Math.abs(value) <= 50).length / deltas.length;
  }

  // Провалы: ниже цели на 80+ об/мин или ниже абсолютных 560 об/мин.
  let inDrop = false;
  let dropStartedAt = 0;
  let dropWorst = Infinity;
  let lastDropEnd = 0;
  const finishDropEvent = (endedAt: number) => {
    if (!Number.isFinite(dropWorst)) return;
    events.push({
      time: dropStartedAt,
      type: "drop",
      severity: dropWorst < 500 ? "critical" : "warn",
      title: `Провал до ${round(dropWorst, 0)} об/мин`,
      text: `Участок длился примерно ${Math.max(0.1, round((endedAt - dropStartedAt) / 1000, 1))} с. Важно смотреть, что в этот момент делали RCO, цель ХХ, напряжение и нагрузка.`,
    });
  };
  for (const sample of validSamples) {
    if (sample.rpm === undefined) continue;
    const targetNow = sample.targetRpm ?? stats.targetRpmMean ?? options.nominalIdleRpm ?? 750;
    const dropping = sample.rpm < Math.max(targetNow - 80, 560);
    if (dropping && !inDrop) {
      inDrop = true;
      dropStartedAt = sample.time;
      dropWorst = sample.rpm;
      if (sample.time - lastDropEnd > 1200) stats.dropCount++;
    } else if (dropping) {
      dropWorst = Math.min(dropWorst, sample.rpm);
    } else if (inDrop) {
      inDrop = false;
      lastDropEnd = sample.time;
      finishDropEvent(sample.time);
      if (stats.worstDropRpm === undefined || dropWorst < stats.worstDropRpm) {
        stats.worstDropRpm = dropWorst;
        stats.worstDropAt = dropStartedAt;
      }
    }
  }
  const finalSampleTime = validSamples[validSamples.length - 1]?.time ?? finishedAt;
  if (inDrop) finishDropEvent(finalSampleTime);
  if (inDrop && (stats.worstDropRpm === undefined || dropWorst < stats.worstDropRpm)) {
    stats.worstDropRpm = dropWorst;
    stats.worstDropAt = dropStartedAt;
  }

  // Осцилляции: значимые смены знака ошибки с амплитудой не менее 25 об/мин.
  let lastSign = 0;
  let peak = 0;
  for (const sample of validSamples) {
    const targetNow = sample.targetRpm ?? stats.targetRpmMean ?? options.nominalIdleRpm ?? 750;
    if (sample.rpm === undefined) continue;
    const error = sample.rpm - targetNow;
    peak = Math.max(peak, Math.abs(error));
    const sign = Math.abs(error) < 8 ? lastSign : Math.sign(error);
    if (sign && lastSign && sign !== lastSign && peak >= 25) {
      stats.oscillationCount++;
      peak = 0;
    }
    if (sign) lastSign = sign;
  }

  if (excludedTotal > 0 && engineSamples.length) {
    const share = excludedTotal / engineSamples.length;
    const parts: string[] = [];
    if (excludedDriving) parts.push(`движение автомобиля — ${excludedDriving}`);
    if (excludedThrottle) parts.push(`нажатие педали/дросселя — ${excludedThrottle}`);
    if (excludedInactive) parts.push(`регуляция ХХ неактивна — ${excludedInactive}`);
    findings.push({
      severity: share > 0.4 ? "warn" : "info",
      title: share > 0.4 ? "Большая часть записи — не режим холостого хода" : "Часть записи исключена из статистики",
      text: `Из ${engineSamples.length} точек с работающим двигателем исключены ${excludedTotal} (${parts.join("; ")}). Статистика ниже посчитана только по ${validSamples.length} точкам, где автомобиль стоял, педаль была отпущена и ЭБУ регулировал холостой ход.${share > 0.4 ? " Для достоверной оценки повторите анализ на стоящем автомобиле, не трогая педаль газа." : ""}`,
    });
  }

  if (stats.coolantMean !== undefined && stats.coolantMean < 75) {
    findings.push({
      severity: "info",
      title: "Двигатель не полностью прогрет",
      text: `Средняя температура ОЖ ${round(stats.coolantMean, 1)} °C. На холодном двигателе повышенная цель и нестабильность частично нормальны; для оценки адаптации РХХ прогрейте двигатель до 80–90 °C.`,
    });
  }

  if (stats.voltageMean !== undefined && stats.voltageMean < 12.8) {
    findings.push({
      severity: "warn",
      title: "Низкое напряжение бортовой сети",
      text: `Среднее напряжение ${round(stats.voltageMean, 1)} В. ЭБУ может повышать целевые обороты и менять управление РХХ из-за недозаряда, поэтому сначала проверьте АКБ, генератор и массы.`,
    });
  }

  if ((stats.acRequestShare ?? 0) > 0 || (stats.powerSteeringActiveShare ?? 0) > 0) {
    findings.push({
      severity: "info",
      title: "Во время анализа была дополнительная нагрузка",
      text: `Запрос кондиционера в ${round((stats.acRequestShare ?? 0) * 100, 0)}% точек, усилитель руля/нагрузка руля в ${round((stats.powerSteeringActiveShare ?? 0) * 100, 0)}% точек. Это может законно повышать целевые обороты и менять работу РХХ — для базовой оценки повторите тест без нагрузки.`,
    });
  }

  if (
    stats.coolantMean !== undefined &&
    stats.coolantMean >= 75 &&
    stats.richnessLoopActiveShare !== undefined &&
    stats.richnessLoopActiveShare < 0.7
  ) {
    findings.push({
      severity: "warn",
      title: "Регулирование смеси большую часть времени неактивно",
      text: `Замкнутая регулировка топлива активна только в ${round(stats.richnessLoopActiveShare * 100, 0)}% точек на прогретом двигателе. Если лямбда-регулирование не выходит в closed loop, смесь и холостой ход могут быть нестабильны из-за датчика кислорода, подсоса или неисправности форсунок.`,
    });
  }

  if (
    o2Upstream.length >= 5 &&
    stats.coolantMean !== undefined &&
    stats.coolantMean >= 75 &&
    stats.o2UpstreamMinMv !== undefined &&
    stats.o2UpstreamMaxMv !== undefined
  ) {
    const o2Range = stats.o2UpstreamMaxMv - stats.o2UpstreamMinMv;
    if (o2Range < 150) {
      findings.push({
        severity: "warn",
        title: "Сигнал верхней лямбды почти не переключается",
        text: `Диапазон напряжения за анализ всего ${round(o2Range, 0)} мВ (${round(stats.o2UpstreamMinMv, 0)}–${round(stats.o2UpstreamMaxMv, 0)} мВ). На прогретом бензиновом двигателе узкополосная лямбда обычно заметно переключается между бедной и богатой зоной; плоский сигнал бывает при неисправном датчике, сильном подсосе/переобогащении или отключенном регулировании смеси.`,
      });
    } else if ((stats.o2UpstreamMeanMv ?? 450) < 300) {
      findings.push({
        severity: "info",
        title: "Средний сигнал лямбды смещён в бедную сторону",
        text: `Среднее напряжение верхнего датчика ${round(stats.o2UpstreamMeanMv ?? 0, 0)} мВ. Вместе с провалами ХХ это поддерживает версию бедной смеси/подсоса воздуха, но само по себе не является доказательством.`,
      });
    } else if ((stats.o2UpstreamMeanMv ?? 450) > 700) {
      findings.push({
        severity: "info",
        title: "Средний сигнал лямбды смещён в богатую сторону",
        text: `Среднее напряжение верхнего датчика ${round(stats.o2UpstreamMeanMv ?? 0, 0)} мВ. Проверьте давление топлива, форсунки, подсос масла/топливных паров и работу продувки адсорбера.`,
      });
    }
  }

  if (stats.dropCount > 0 && (stats.canisterPurgeDutyMax ?? 0) >= 10) {
    findings.push({
      severity: "info",
      title: "Провалы записаны на фоне активной продувки адсорбера",
      text: `Максимальное заполнение клапана продувки EVAP во время записи ${round(stats.canisterPurgeDutyMax ?? 0, 0)}%. Это не доказывает причинно-следственную связь, но подвисающий клапан адсорбера может давать неучтённый воздух/топливные пары на ХХ — для проверки сравните анализ после временного отключения/заглушки магистрали адсорбера по сервисной методике.`,
    });
  }

  if (stats.injectionMsMean !== undefined && stats.coolantMean !== undefined && stats.coolantMean >= 75) {
    if (stats.injectionMsMean > 4.2) {
      findings.push({
        severity: "info",
        title: "Время впрыска на ХХ повышено",
        text: `Среднее время впрыска ${round(stats.injectionMsMean, 2)} мс. Это бывает при повышенной потребности в топливе, подсосе воздуха, низком давлении топлива, загруженном двигателе или неверном сигнале температуры/давления; сравните с типовыми 3–4 мс прогретого K7J/K7M без нагрузки.`,
      });
    }
    if ((stats.ignitionAdvanceMean ?? 10) < 2) {
      findings.push({
        severity: "info",
        title: "Угол зажигания на ХХ очень поздний/низкий",
        text: `Среднее опережение ${round(stats.ignitionAdvanceMean ?? 0, 1)}°. ЭБУ иногда использует зажигание для быстрого регулирования оборотов, но постоянно низкий угол вместе с высоким RCO может указывать на проблему удержания крутящего момента.`,
      });
    }
  }

  if (stats.within25Share !== undefined) {
    if (stats.within25Share >= 0.85) {
      findings.push({
        severity: "ok",
        title: "Холостой ход в основном стабилен",
        text: `${round(stats.within25Share * 100, 0)}% точек находятся в коридоре ±25 об/мин от цели. Это хороший результат для старого механического дросселя.`,
      });
    } else if (stats.within25Share >= 0.5) {
      findings.push({
        severity: "warn",
        title: "Стабильность холостого хода снижена",
        text: `Только ${round(stats.within25Share * 100, 0)}% точек в коридоре ±25 об/мин. Есть регулярное отклонение от цели — смотрите провалы, адаптацию и заполнение РХХ ниже.`,
      });
    } else {
      findings.push({
        severity: "critical",
        title: "Холостой ход явно нестабилен",
        text: `В коридоре ±25 об/мин находится лишь ${round(stats.within25Share * 100, 0)}% точек. Регулятор не удерживает заданные обороты или сам двигатель работает неровно.`,
      });
    }
  }

  if (stats.dropCount > 0) {
    findings.push({
      severity: stats.dropCount >= 3 || (stats.worstDropRpm ?? 999) < 500 ? "critical" : "warn",
      title: `Зафиксированы провалы оборотов: ${stats.dropCount}`,
      text: `Худший провал до ${stats.worstDropRpm !== undefined ? round(stats.worstDropRpm, 0) : "—"} об/мин. Если в этот момент заполнение РХХ уже высокое, клапан/канал загрязнён, шток подклинивает или двигателю не хватает воздуха/искры/топлива.`,
    });
  }

  if (stats.oscillationCount >= 3) {
    findings.push({
      severity: stats.oscillationCount >= 6 ? "warn" : "info",
      title: `Есть колебания вокруг цели (${stats.oscillationCount} циклов)`,
      text: "Регулярные переходы выше/ниже целевых оборотов похожи на «плавание» регулятора: подсос воздуха, загрязнённый канал РХХ, неверное базовое положение дросселя или неверная адаптация.",
    });
  }

  const adapt = stats.adaptationMean;
  if (adapt !== undefined) {
    if (adapt >= 8) {
      findings.push({
        severity: "critical",
        title: "Адаптация РХХ у верхнего предела",
        text: `Средняя адаптация ${round(adapt, 1)}%. ЭБУ постоянно добавляет воздух: типичные причины — сильное загрязнение дросселя/канала РХХ, подклинивание штока, неправильный упор дросселя или плохая компрессия/зажигание.`,
      });
    } else if (adapt >= 4) {
      findings.push({
        severity: "warn",
        title: "Адаптация РХХ смещена в сторону открытия",
        text: `Средняя адаптация ${round(adapt, 1)}%. ЭБУ вынужден добавлять воздух — чаще всего канал РХХ/дроссель загрязнён или шток движется с повышенным сопротивлением.`,
      });
    } else if (adapt <= -8) {
      findings.push({
        severity: "critical",
        title: "Адаптация РХХ у нижнего предела",
        text: `Средняя адаптация ${round(adapt, 1)}%. ЭБУ почти полностью закрывает регулятор — проверьте подсос воздуха, неправильно выставленный упор дросселя, шланги ВУТ/картерной вентиляции и регулятор давления топлива.`,
      });
    } else if (adapt <= -4) {
      findings.push({
        severity: "warn",
        title: "Адаптация РХХ смещена в сторону закрытия",
        text: `Средняя адаптация ${round(adapt, 1)}%. Воздуха слишком много даже при закрытом регуляторе: вероятны подсос воздуха или завышенное базовое открытие дросселя.`,
      });
    } else {
      findings.push({
        severity: "ok",
        title: "Обученное смещение РХХ в разумных пределах",
        text: `Средняя адаптация ${round(adapt, 1)}%. Большого постоянного смещения регулятора ЭБУ не выучил.`,
      });
    }
  }

  const normalDutyMin = options.normalDutyMin ?? 6;
  const normalDutyMax = options.normalDutyMax ?? 22;
  const dutyMean = stats.dutyMean;
  const coldEngine = stats.coolantMean !== undefined && stats.coolantMean < 75;
  if (dutyMean !== undefined) {
    if (coldEngine && dutyMean > normalDutyMax) {
      findings.push({
        severity: "info",
        title: "Заполнение РХХ повышено на непрогретом двигателе",
        text: `Среднее RCO ${round(dutyMean, 1)}% выше ориентира ${normalDutyMin}–${normalDutyMax}% для прогретого холостого хода, но средняя температура ОЖ ${round(stats.coolantMean ?? 0, 1)} °C. На холодном двигателе цель ХХ повышена и РХХ закономерно открыт больше — прогрейте двигатель до 80–90 °C и повторите анализ.`,
      });
    } else if (dutyMean > normalDutyMax + 5) {
      findings.push({
        severity: "critical",
        title: "Заполнение РХХ аномально высокое",
        text: `Среднее RCO ${round(dutyMean, 1)}% при ориентировочной норме ${normalDutyMin}–${normalDutyMax}%. Регулятор почти исчерпал ресурс открытия: загрязнение/заклинивание клапана, подсос после дросселя или механическая проблема двигателя.`,
      });
    } else if (dutyMean > normalDutyMax) {
      findings.push({
        severity: "warn",
        title: "Заполнение РХХ выше ожидаемого",
        text: `Среднее RCO ${round(dutyMean, 1)}% при ориентировочной норме ${normalDutyMin}–${normalDutyMax}%. Если это прогретый двигатель без нагрузки, проверьте загрязнение канала и ход штока.`,
      });
    } else if (
      dutyMean < Math.max(1, normalDutyMin - 3) &&
      (stats.rpmMean ?? 0) > (stats.targetRpmMean ?? options.nominalIdleRpm ?? 750) + 40
    ) {
      findings.push({
        severity: "warn",
        title: "РХХ почти закрыт, но обороты завышены",
        text: `Среднее RCO ${round(dutyMean, 1)}%, а обороты выше цели. Это сильный признак неучтённого подсоса воздуха или слишком открытого базового дросселя.`,
      });
    } else {
      findings.push({
        severity: "ok",
        title: "Заполнение РХХ находится в рабочей зоне",
        text: `Среднее RCO ${round(dutyMean, 1)}% (ориентир ${normalDutyMin}–${normalDutyMax}% для прогретого холостого хода без нагрузки).`,
      });
    }
  }

  if ((stats.deltaMean ?? 0) > 50) {
    findings.push({
      severity: "warn",
      title: "Обороты в среднем выше цели",
      text: `Средняя ошибка +${round(stats.deltaMean ?? 0, 0)} об/мин. Это чаще указывает на подсос воздуха, завышенный упор дросселя или принудительно повышенную цель (холодный двигатель/нагрузка/сервисная коррекция).`,
    });
  } else if ((stats.deltaMean ?? 0) < -50) {
    findings.push({
      severity: "warn",
      title: "Обороты в среднем ниже цели",
      text: `Средняя ошибка ${round(stats.deltaMean ?? 0, 0)} об/мин. ЭБУ не может поднять обороты: проверяйте РХХ, канал холостого хода, зажигание, компрессию и качество смеси.`,
    });
  }

  if (!duty.length && !adaptation.length) {
    findings.push({
      severity: "info",
      title: "Нет заводских данных РХХ",
      text: "Анализ выполнен только по оборотам и стандартным OBD PID. Для полной картины нужен профиль с manufacturer-specific рамками Renault/Siemens (Sirius 32 / EMS3132).",
    });
  }

  const loadResponse = analyzeLoadResponse(validSamples);
  const powerQuality = analyzePowerQuality(validSamples);
  const warmup = analyzeWarmup(validSamples, base.durationMs);

  if (loadResponse.count > 0) {
    const worst = loadResponse.weakCount > 0 ? "weak" : loadResponse.slowCount > 0 ? "slow" : "good";
    findings.push({
      severity: worst === "weak" ? "critical" : worst === "slow" ? "warn" : "ok",
      title: worst === "good" ? "Реакция на нагрузку в норме" : "Реакция на нагрузку ухудшена",
      text: `Обнаружено событий нагрузки: ${loadResponse.count}; средний провал ${fmt(loadResponse.averageDipRpm, 0, " об/мин")}, среднее восстановление ${fmt((loadResponse.averageRecoveryMs ?? 0) / 1000, 1, " с")}; медленных: ${loadResponse.slowCount}, слабых: ${loadResponse.weakCount}.`,
    });
  }

  if (powerQuality.assessment === "bad" || powerQuality.assessment === "suspicious") {
    findings.push({
      severity: powerQuality.assessment === "bad" ? "critical" : "warn",
      title: powerQuality.assessment === "bad" ? "Питание существенно влияет на холостой ход" : "Есть подозрение на влияние питания",
      text: powerQuality.detail,
    });
  }

  if (warmup.assessment !== "unknown" && warmup.assessment !== "normal") {
    findings.push({
      severity: warmup.assessment === "unstable-warm" || warmup.assessment === "slow-warmup" ? "warn" : "info",
      title: warmup.assessment === "slow-warmup" ? "Прогрев подозрительно медленный" : "Нестабильность связана с фазой прогрева",
      text: warmup.detail,
    });
  }

  for (const event of loadResponse.events) {
    events.push({
      time: event.time,
      type: "load",
      severity: event.assessment === "weak" ? "critical" : event.assessment === "slow" ? "warn" : "ok",
      title: `Нагрузка: ${loadSourceTitle(event.source)}`,
      text: `База ${fmt(event.baselineRpm, 0)} об/мин, минимум ${fmt(event.minRpmAfter, 0)}, провал ${fmt(event.rpmDip, 0)} об/мин, восстановление ${fmt((event.recoveryMs ?? 0) / 1000, 1, " с")}, изменение RCO ${fmt(event.dutyDelta, 1, "%")}.`,
    });
  }
  for (const dip of detectVoltageDips(validSamples)) {
    events.push({
      time: dip.time,
      type: "voltage",
      severity: dip.drop >= 1 ? "critical" : "warn",
      title: `Просадка напряжения на ${round(dip.drop, 2)} В`,
      text: `Минимум ${round(dip.min, 1)} В. Если в это же время растёт ошибка оборотов, проверяйте генератор, массу и электрические нагрузки.`,
    });
  }
  if (warmup.assessment !== "unknown") {
    events.push({
      time: startedAt,
      type: "warmup",
      severity: warmup.assessment === "normal" ? "ok" : warmup.assessment === "unstable-warm" ? "warn" : "info",
      title: "Оценка прогрева",
      text: `${warmup.detail} Температура ${fmt(warmup.startCoolant, 0, " °C")} → ${fmt(warmup.endCoolant, 0, " °C")}; цель ${fmt(warmup.initialTargetRpm, 0)} → ${fmt(warmup.finalTargetRpm, 0)} об/мин.`,
    });
  }
  if (stats.oscillationCount >= 3) {
    events.push({
      time: startedAt + Math.round(base.durationMs / 2),
      type: "oscillation",
      severity: stats.oscillationCount >= 6 ? "warn" : "info",
      title: `Плавание оборотов: ${stats.oscillationCount} циклов`,
      text: "На графике ошибки видны регулярные переходы через цель; полезно сравнить их с движением RCO и шагов регулятора.",
    });
  }
  events.sort((a, b) => a.time - b.time);

  const health = buildHealthScore(stats, powerQuality, loadResponse, normalDutyMin, normalDutyMax);
  const hypotheses = buildHypotheses(stats, powerQuality, loadResponse, warmup, normalDutyMin, normalDutyMax);
  const recommendations = uniqueRecommendations(hypotheses, powerQuality);

  findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));

  return {
    ...base,
    valid: true,
    invalidReason: null,
    stats: roundedStats(stats),
    findings,
    health,
    hypotheses,
    recommendations,
    events,
    loadResponse,
    powerQuality,
    warmup,
  };
}
