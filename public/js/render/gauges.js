import { $, clamp } from "../dom.js";
import { app } from "../store.js";

export function buildTicks(id) {
  const group = $(id);
  if (!group) return;
  const ns = "http://www.w3.org/2000/svg";
  group.innerHTML = "";
  for (let i = 0; i <= 8; i++) {
    const angle = ((135 + (270 * i) / 8) * Math.PI) / 180;
    const inner = 61;
    const outer = i % 2 === 0 ? 71 : 67;
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", (100 + inner * Math.cos(angle)).toFixed(2));
    line.setAttribute("y1", (100 + inner * Math.sin(angle)).toFixed(2));
    line.setAttribute("x2", (100 + outer * Math.cos(angle)).toFixed(2));
    line.setAttribute("y2", (100 + outer * Math.sin(angle)).toFixed(2));
    if (i % 2 === 0) line.classList.add("major");
    group.appendChild(line);
  }
}

export function setArc(id, fraction) {
  const el = $(id);
  if (!el) return;
  el.style.strokeDashoffset = String(100 - clamp(fraction, 0, 1) * 100);
}

export function setNeedle(id, fraction) {
  const el = $(id);
  if (!el) return;
  const angle = -135 + 270 * clamp(fraction, 0, 1);
  el.style.transform = `rotate(${angle}deg)`;
}

export function renderGauges() {
  const live = app.state.live || {};

  const coolant = Number(live.coolant);
  const hasCoolant = Number.isFinite(coolant) && live.coolant !== undefined;
  setArc("coolant-arc", hasCoolant ? coolant / 120 : 0);
  setNeedle("coolant-needle", hasCoolant ? coolant / 120 : 0);
  $("coolant-value").textContent = hasCoolant ? Math.round(coolant) : "—";
  $("coolant-arc").classList.toggle("hot", hasCoolant && coolant > 100);
  const coolantState = $("coolant-state");
  if (!hasCoolant) {
    coolantState.textContent = "нет данных";
    coolantState.className = "gauge-state";
  } else if (coolant < 55) {
    coolantState.textContent = "прогрев";
    coolantState.className = "gauge-state warn";
  } else if (coolant <= 100) {
    coolantState.textContent = "норма";
    coolantState.className = "gauge-state ok";
  } else {
    coolantState.textContent = "перегрев";
    coolantState.className = "gauge-state bad";
  }

  const rpm = Number(live.rpm);
  const hasRpm = Number.isFinite(rpm) && live.rpm !== undefined;
  setArc("rpm-arc", hasRpm ? rpm / 7000 : 0);
  setNeedle("rpm-needle", hasRpm ? rpm / 7000 : 0);
  $("rpm-value").textContent = hasRpm ? Math.round(rpm) : "—";
  const rpmState = $("rpm-state");
  if (!hasRpm) {
    rpmState.textContent = "нет данных";
    rpmState.className = "gauge-state";
  } else if (rpm < 50) {
    rpmState.textContent = "двигатель заглушён";
    rpmState.className = "gauge-state";
  } else if (rpm < 900) {
    rpmState.textContent = "холостой ход";
    rpmState.className = "gauge-state ok";
  } else {
    rpmState.textContent = "работает";
    rpmState.className = "gauge-state warn";
  }

  const voltage = Number(live.voltage ?? app.state.adapter?.voltage);
  const hasVoltage = Number.isFinite(voltage) && voltage > 0;
  $("voltage-value").textContent = hasVoltage ? voltage.toFixed(1) : "—";
  $("voltage-bar").style.width = hasVoltage
    ? `${clamp(((voltage - 10) / 5) * 100, 0, 100)}%`
    : "0%";
  const voltageHint = $("voltage-hint");
  if (!hasVoltage) {
    voltageHint.textContent = "нет данных";
  } else if (voltage < 11.6) {
    voltageHint.textContent = "низкое — проверьте АКБ";
  } else if (voltage < 13.2) {
    voltageHint.textContent = "норма (зажигание включено)";
  } else {
    voltageHint.textContent = "зарядка идёт";
  }

  $("fuel-value").textContent = Number.isFinite(Number(live.throttle))
    ? `${Math.round(Number(live.throttle))} %`
    : "—";
  $("speed-value").textContent = Number.isFinite(Number(live.speed))
    ? `${Math.round(Number(live.speed))} км/ч`
    : "—";
}
