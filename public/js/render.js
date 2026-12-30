import { $, escapeHtml, toast } from "./dom.js";
import { currentProfile } from "./profile-utils.js";
import { app } from "./store.js";
import { collectChartSample } from "./render/chart.js";
import { renderConnectionButton } from "./render/connection.js";
import {
  renderAdaptationReset,
  renderDiagnostics,
  renderDtc,
  renderRecording,
} from "./render/diagnostics.js";
import { renderFan } from "./render/fan.js";
import { renderGauges } from "./render/gauges.js";
import {
  renderHardwareButton,
  renderHardwareTest,
  renderProfileDetectButton,
} from "./render/hardware.js";
import { renderIac } from "./render/iac.js";
import { renderLive } from "./render/live.js";
import { renderLogs } from "./render/logs.js";
import { renderPorts } from "./render/ports.js";
import { renderFanIds, renderProfiles, updateProfileHint } from "./render/profiles.js";

export function renderServerStatus(online) {
  if (!online) {
    const pill = $("pill-conn");
    pill.className = "pill danger";
    pill.querySelector("span").textContent = "Нет связи с сервером";
  } else {
    renderState();
  }
}

export function setBusy(value) {
  app.busy = value;
  renderConnectionButton();
  renderHardwareButton();
  renderProfileDetectButton();
}

export function renderState() {
  const pill = $("pill-conn");
  if (app.state.connecting) {
    pill.className = "pill busy";
    pill.querySelector("span").textContent = "Подключение…";
  } else if (app.state.connected) {
    pill.className = "pill online";
    pill.querySelector("span").textContent = app.state.demo ? "Демо-стенд" : "Подключено";
  } else if (app.state.error) {
    pill.className = "pill danger";
    pill.querySelector("span").textContent = "Ошибка подключения";
  } else {
    pill.className = "pill";
    pill.querySelector("span").textContent = "Не подключено";
  }

  const voltage = Number(app.state.live?.voltage ?? app.state.adapter?.voltage);
  $("pill-voltage").querySelector("b").textContent =
    Number.isFinite(voltage) && voltage > 0 ? `${voltage.toFixed(1)} В` : "—";
  $("pill-protocol").querySelector("b").textContent =
    app.state.adapter?.protocol?.replace(/^AUTO,\s*/i, "") || "—";

  $("ecu-vin").textContent = app.state.vin || "—";
  $("ecu-name").textContent = app.state.ecu?.name || "—";
  $("ecu-addr").textContent = app.state.ecu?.address ? `0x${app.state.ecu.address}` : "—";
  $("ecu-adapter").textContent = app.state.adapter?.name
    ? `${app.state.adapter.name}${app.state.baudRate ? ` · ${app.state.baudRate}` : ""}`
    : "—";

  const note = $("conn-note");
  if (app.state.connected) {
    note.className = "conn-note ok";
    note.innerHTML = `<span class="dot small"></span> Связь установлена${app.state.demo ? " (демо)" : ""}`;
  } else if (app.state.connecting) {
    note.className = "conn-note warn";
    note.innerHTML = '<span class="dot small"></span> Идёт инициализация адаптера…';
  } else if (app.state.error) {
    note.className = "conn-note warn";
    note.innerHTML = `<span class="dot small"></span> ${escapeHtml(app.state.error)}`;
  } else {
    note.className = "conn-note";
    note.innerHTML = '<span class="dot small"></span> Зажигание включено, двигатель заглушён';
  }

  if (app.state.error && app.state.error !== app.lastError) {
    app.lastError = app.state.error;
    toast(app.state.error, "error", 8000);
  }
  if (!app.state.error) app.lastError = "";

  renderConnectionButton();
  renderHardwareButton();
  renderHardwareTest();
  renderGauges();
  renderLive();
  collectChartSample();
  renderDtc();
  renderDiagnostics();
  renderAdaptationReset();
  renderRecording();
  if (currentProfile() !== app.renderedProfile) {
    updateProfileHint();
    renderFanIds();
  }
  renderFan();
  renderIac();
  $("btn-scan").disabled = !app.state.connected || app.state.demo;
  $("btn-dtc-read").disabled = !app.state.connected;
  $("btn-dtc-clear").disabled = !app.state.connected;
  $("btn-identity").disabled = !app.state.connected;
  $("btn-raw-send").disabled = !app.state.connected;
  $("raw-input").disabled = !app.state.connected;
}

export function renderAll() {
  renderProfiles();
  renderPorts();
  renderState();
  renderLogs();
}

export { loadPorts, renderPorts, updateModeBadge } from "./render/ports.js";
export { renderProfiles, updateProfileHint, renderFanIds } from "./render/profiles.js";
export { buildTicks, renderGauges } from "./render/gauges.js";
export { buildLiveRows, renderLive } from "./render/live.js";
export { collectChartSample, drawChart } from "./render/chart.js";
export {
  adaptationResetConfig,
  renderAdaptationReset,
  renderDiagnostics,
  renderDtc,
  renderRecording,
} from "./render/diagnostics.js";
export { renderFan } from "./render/fan.js";
export { renderIac } from "./render/iac.js";
export { drawIacCharts, maybeFetchIacSamples } from "./render/iac-charts.js";
export {
  renderHardwareButton,
  renderHardwareTest,
  renderProfileDetect,
  renderProfileDetectButton,
} from "./render/hardware.js";
export { renderConnectionButton } from "./render/connection.js";
export { appendLog, renderLogs } from "./render/logs.js";
