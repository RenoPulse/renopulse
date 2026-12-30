import { api } from "../api.js";
import { $, clamp } from "../dom.js";
import { app } from "../store.js";

const FETCH_THROTTLE_MS = 900;
const COLORS = {
  rpm: "#38bdf8",
  target: "#a7f3d0",
  correction: "#f472b6",
  error: "#38bdf8",
  duty: "#fbbf24",
  adaptation: "#c084fc",
  openSteps: "#34d399",
  closeSteps: "#fb7185",
  lambda: "#4ade80",
  injection: "#60a5fa",
  ignition: "#fbbf24",
  evap: "#f472b6",
  voltage: "#38bdf8",
  grid: "rgba(148,163,184,0.16)",
  gridSoft: "rgba(148,163,184,0.08)",
  label: "#66788f",
  text: "#9fb0c7",
  warn: "rgba(251,191,36,0.45)",
  danger: "rgba(248,113,113,0.5)",
  eventThrottle: "rgba(248,113,113,0.8)",
  eventAc: "rgba(96,165,250,0.8)",
  eventSteer: "rgba(251,191,36,0.8)",
  eventAccel: "rgba(192,132,252,0.8)",
};

export function maybeFetchIacSamples(force = false) {
  const iac = app.state.iac || {};
  const op = iac.operation || {};
  const now = Date.now();
  if (app.iacSamplesLoading) return;
  const needInitial = !app.iacSamplesFetchedOnce;
  const running = Boolean(op.running);
  const finishedNew = Boolean(op.finishedAt) && op.finishedAt !== app.iacSamplesLastOpFinishedAt;
  if (!force && !needInitial && !running && !finishedNew) return;
  if (!force && !finishedNew && now - app.iacSamplesFetchAt < FETCH_THROTTLE_MS) return;
  app.iacSamplesLoading = true;
  app.iacSamplesFetchAt = now;
  api("/api/iac/samples.json")
    .then((data) => {
      app.iacSamplesLoading = false;
      app.iacSamplesFetchedOnce = true;
      app.iacSamples = Array.isArray(data.samples) ? data.samples : [];
      const finishedAt = (app.state.iac?.operation || {}).finishedAt;
      if (finishedAt) app.iacSamplesLastOpFinishedAt = finishedAt;
      drawIacCharts();
    })
    .catch(() => {
      app.iacSamplesLoading = false;
    });
}

function prepCanvas(id, height) {
  const canvas = $(id);
  if (!canvas) return null;
  const cssWidth = Math.floor(canvas.getBoundingClientRect().width);
  if (cssWidth < 120) return null;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(cssWidth * dpr) || canvas.height !== Math.floor(height * dpr)) {
    canvas.width = Math.floor(cssWidth * dpr);
    canvas.height = Math.floor(height * dpr);
  }
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, height);
  ctx.fillStyle = "rgba(255,255,255,0.018)";
  ctx.fillRect(0, 0, cssWidth, height);
  return { ctx, width: cssWidth, height };
}

function emptyMessage(ctx, width, height, text) {
  ctx.fillStyle = COLORS.label;
  ctx.font = "12px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, width / 2, height / 2);
}

function finite(value) {
  return Number.isFinite(Number(value));
}

function timeX(samples, left, width, rightPad = 12) {
  const t0 = samples[0].time;
  const t1 = Math.max(samples[samples.length - 1].time, t0 + 1000);
  const span = width - left - rightPad;
  return {
    t0,
    t1,
    x: (time) => left + ((time - t0) / (t1 - t0)) * span,
    right: left + span,
  };
}

function autoRange(samples, keys, { minSpan = 1, pad = 0.1, symmetric = false } = {}) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const sample of samples) {
    for (const key of keys) {
      const value = Number(sample[key]);
      if (!finite(value)) continue;
      if (value < lo) lo = value;
      if (value > hi) hi = value;
    }
  }
  if (!Number.isFinite(lo)) return null;
  if (symmetric) {
    const abs = Math.max(Math.abs(lo), Math.abs(hi), minSpan / 2);
    lo = -abs;
    hi = abs;
  }
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const margin = (hi - lo) * pad;
  return { min: lo - margin, max: hi + margin };
}

function yMapper(min, max, top, laneHeight) {
  return (value) => top + (1 - clamp((value - min) / (max - min), 0, 1)) * laneHeight;
}

function laneFrame(ctx, left, width, top, laneHeight, title, maxText, minText) {
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, width - left - 12, laneHeight);
  ctx.fillStyle = COLORS.label;
  ctx.font = "10px Segoe UI, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(title, left + 4, top + 11);
  ctx.textAlign = "right";
  ctx.fillText(maxText, left - 5, top + 10);
  ctx.fillText(minText, left - 5, top + laneHeight);
  const midY = top + laneHeight / 2;
  ctx.beginPath();
  ctx.moveTo(left, midY);
  ctx.lineTo(width - 12, midY);
  ctx.strokeStyle = COLORS.gridSoft;
  ctx.stroke();
}

function hLine(ctx, left, right, y, color, dash = [4, 4]) {
  ctx.save();
  ctx.setLineDash(dash);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(right, y);
  ctx.stroke();
  ctx.restore();
}

function series(ctx, samples, key, x, yFor, color, { stepped = false, lineWidth = 1.6, dash = null, maxGapMs = 3200 } = {}) {
  ctx.save();
  if (dash) ctx.setLineDash(dash);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  let started = false;
  let prevY = 0;
  let lastTime = 0;
  for (const sample of samples) {
    const value = Number(sample[key]);
    if (!finite(value)) continue;
    if (started && sample.time - lastTime > maxGapMs) started = false;
    const px = x(sample.time);
    const py = yFor(value);
    if (!started) {
      ctx.moveTo(px, py);
      started = true;
    } else if (stepped) {
      ctx.lineTo(px, prevY);
      ctx.lineTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
    prevY = py;
    lastTime = sample.time;
  }
  ctx.stroke();
  ctx.restore();
}

function hasData(samples, key) {
  return samples.some((sample) => finite(Number(sample[key])));
}

function durationLabel(ctx, width, height, t0, t1) {
  ctx.fillStyle = COLORS.label;
  ctx.font = "10px Segoe UI, sans-serif";
  ctx.textAlign = "right";
  const seconds = Math.max(1, Math.round((t1 - t0) / 1000));
  ctx.fillText(`${seconds} с записи`, width - 12, height - 3);
}

function deltaOf(sample) {
  if (finite(Number(sample.deltaRpm))) return Number(sample.deltaRpm);
  if (finite(Number(sample.rpm)) && finite(Number(sample.targetRpm))) return Number(sample.rpm) - Number(sample.targetRpm);
  return null;
}

function classifySample(sample) {
  if ((sample.speed ?? 0) > 2) return "driving";
  if (sample.throttleReleased === false || (sample.throttle ?? 0) > 3) return "throttle";
  if (sample.idleActive === false) return "inactive";
  if (
    sample.speed === undefined &&
    sample.throttle === undefined &&
    sample.throttleReleased === undefined &&
    sample.idleActive === undefined
  ) return "unknown";
  return "idle";
}

function carryForwardSignals(samples) {
  const keys = ["speed", "throttle", "throttleReleased", "idleActive", "acRequest", "powerSteeringActive", "acceleratedIdle"];
  const last = new Map();
  return samples.map((sample) => {
    const out = { ...sample };
    for (const key of keys) {
      if (sample[key] !== undefined) {
        last.set(key, { value: sample[key], time: sample.time });
      } else {
        const carried = last.get(key);
        if (carried && sample.time - carried.time <= 4000) out[key] = carried.value;
      }
    }
    return out;
  });
}

function isIdleSample(sample) {
  const mode = classifySample(sample);
  return mode === "idle" || mode === "unknown";
}

function drawRpmChart(samples) {
  const prepared = prepCanvas("iac-chart-rpm", 252);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  if (samples.length < 2) return emptyMessage(ctx, width, height, "График появится после нескольких секунд записи");
  const left = 46;
  const { t0, t1, x } = timeX(samples, left, width);

  const rpmTop = 12;
  const rpmHeight = 128;
  const range = autoRange(samples, ["rpm", "targetRpm"], { minSpan: 120 });
  if (!range) return emptyMessage(ctx, width, height, "В выборке нет оборотов двигателя");
  const yRpm = yMapper(range.min, range.max, rpmTop, rpmHeight);
  laneFrame(ctx, left, width, rpmTop, rpmHeight, "об/мин", String(Math.round(range.max)), String(Math.round(range.min)));
  // Затенение участков, не соответствующих холостому ходу (движение/педаль/регуляция неактивна).
  let shadeStart = null;
  const flushShade = (endTime) => {
    if (shadeStart === null) return;
    const x0 = x(shadeStart);
    const x1 = x(endTime);
    ctx.fillStyle = "rgba(248,113,113,0.07)";
    ctx.fillRect(x0, rpmTop, Math.max(1, x1 - x0), rpmHeight);
    shadeStart = null;
  };
  for (const sample of samples) {
    if (!isIdleSample(sample)) {
      if (shadeStart === null) shadeStart = sample.time;
    } else {
      flushShade(sample.time);
    }
  }
  flushShade(samples[samples.length - 1].time);
  series(ctx, samples, "targetRpm", x, yRpm, COLORS.target, { dash: [5, 4], lineWidth: 1.4 });
  series(ctx, samples, "rpm", x, yRpm, COLORS.rpm, { lineWidth: 1.8 });
  ctx.fillStyle = COLORS.target;
  ctx.textAlign = "left";
  ctx.font = "10px Segoe UI, sans-serif";
  ctx.fillText("- - цель", left + 64, rpmTop + 12);
  ctx.fillStyle = COLORS.rpm;
  ctx.fillText("— факт", left + 110, rpmTop + 12);

  const corrTop = rpmTop + rpmHeight + 10;
  const corrHeight = 26;
  if (hasData(samples, "aftersalesCorrectionRpm")) {
    const corrRange = autoRange(samples, ["aftersalesCorrectionRpm"], { minSpan: 32, symmetric: true });
    const yCorr = yMapper(corrRange.min, corrRange.max, corrTop, corrHeight);
    laneFrame(ctx, left, width, corrTop, corrHeight, "корр.", String(Math.round(corrRange.max)), String(Math.round(corrRange.min)));
    hLine(ctx, left, width - 12, yCorr(0), "rgba(167,243,208,0.25)", [2, 3]);
    series(ctx, samples, "aftersalesCorrectionRpm", x, yCorr, COLORS.correction, { stepped: true, lineWidth: 1.8 });
  } else {
    laneFrame(ctx, left, width, corrTop, corrHeight, "корр.", "", "");
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "center";
    ctx.fillText("нет данных сервисной коррекции", (left + width) / 2, corrTop + 16);
  }

  const eventsTop = corrTop + corrHeight + 10;
  const rowHeight = 8;
  const rows = [
    ["движение", (s) => (s.speed ?? 0) > 2, "rgba(248,113,113,0.65)"],
    ["педаль", (s) => s.throttleReleased === false, COLORS.eventThrottle],
    ["A/C", (s) => s.acRequest === true, COLORS.eventAc],
    ["руль", (s) => s.powerSteeringActive === true, COLORS.eventSteer],
    ["уск.ХХ", (s) => s.acceleratedIdle === true, COLORS.eventAccel],
  ];
  rows.forEach(([label, test, color], index) => {
    const top = eventsTop + index * (rowHeight + 2);
    ctx.fillStyle = "rgba(148,163,184,0.10)";
    ctx.fillRect(left, top, width - left - 12, rowHeight);
    ctx.fillStyle = COLORS.label;
    ctx.font = "9px Segoe UI, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(label, left - 5, top + rowHeight - 1);
    for (let i = 0; i < samples.length; i++) {
      if (!test(samples[i])) continue;
      const next = samples[i + 1];
      const x0 = x(samples[i].time);
      const x1 = next ? x(next.time) : x0 + 2;
      ctx.fillStyle = color;
      ctx.fillRect(x0, top, Math.max(2, x1 - x0), rowHeight);
    }
  });

  const diagnosticEvents = (app.state.iac?.lastAnalysis?.events || [])
    .filter((event) => event.time >= t0 && event.time <= t1)
    .slice(0, 14);
  for (const event of diagnosticEvents) {
    const px = x(event.time);
    const color = event.severity === "critical"
      ? "rgba(248,113,113,0.75)"
      : event.severity === "warn"
        ? "rgba(251,191,36,0.65)"
        : event.type === "load"
          ? "rgba(96,165,250,0.55)"
          : "rgba(167,243,208,0.42)";
    ctx.strokeStyle = color;
    ctx.lineWidth = event.severity === "critical" ? 1.8 : 1.1;
    ctx.beginPath();
    ctx.moveTo(px, rpmTop);
    ctx.lineTo(px, eventsTop + rows.length * (rowHeight + 2));
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(px, rpmTop + 4, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }
  if (diagnosticEvents.length) {
    ctx.fillStyle = COLORS.label;
    ctx.font = "9px Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("вертикальные метки — события анализа", left + 170, rpmTop + 12);
  }
  durationLabel(ctx, width, height, t0, t1);
}

function drawErrorChart(samples) {
  const prepared = prepCanvas("iac-chart-error", 120);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  if (samples.length < 2) return emptyMessage(ctx, width, height, "График ошибки появится после записи");
  const left = 46;
  const { t0, t1, x } = timeX(samples, left, width);
  const deltas = samples.map((sample) => ({ time: sample.time, err: deltaOf(sample) })).filter((s) => s.err !== null);
  if (deltas.length < 2) return emptyMessage(ctx, width, height, "Нет данных цели/оборотов для ошибки");
  let maxAbs = 60;
  for (const d of deltas) maxAbs = Math.max(maxAbs, Math.abs(d.err) + 8);
  const top = 10;
  const laneHeight = height - 30;
  const yFor = yMapper(-maxAbs, maxAbs, top, laneHeight);
  laneFrame(ctx, left, width, top, laneHeight, "ошибка", `+${Math.round(maxAbs)}`, `-${Math.round(maxAbs)}`);
  hLine(ctx, left, width - 12, yFor(0), "rgba(167,243,208,0.4)", []);
  hLine(ctx, left, width - 12, yFor(25), COLORS.warn);
  hLine(ctx, left, width - 12, yFor(-25), COLORS.warn);
  hLine(ctx, left, width - 12, yFor(50), COLORS.danger);
  hLine(ctx, left, width - 12, yFor(-50), COLORS.danger);
  ctx.save();
  ctx.strokeStyle = COLORS.error;
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  let started = false;
  let lastTime = 0;
  for (const d of deltas) {
    if (started && d.time - lastTime > 3200) started = false;
    const px = x(d.time);
    const py = yFor(d.err);
    if (!started) {
      ctx.moveTo(px, py);
      started = true;
    } else {
      ctx.lineTo(px, py);
    }
    lastTime = d.time;
  }
  ctx.stroke();
  ctx.restore();
  for (const d of deltas) {
    const abs = Math.abs(d.err);
    if (abs <= 25) continue;
    ctx.fillStyle = abs > 50 ? "rgba(248,113,113,0.95)" : "rgba(251,191,36,0.9)";
    ctx.beginPath();
    ctx.arc(x(d.time), yFor(d.err), 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = COLORS.label;
  ctx.font = "9px Segoe UI, sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("жёлтые точки: |ошибка| > 25, красные: > 50 об/мин", left + 4, height - 4);
  durationLabel(ctx, width, height, t0, t1);
}

function drawInternalsChart(samples) {
  const prepared = prepCanvas("iac-chart-duty", 186);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  if (samples.length < 2) return emptyMessage(ctx, width, height, "График регулятора появится после записи");
  const left = 46;
  const { t0, t1, x } = timeX(samples, left, width);

  const laneHeight = 44;
  const gap = 10;
  let top = 10;

  const dutyRange = autoRange(samples, ["duty"], { minSpan: 10 });
  laneFrame(ctx, left, width, top, laneHeight, "RCO %", dutyRange ? dutyRange.max.toFixed(0) : "", dutyRange ? dutyRange.min.toFixed(0) : "");
  if (dutyRange) {
    series(ctx, samples, "duty", x, yMapper(dutyRange.min, dutyRange.max, top, laneHeight), COLORS.duty, { lineWidth: 1.8 });
  } else {
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "center";
    ctx.fillText("нет данных RCO (только native-профиль)", (left + width) / 2, top + laneHeight / 2);
  }
  top += laneHeight + gap;

  const adaptRange = autoRange(samples, ["adaptation"], { minSpan: 4, symmetric: true });
  laneFrame(ctx, left, width, top, laneHeight, "обуч.%", adaptRange ? adaptRange.max.toFixed(0) : "", adaptRange ? adaptRange.min.toFixed(0) : "");
  if (adaptRange) {
    const yAdapt = yMapper(adaptRange.min, adaptRange.max, top, laneHeight);
    hLine(ctx, left, width - 12, yAdapt(0), "rgba(167,243,208,0.25)", [2, 3]);
    series(ctx, samples, "adaptation", x, yAdapt, COLORS.adaptation, { lineWidth: 1.8 });
  } else {
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "center";
    ctx.fillText("нет данных обучения", (left + width) / 2, top + laneHeight / 2);
  }
  top += laneHeight + gap;

  const stepsRange = autoRange(samples, ["openSteps", "closeSteps"], { minSpan: 10 });
  laneFrame(ctx, left, width, top, laneHeight, "шаги", stepsRange ? String(Math.round(stepsRange.max)) : "", stepsRange ? String(Math.round(stepsRange.min)) : "");
  if (stepsRange) {
    const ySteps = yMapper(stepsRange.min, stepsRange.max, top, laneHeight);
    series(ctx, samples, "openSteps", x, ySteps, COLORS.openSteps, { lineWidth: 1.5 });
    series(ctx, samples, "closeSteps", x, ySteps, COLORS.closeSteps, { lineWidth: 1.5 });
    ctx.font = "9px Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillStyle = COLORS.openSteps;
    ctx.fillText("— открытие", left + 52, top + 11);
    ctx.fillStyle = COLORS.closeSteps;
    ctx.fillText("— закрытие", left + 112, top + 11);
  } else {
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = "center";
    ctx.fillText("нет данных шагов", (left + width) / 2, top + laneHeight / 2);
  }
  durationLabel(ctx, width, height, t0, t1);
}

function drawContextChart(samples) {
  const prepared = prepCanvas("iac-chart-context", 290);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  if (samples.length < 2) return emptyMessage(ctx, width, height, "Контекстные графики появятся после записи");
  const left = 46;
  const { t0, t1, x } = timeX(samples, left, width);

  const lanes = [
    { title: "лямбда", key: "o2UpstreamMv", color: COLORS.lambda, minSpan: 400, center: 450 },
    { title: "впрыск", key: "injectionMs", color: COLORS.injection, minSpan: 1.5 },
    { title: "зажиг.", key: "ignitionAdvance", color: COLORS.ignition, minSpan: 8 },
    { title: "EVAP", key: "canisterPurgeDuty", color: COLORS.evap, minSpan: 20 },
    { title: "АКБ", key: "voltage", color: COLORS.voltage, minSpan: 1.5 },
  ];
  const laneHeight = 40;
  const gap = 9;
  let top = 10;
  for (const lane of lanes) {
    const range = autoRange(samples, [lane.key], { minSpan: lane.minSpan });
    const digits = lane.key === "injectionMs" || lane.key === "voltage" ? 1 : 0;
    laneFrame(ctx, left, width, top, laneHeight, lane.title, range ? range.max.toFixed(digits) : "", range ? range.min.toFixed(digits) : "");
    if (range) {
      const yFor = yMapper(range.min, range.max, top, laneHeight);
      if (lane.center !== undefined && lane.center > range.min && lane.center < range.max) {
        hLine(ctx, left, width - 12, yFor(lane.center), "rgba(148,163,184,0.35)", [2, 3]);
      }
      series(ctx, samples, lane.key, x, yFor, lane.color, { lineWidth: 1.6 });
    } else {
      ctx.fillStyle = COLORS.label;
      ctx.textAlign = "center";
      ctx.font = "10px Segoe UI, sans-serif";
      ctx.fillText("нет данных", (left + width) / 2, top + laneHeight / 2);
    }
    top += laneHeight + gap;
  }
  durationLabel(ctx, width, height, t0, t1);
}

function drawHistogram(samples) {
  const prepared = prepCanvas("iac-chart-hist", 168);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  const idleSamples = samples.filter(isIdleSample);
  const deltas = idleSamples.map(deltaOf).filter((v) => v !== null);
  if (deltas.length < 5) return emptyMessage(ctx, width, height, "Для гистограммы нужно больше точек холостого хода");
  if (idleSamples.length < samples.length) {
    ctx.fillStyle = COLORS.label;
    ctx.font = "9px Segoe UI, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`только режим ХХ: ${idleSamples.length} из ${samples.length} точек`, width - 12, 10);
  }
  let lo = Math.min(...deltas);
  let hi = Math.max(...deltas);
  lo = Math.min(lo, -30);
  hi = Math.max(hi, 30);
  const binWidth = 5;
  const binCount = Math.max(8, Math.ceil((hi - lo) / binWidth));
  const start = Math.floor(lo / binWidth) * binWidth;
  const bins = new Array(binCount).fill(0);
  for (const value of deltas) {
    const index = clamp(Math.floor((value - start) / binWidth), 0, binCount - 1);
    bins[index]++;
  }
  const maxCount = Math.max(...bins);
  const left = 34;
  const top = 12;
  const plotHeight = height - 44;
  const plotWidth = width - left - 12;
  const barWidth = plotWidth / binCount;
  ctx.strokeStyle = COLORS.grid;
  ctx.strokeRect(left, top, plotWidth, plotHeight);
  for (let i = 0; i < binCount; i++) {
    if (!bins[i]) continue;
    const center = start + (i + 0.5) * binWidth;
    const barHeight = (bins[i] / maxCount) * (plotHeight - 6);
    ctx.fillStyle = Math.abs(center) > 50 ? "rgba(248,113,113,0.75)" : Math.abs(center) > 25 ? "rgba(251,191,36,0.75)" : "rgba(56,189,248,0.7)";
    ctx.fillRect(left + i * barWidth + 0.5, top + plotHeight - barHeight, Math.max(1, barWidth - 1), barHeight);
  }
  const xFor = (value) => left + ((value - start) / (binCount * binWidth)) * plotWidth;
  for (const mark of [-50, -25, 0, 25, 50]) {
    if (mark < start || mark > start + binCount * binWidth) continue;
    ctx.save();
    ctx.strokeStyle = mark === 0 ? "rgba(167,243,208,0.5)" : Math.abs(mark) === 25 ? COLORS.warn : COLORS.danger;
    ctx.setLineDash(mark === 0 ? [] : [3, 3]);
    ctx.beginPath();
    ctx.moveTo(xFor(mark), top);
    ctx.lineTo(xFor(mark), top + plotHeight);
    ctx.stroke();
    ctx.restore();
  }
  const meanValue = deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
  ctx.fillStyle = COLORS.label;
  ctx.font = "9px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`${Math.round(start)}`, left, top + plotHeight + 11);
  ctx.fillText(`${Math.round(start + binCount * binWidth)}`, left + plotWidth, top + plotHeight + 11);
  ctx.fillText("ошибка, об/мин", left + plotWidth / 2, top + plotHeight + 11);
  ctx.fillStyle = COLORS.text;
  ctx.textAlign = "left";
  ctx.fillText(`среднее ${meanValue >= 0 ? "+" : ""}${meanValue.toFixed(0)} об/мин · точек ${deltas.length}`, left, height - 4);
  ctx.fillStyle = "rgba(251,191,36,0.9)";
  ctx.textAlign = "right";
  ctx.fillText("смещение колокола от нуля — систематическая ошибка ХХ", width - 12, height - 4);
}

function drawScatter(samples) {
  const prepared = prepCanvas("iac-chart-scatter", 200);
  if (!prepared) return;
  const { ctx, width, height } = prepared;
  const idleScatterSamples = samples.filter(isIdleSample);
  const points = idleScatterSamples
    .map((sample, index) => ({ duty: Number(sample.duty), err: deltaOf(sample), index }))
    .filter((point) => finite(point.duty) && point.err !== null);
  if (points.length < 5) return emptyMessage(ctx, width, height, "Scatter требует native-данных RCO и оборотов в режиме ХХ");
  let dutyLo = Infinity;
  let dutyHi = -Infinity;
  let errMax = 40;
  for (const point of points) {
    dutyLo = Math.min(dutyLo, point.duty);
    dutyHi = Math.max(dutyHi, point.duty);
    errMax = Math.max(errMax, Math.abs(point.err) + 6);
  }
  if (dutyHi - dutyLo < 4) {
    const mid = (dutyHi + dutyLo) / 2;
    dutyLo = mid - 2;
    dutyHi = mid + 2;
  }
  const dutyPad = (dutyHi - dutyLo) * 0.08;
  dutyLo -= dutyPad;
  dutyHi += dutyPad;
  const left = 40;
  const top = 12;
  const plotWidth = width - left - 14;
  const plotHeight = height - 46;
  const xFor = (duty) => left + ((duty - dutyLo) / (dutyHi - dutyLo)) * plotWidth;
  const yFor = (err) => top + (1 - clamp((err + errMax) / (2 * errMax), 0, 1)) * plotHeight;
  ctx.strokeStyle = COLORS.grid;
  ctx.strokeRect(left, top, plotWidth, plotHeight);
  hLine(ctx, left, left + plotWidth, yFor(0), "rgba(167,243,208,0.4)", []);
  hLine(ctx, left, left + plotWidth, yFor(25), COLORS.warn);
  hLine(ctx, left, left + plotWidth, yFor(-25), COLORS.warn);
  const last = Math.max(1, points[points.length - 1].index);
  for (const point of points) {
    const fraction = point.index / last;
    const r = Math.round(56 + fraction * (251 - 56));
    const g = Math.round(189 - fraction * (189 - 146));
    const b = Math.round(248 - fraction * (248 - 60));
    ctx.fillStyle = `rgba(${r},${g},${b},0.55)`;
    ctx.beginPath();
    ctx.arc(xFor(point.duty), yFor(point.err), 2.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = COLORS.label;
  ctx.font = "9px Segoe UI, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`${dutyLo.toFixed(0)}%`, left, top + plotHeight + 11);
  ctx.fillText(`${dutyHi.toFixed(0)}%`, left + plotWidth, top + plotHeight + 11);
  ctx.fillText("RCO, % →", left + plotWidth / 2, top + plotHeight + 11);
  ctx.textAlign = "left";
  ctx.fillText("ошибка +", 4, top + 9);
  ctx.fillText("ошибка −", 4, top + plotHeight);
  ctx.fillStyle = COLORS.text;
  ctx.fillText("цвет точек: синие — начало записи, оранжевые — конец", left, height - 4);
}

export function drawIacCharts() {
  const container = $("iac-charts");
  if (!container) return;
  const rawSamples = Array.isArray(app.iacSamples) ? app.iacSamples : [];
  const samples = carryForwardSignals(rawSamples);
  const empty = $("iac-charts-empty");
  if (empty) empty.hidden = samples.length >= 2;
  drawRpmChart(samples);
  drawErrorChart(samples);
  drawInternalsChart(samples);
  drawContextChart(samples);
  drawHistogram(samples);
  drawScatter(samples);
}
