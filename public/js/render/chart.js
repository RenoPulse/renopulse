import { CHART_MAX_SAMPLES } from "../constants.js";
import { $, clamp } from "../dom.js";
import { app } from "../store.js";

export function collectChartSample() {
  if (!app.state.connected) {
    drawChart();
    return;
  }
  const now = Date.now();
  if (now - app.lastChartSampleAt < 1000) return;
  app.lastChartSampleAt = now;

  const live = app.state.live || {};
  const numeric = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
  app.chartSamples.push({
    t: now,
    coolant: numeric(live.coolant),
    voltage: numeric(live.voltage ?? app.state.adapter?.voltage),
    fan: Number(app.state.fan?.speed || 0),
  });
  if (app.chartSamples.length > CHART_MAX_SAMPLES) {
    app.chartSamples.splice(0, app.chartSamples.length - CHART_MAX_SAMPLES);
  }
  drawChart();
}

export function drawChart() {
  const canvas = $("live-chart");
  if (!canvas) return;
  const width = Math.max(280, Math.floor(canvas.getBoundingClientRect().width));
  const height = 178;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
  }
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "rgba(255,255,255,0.018)";
  ctx.fillRect(0, 0, width, height);

  if (app.chartSamples.length < 2) {
    ctx.fillStyle = "#6f7f95";
    ctx.font = "12px Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("График появится после нескольких секунд опроса", width / 2, height / 2);
    return;
  }

  const left = 44;
  const right = 12;
  const plotWidth = width - left - right;
  const t0 = app.chartSamples[0].t;
  const t1 = Math.max(app.chartSamples[app.chartSamples.length - 1].t, t0 + 1000);
  const x = (time) => left + ((time - t0) / (t1 - t0)) * plotWidth;
  const yFor = (value, min, max, top, laneHeight) =>
    top + (1 - clamp((value - min) / (max - min), 0, 1)) * laneHeight;

  function lane(top, laneHeight, title, minText, maxText) {
    ctx.strokeStyle = "rgba(148,163,184,0.18)";
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, plotWidth, laneHeight);
    ctx.fillStyle = "#66788f";
    ctx.font = "10px Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(title, 6, top + 11);
    ctx.textAlign = "right";
    ctx.fillText(maxText, left - 5, top + 10);
    ctx.fillText(minText, left - 5, top + laneHeight);
    for (const fraction of [0.5]) {
      const y = top + laneHeight * fraction;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotWidth, y);
      ctx.strokeStyle = "rgba(148,163,184,0.09)";
      ctx.stroke();
    }
  }

  lane(14, 66, "ОЖ", "40", "120");
  lane(96, 48, "АКБ", "10", "15");

  function dashedLimit(value, min, max, top, laneHeight, color) {
    const y = yFor(value, min, max, top, laneHeight);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + plotWidth, y);
    ctx.stroke();
    ctx.restore();
  }

  dashedLimit(100, 40, 120, 14, 66, "rgba(248,113,113,0.42)");
  dashedLimit(11, 10, 15, 96, 48, "rgba(251,191,36,0.42)");

  function drawLine(key, min, max, top, laneHeight, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (const sample of app.chartSamples) {
      if (sample[key] === null) {
        started = false;
        continue;
      }
      const px = x(sample.t);
      const py = yFor(sample[key], min, max, top, laneHeight);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
  }

  drawLine("coolant", 40, 120, 14, 66, "#fb7185");
  drawLine("voltage", 10, 15, 96, 48, "#38bdf8");

  const stripTop = 158;
  const stripHeight = 9;
  ctx.fillStyle = "rgba(148,163,184,0.10)";
  ctx.fillRect(left, stripTop, plotWidth, stripHeight);
  for (let i = 0; i < app.chartSamples.length; i++) {
    const sample = app.chartSamples[i];
    if (!sample.fan) continue;
    const next = app.chartSamples[i + 1];
    const x0 = x(sample.t);
    const x1 = next ? x(next.t) : x(sample.t) + Math.max(2, plotWidth / CHART_MAX_SAMPLES);
    ctx.fillStyle = sample.fan === 2 ? "rgba(248,113,113,0.78)" : "rgba(251,191,36,0.72)";
    ctx.fillRect(x0, stripTop, Math.max(2, x1 - x0), stripHeight);
  }

  ctx.fillStyle = "#66788f";
  ctx.font = "10px Segoe UI, sans-serif";
  ctx.textAlign = "right";
  const minutes = Math.max(1, Math.round((t1 - t0) / 60000));
  ctx.fillText(`последние ${minutes} мин`, width - 12, height - 3);
}
