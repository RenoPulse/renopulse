import { LIVE_DEFS } from "../constants.js";
import { $, escapeHtml, num } from "../dom.js";
import { currentProfile } from "../profile-utils.js";
import { app } from "../store.js";

export function renderDtc() {
  const dtcs = app.state.dtcs || { stored: [], pending: [], permanent: [] };
  const all = [...dtcs.stored, ...dtcs.pending, ...dtcs.permanent];
  const count = $("dtc-count");
  const unsupported = dtcs.supported === false;
  count.textContent = unsupported ? "—" : String(all.length);
  count.classList.toggle("zero", unsupported || all.length === 0);

  const list = $("dtc-list");
  list.innerHTML = "";
  if (!all.length && unsupported) {
    list.className = "dtc-list empty";
    list.textContent = dtcs.readAt
      ? "ЭБУ не поддерживает стандартное чтение DTC (03/18 отклонены) — наличие ошибок по этому ответу определить нельзя"
      : "ЭБУ не поддерживает стандартное чтение DTC";
    return;
  }
  if (!all.length) {
    list.className = "dtc-list empty";
    list.textContent = dtcs.readAt ? "Коды неисправностей не найдены" : "Коды ещё не считаны";
    return;
  }
  list.className = "dtc-list";

  const groups = [
    ["Сохранённые", dtcs.stored],
    ["Ожидающие", dtcs.pending],
    ["Постоянные", dtcs.permanent],
  ];
  for (const [title, items] of groups) {
    if (!items || !items.length) continue;
    const header = document.createElement("div");
    header.className = "dtc-group";
    header.textContent = title;
    list.appendChild(header);
    for (const dtc of items) {
      const item = document.createElement("div");
      item.className = "dtc-item";
      const code = document.createElement("span");
      code.className = "dtc-code";
      code.textContent = dtc.code;
      const body = document.createElement("div");
      body.className = "dtc-body";
      const desc = document.createElement("div");
      desc.className = "dtc-desc";
      desc.textContent = dtc.description;
      const kind = document.createElement("div");
      kind.className = "dtc-kind";
      kind.textContent = `raw ${dtc.raw}`;
      body.append(desc, kind);
      item.append(code, body);
      list.appendChild(item);
    }
  }
}

export function adaptationResetConfig() {
  const cfg = currentProfile()?.adaptationReset;
  if (!cfg || !Array.isArray(cfg.commands) || !cfg.commands.length) return null;
  return cfg;
}

export function renderAdaptationReset() {
  const cfg = adaptationResetConfig();
  const info = app.state.adaptationReset || {};
  const running = app.adaptationResetBusy || Boolean(info.inProgress);
  const badge = $("adapt-badge");
  const hint = $("adapt-hint");
  const cmdEl = $("adapt-cmd");
  const statusEl = $("adapt-status");
  const button = $("btn-adapt-reset");
  if (!badge || !button) return;

  if (running) {
    badge.textContent = "выполняется";
    badge.classList.remove("zero");
  } else if (info.lastAt && info.lastOk === true) {
    badge.textContent = "сброшены";
    badge.classList.remove("zero");
  } else if (info.lastAt && info.lastOk === false) {
    badge.textContent = "ошибка";
    badge.classList.remove("zero");
  } else {
    badge.textContent = "—";
    badge.classList.add("zero");
  }

  hint.textContent = cfg
    ? cfg.description || "Сброс обученных значений двигателя по команде профиля."
    : "Для выбранного профиля команда сброса адаптаций не настроена.";
  cmdEl.hidden = !cfg;
  cmdEl.textContent = cfg ? `Команды: ${cfg.commands.join("  →  ")}` : "";

  button.disabled =
    !app.state.connected ||
    !cfg ||
    running ||
    Boolean(app.state.fan?.speed) ||
    Boolean(app.state.scanning);
  button.textContent = running ? "Сброс адаптаций выполняется…" : "Сбросить адаптации";

  statusEl.hidden = !info.lastMessage;
  statusEl.className = "adapt-status" + (info.lastOk === true ? " ok" : info.lastOk === false ? " bad" : "");
  statusEl.textContent = info.lastMessage || "";
}

export function renderDiagnostics() {
  const monitor = app.state.monitor || { mil: null, readiness: [], readAt: null };
  const mil = $("mil-state");
  if (monitor.mil === null || monitor.mil === undefined) {
    mil.textContent = "не считано";
    mil.className = "";
  } else {
    mil.textContent = monitor.mil ? "включена" : "выключена";
    mil.className = monitor.mil ? "bad" : "ok";
  }

  const supported = (monitor.readiness || []).filter((item) => item.supported);
  const incomplete = supported.filter((item) => item.complete === false);
  const readiness = $("readiness-state");
  if (!monitor.readAt) {
    readiness.textContent = "не считано";
    readiness.className = "";
  } else if (!supported.length) {
    readiness.textContent = "ЭБУ не сообщил";
    readiness.className = "";
  } else {
    readiness.textContent = incomplete.length
      ? `не готовы: ${incomplete.length}/${supported.length}`
      : `готовы все (${supported.length})`;
    readiness.className = incomplete.length ? "warn" : "ok";
    readiness.title = incomplete.length
      ? incomplete.map((item) => item.name).join(", ")
      : supported.map((item) => item.name).join(", ");
  }

  const freezeBox = $("freeze-box");
  const freeze = app.state.freezeFrame || { dtc: null, values: {} };
  if (!freeze.dtc) {
    freezeBox.hidden = true;
    freezeBox.innerHTML = "";
    return;
  }

  const rows = LIVE_DEFS
    .filter((def) => freeze.values?.[def.key] !== undefined)
    .map((def) => {
      const value = freeze.values[def.key];
      return `<div><span>${escapeHtml(def.name)}</span><b>${num(value, def.digits)} ${escapeHtml(def.unit)}</b></div>`;
    })
    .join("");
  freezeBox.hidden = false;
  freezeBox.innerHTML = `
    <div class="freeze-title">Freeze frame <span class="mono">${escapeHtml(freeze.dtc)}</span></div>
    ${rows || '<div class="freeze-empty">ЭБУ не вернул значения стандартных PID</div>'}
  `;
}

export function renderRecording() {
  const recording = app.state.recording || { active: false, samples: 0 };
  const button = $("btn-record-toggle");
  const status = $("record-status");
  button.classList.toggle("recording", Boolean(recording.active));
  button.textContent = recording.active ? "■ Остановить" : "● Запись CSV";
  button.disabled = !app.state.connected && !recording.active;
  status.textContent = recording.active
    ? `запись · ${recording.samples} точек`
    : recording.samples
      ? `готово · ${recording.samples} точек`
      : "не записывается";
  status.classList.toggle("on", Boolean(recording.active));
}
