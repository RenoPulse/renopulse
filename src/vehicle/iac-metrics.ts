import type {
  IacAnalysisResult,
  IacAnalysisStats,
  IacFinding,
  IacSample,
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
      if (stats.worstDropRpm === undefined || dropWorst < stats.worstDropRpm) {
        stats.worstDropRpm = dropWorst;
        stats.worstDropAt = dropStartedAt;
      }
    }
  }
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

  findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));

  return {
    ...base,
    valid: true,
    invalidReason: null,
    stats: roundedStats(stats),
    findings,
  };
}
