import { $, escapeHtml, num } from "../dom.js";
import { drawIacCharts, maybeFetchIacSamples } from "./iac-charts.js";
import { currentProfile } from "../profile-utils.js";
import { renderIacAssistant } from "../iac-assistant.js";
import { app } from "../store.js";

function value(id, text, cls = "") {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.closest(".iac-metric")?.classList.remove("good", "warn", "bad");
  if (cls) el.closest(".iac-metric")?.classList.add(cls);
}

function pct(value) {
  return value === undefined || value === null ? "—" : `${num(value * 100, 0)}%`;
}

function timeAgo(ts) {
  if (!ts) return "";
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (seconds < 5) return "только что";
  if (seconds < 60) return `${seconds} с назад`;
  return `${Math.round(seconds / 60)} мин назад`;
}

function metricClass(value, warnLow, warnHigh, invert = false) {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return "";
  const bad = invert ? Number(value) < warnLow : Number(value) > warnHigh;
  if (bad) return "bad";
  return "good";
}

function findingHtml(finding) {
  return `<div class="iac-finding ${escapeHtml(finding.severity)}"><b>${escapeHtml(finding.title)}</b><p>${escapeHtml(finding.text)}</p></div>`;
}

function confidenceLabel(confidence) {
  return confidence === "high" ? "высокая" : confidence === "medium" ? "средняя" : "низкая";
}

function healthHtml(health) {
  if (!health) return "";
  const cls = health.value >= 70 ? "good" : health.value >= 50 ? "warn" : "bad";
  const components = (health.components || []).map((component) =>
    `<div class="iac-health-component" title="${escapeHtml(component.detail)}"><span>${escapeHtml(component.title)}</span><b>${num(component.score, 0)}</b><div><i style="width:${Math.max(0, Math.min(100, component.score))}%"></i></div></div>`,
  ).join("");
  return `
    <div class="iac-health ${cls}">
      <div class="iac-health-main"><span>Индекс здоровья ХХ</span><b>${num(health.value, 0)}<small>/100</small></b><em>${escapeHtml(health.label)}</em></div>
      <div class="iac-health-components">${components}</div>
    </div>
  `;
}

function hypothesesHtml(items) {
  if (!items?.length) return "";
  return `<div class="iac-section-title">Диагностические гипотезы</div><div class="iac-hypotheses">${items.slice(0, 5).map((item) => `
    <details class="iac-hypothesis ${escapeHtml(item.confidence)}" ${item.confidence === "high" ? "open" : ""}>
      <summary><b>${escapeHtml(item.title)}</b><span>${confidenceLabel(item.confidence)} вероятность</span></summary>
      <p>${escapeHtml(item.summary)}</p>
      <div class="iac-hypothesis-cols">
        <div><h5>Улики</h5><ul>${(item.evidence || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>
        <div><h5>Что проверить</h5><ol>${(item.recommendations || []).map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ol></div>
      </div>
    </details>`).join("")}</div>`;
}

function recommendationsHtml(items) {
  if (!items?.length) return "";
  return `<div class="iac-recommendation-box"><b>Автоматические рекомендации</b><ol>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol></div>`;
}

function eventsHtml(items) {
  if (!items?.length) return "";
  return `<details class="iac-events"><summary>Журнал диагностических событий (${items.length})</summary><div>${items.slice(0, 20).map((event) => `
    <div class="iac-event ${escapeHtml(event.severity)}"><time>${new Date(event.time).toLocaleTimeString("ru-RU", { hour12: false })}</time><div><b>${escapeHtml(event.title)}</b><p>${escapeHtml(event.text)}</p></div></div>`).join("")}</div></details>`;
}

function advancedSummaryHtml(analysis) {
  const rows = [];
  if (analysis.powerQuality) {
    rows.push(["Питание", analysis.powerQuality.detail, analysis.powerQuality.assessment === "bad" ? "critical" : analysis.powerQuality.assessment === "suspicious" ? "warn" : "ok"]);
  }
  if (analysis.loadResponse?.count) {
    rows.push([
      "Реакция на нагрузку",
      `событий: ${analysis.loadResponse.count}; средний провал ${num(analysis.loadResponse.averageDipRpm, 0)} об/мин; восстановление ${num((analysis.loadResponse.averageRecoveryMs ?? 0) / 1000, 1)} с; медленных/слабых: ${analysis.loadResponse.slowCount}/${analysis.loadResponse.weakCount}`,
      analysis.loadResponse.weakCount ? "critical" : analysis.loadResponse.slowCount ? "warn" : "ok",
    ]);
  }
  if (analysis.warmup && analysis.warmup.assessment !== "unknown") {
    rows.push(["Прогрев", analysis.warmup.detail, analysis.warmup.assessment === "normal" ? "ok" : "warn"]);
  }
  if (!rows.length) return "";
  return `<div class="iac-advanced-summary">${rows.map(([title, text, cls]) => `<div class="${cls}"><b>${escapeHtml(title)}</b><span>${escapeHtml(text)}</span></div>`).join("")}</div>`;
}

function renderAnalysis(analysis) {
  const stats = analysis.stats || {};
  const rows = [
    ["Стабильность ±25", pct(stats.within25Share)],
    ["Провалы", String(stats.dropCount ?? 0)],
    ["Худший провал", stats.worstDropRpm === undefined ? "—" : `${num(stats.worstDropRpm, 0)} об/мин`],
    ["Стабильность ±50", pct(stats.within50Share)],
    ["Средняя ошибка", stats.deltaMean === undefined ? "—" : `${num(stats.deltaMean, 0)} об/мин`],
    ["Средний RCO", stats.dutyMean === undefined ? "—" : `${num(stats.dutyMean, 1)} %`],
    ["Обучение", stats.adaptationMean === undefined ? "—" : `${num(stats.adaptationMean, 1)} %`],
    ["Обороты min/max", `${num(stats.rpmMin, 0)} / ${num(stats.rpmMax, 0)}`],
    ["Напряжение", stats.voltageMean === undefined ? "—" : `${num(stats.voltageMean, 1)} В`],
    ["Температура ОЖ", stats.coolantMean === undefined ? "—" : `${num(stats.coolantMean, 0)} °C`],
    ["Впрыск", stats.injectionMsMean === undefined ? "—" : `${num(stats.injectionMsMean, 2)} мс`],
    ["Зажигание", stats.ignitionAdvanceMean === undefined ? "—" : `${num(stats.ignitionAdvanceMean, 1)}°`],
    ["Лямбда", stats.o2UpstreamMeanMv === undefined ? "—" : `${num(stats.o2UpstreamMeanMv / 1000, 2)} В`],
    ["Переключения лямбды", stats.o2UpstreamSwitchCount === undefined ? "—" : String(stats.o2UpstreamSwitchCount)],
    ["Closed loop", stats.richnessLoopActiveShare === undefined ? "—" : pct(stats.richnessLoopActiveShare)],
    ["Расход", stats.fuelConsumptionLphMean === undefined ? "—" : `${num(stats.fuelConsumptionLphMean, 2)} л/ч`],
    ["EVAP средний/max", stats.canisterPurgeDutyMean === undefined ? "—" : `${num(stats.canisterPurgeDutyMean, 0)} / ${num(stats.canisterPurgeDutyMax, 0)}%`],
    ["A/C / руль", stats.acRequestShare === undefined && stats.powerSteeringActiveShare === undefined ? "—" : `${pct(stats.acRequestShare)} / ${pct(stats.powerSteeringActiveShare)}`],
    ["Колебания", String(stats.oscillationCount ?? 0)],
    ["Валидных точек ХХ", stats.idleValidSamples === undefined ? "—" : `${stats.idleValidSamples} (${pct(stats.idleValidShare)})`],
    ["Точек", `${stats.samples ?? 0} (${analysis.source === "native" ? "native" : "OBD"})`],
  ];
  const summary = rows.map(([name, val]) => `<div><span>${escapeHtml(name)}</span><b>${escapeHtml(val)}</b></div>`).join("");
  const findings = (analysis.findings || []).map(findingHtml).join("");
  return `
    ${analysis.valid === false ? `<div class="iac-finding warn"><b>Анализ ограничен</b><p>${escapeHtml(analysis.invalidReason || "")}</p></div>` : ""}
    ${healthHtml(analysis.health)}
    <div class="iac-summary">${summary}</div>
    ${advancedSummaryHtml(analysis)}
    <div class="iac-findings">${findings}</div>
    ${hypothesesHtml(analysis.hypotheses)}
    ${recommendationsHtml(analysis.recommendations)}
    ${eventsHtml(analysis.events)}
  `;
}

function renderAction(action) {
  const details = (action.details || []).map((item) => `<div class="iac-finding info"><p>${escapeHtml(item)}</p></div>`).join("");
  return `
    <div class="iac-finding ${action.ok ? "ok" : "critical"}"><b>${escapeHtml(action.message)}</b><p>${new Date(action.finishedAt).toLocaleTimeString("ru-RU", { hour12: false })}</p></div>
    ${details ? `<div class="iac-findings" style="margin-top:7px">${details}</div>` : ""}
  `;
}

export function renderIac() {
  const card = $("iac-card");
  if (!card) return;
  const iac = app.state.iac || {};
  const live = iac.live || { circuit: {} };
  const operation = iac.operation || {};
  const profile = currentProfile();
  const configured = Boolean(profile?.iac?.native || iac.configured);

  const badge = $("iac-badge");
  if (!configured) {
    badge.textContent = "только OBD-анализ";
    badge.className = "iac-badge obd";
  } else if (live.nativeSupported === false) {
    badge.textContent = "native не отвечает";
    badge.className = "iac-badge obd";
  } else {
    badge.textContent = "Sirius/EMS native";
    badge.className = "iac-badge native";
  }

  const modeEl = $("iac-mode");
  const mode = live.idleMode;
  const modeText = {
    idle: "режим: холостой ход",
    driving: "движение — показания не про ХХ",
    throttle: "педаль/дроссель — не ХХ",
    inactive: "регуляция ХХ неактивна",
    unknown: "режим ХХ не подтверждён",
  };
  if (mode && app.state.connected && modeText[mode]) {
    modeEl.hidden = false;
    modeEl.textContent = modeText[mode];
    modeEl.className = `iac-mode ${mode === "idle" ? "good" : mode === "unknown" ? "" : "warn"}`;
  } else {
    modeEl.hidden = true;
  }

  $("iac-support-note").textContent = configured
    ? "Sirius/EMS3132: читаются заводские рамки 21 AB/21 AA/21 A9/21 A2/21 A1. Actuator test ID 83h; точечный сброс обучения RR — 11 80."
    : "Для этого профиля нет заводских команд РХХ. Доступен пассивный анализ оборотов по стандартным OBD PID, но без RCO, обучения и actuator test.";

  value("iac-target", live.targetRpm === undefined ? "—" : num(live.targetRpm, 0));
  const currentRpm = live.rpm ?? app.state.live?.rpm;
  value("iac-rpm", currentRpm === undefined ? "—" : num(currentRpm, 0));
  const delta = live.deltaRpm;
  value("iac-delta", delta === undefined ? "—" : `${delta > 0 ? "+" : ""}${num(delta, 0)}`,
    delta === undefined ? "" : Math.abs(delta) <= 25 ? "good" : Math.abs(delta) <= 60 ? "warn" : "bad");
  value("iac-duty", live.duty === undefined ? "—" : num(live.duty, 1), metricClass(live.duty, 0, 22));
  value("iac-adaptation", live.adaptation === undefined ? "—" : num(live.adaptation, 1),
    live.adaptation === undefined ? "" : Math.abs(live.adaptation) < 4 ? "good" : Math.abs(live.adaptation) < 8 ? "warn" : "bad");
  value("iac-open-steps", live.openSteps === undefined ? "—" : num(live.openSteps, 0));
  value("iac-close-steps", live.closeSteps === undefined ? "—" : num(live.closeSteps, 0));
  value("iac-active", live.idleActive === undefined ? "—" : live.idleActive ? "активна" : "неактивна", live.idleActive ? "good" : "");
  value("iac-correction", live.aftersalesCorrectionRpm === undefined ? "—" : num(live.aftersalesCorrectionRpm, 0));
  value("iac-integral", live.integral === undefined ? "—" : num(live.integral, 0));
  value("iac-throttle-released", live.throttleReleased === undefined ? "—" : live.throttleReleased ? "да" : "нет", live.throttleReleased ? "good" : live.throttleReleased === false ? "warn" : "");
  value("iac-accelerated", live.acceleratedIdle === undefined ? "—" : live.acceleratedIdle ? "да" : "нет", live.acceleratedIdle ? "warn" : "");

  const labels = {
    present: "неисправность",
    openCircuit: "обрыв",
    shortToGround: "КЗ на массу",
    shortToBattery: "КЗ на +",
    memorized: "в памяти",
  };
  for (const [key, label] of Object.entries(labels)) {
    const el = document.querySelector(`[data-circuit="${key}"]`);
    if (!el) continue;
    const val = live.circuit?.[key];
    el.textContent = `${label} ${val === undefined ? "—" : val ? "да" : "нет"}`;
    el.classList.toggle("bad", val === true);
    el.classList.toggle("ok", val === false);
  }

  const context = $("iac-context");
  const chips = [];
  if (live.injectionMs !== undefined) chips.push(["впрыск", `${num(live.injectionMs, 2)} мс`]);
  if (live.o2UpstreamMv !== undefined) chips.push(["лямбда", `${num(live.o2UpstreamMv / 1000, 3)} В`]);
  if (live.enrichmentRaw !== undefined) chips.push(["корр. смеси", `raw ${num(live.enrichmentRaw, 0)}`]);
  if (live.richnessOffsetRaw !== undefined || live.richnessGainRaw !== undefined) chips.push(["адаптация смеси", `${live.richnessOffsetRaw ?? "—"}/${live.richnessGainRaw ?? "—"}`]);
  if (live.throttlePotentiometerDeg !== undefined) chips.push(["потенц. дросселя", `${num(live.throttlePotentiometerDeg, 1)}°`]);
  if (live.closedThrottleLearnDeg !== undefined) chips.push(["обуч. закрытого", `${num(live.closedThrottleLearnDeg, 0)}°`]);
  if (live.ignitionAdvance !== undefined) chips.push(["зажигание", `${num(live.ignitionAdvance, 1)}°`]);
  if (live.canisterPurgeDuty !== undefined) chips.push(["EVAP", `${num(live.canisterPurgeDuty, 0)}%`]);
  if (live.fuelConsumptionLph !== undefined) chips.push(["расход", `${num(live.fuelConsumptionLph, 2)} л/ч`]);
  if (live.knockNoiseRaw !== undefined || live.knockCorrectionMax !== undefined) chips.push(["детонация", `сигнал ${live.knockNoiseRaw ?? "—"}, корр. ${num(live.knockCorrectionMax, 1)}°`]);
  if (live.richnessLoopActive !== undefined) chips.push(["регулировка смеси", live.richnessLoopActive ? "активна" : "неактивна", !live.richnessLoopActive]);
  if (live.acRequest !== undefined) chips.push(["кондиционер", live.acRequest ? "запрошен" : "нет", live.acRequest]);
  if (live.powerSteeringActive !== undefined) chips.push(["нагрузка руля", live.powerSteeringActive ? "да" : "нет", live.powerSteeringActive]);
  if (live.parkNeutral !== undefined) chips.push(["P/N бит ЭБУ*", live.parkNeutral ? "да" : "нет"]);
  if (live.doubleRichnessLoopActive !== undefined) chips.push(["двойная смесь", live.doubleRichnessLoopActive ? "активна" : "нет"]);
  if (live.afterIgnition !== undefined) chips.push(["+после зажигания", live.afterIgnition ? "есть" : "нет", !live.afterIgnition]);
  context.innerHTML = chips.length
    ? chips.map(([name, val, warn]) => `<span class="${warn ? "warn" : ""}">${escapeHtml(name)}: <b>${escapeHtml(val)}</b></span>`).join("")
    : "";

  const opBox = $("iac-operation");
  opBox.hidden = !operation.running && !operation.finishedAt;
  const names = {
    analysis: "Пассивный анализ РХХ",
    "output-test": "Actuator test РХХ",
    "removal-prep": "Подготовка РХХ к снятию",
    "install-prep": "Возврат штока РХХ",
    "target-test": "Активный тест реакции РХХ",
    "target-step": "Сервисная коррекция ХХ",
    "adaptation-reset": "Сброс обучения РХХ",
  };
  $("iac-op-title").textContent = names[operation.kind] || "Операция РХХ";
  $("iac-op-time").textContent = operation.startedAt
    ? `${Math.max(0, Math.round(((operation.finishedAt || Date.now()) - operation.startedAt) / 1000))} с`
    : "";
  $("iac-progress-bar").style.width = `${Math.round((operation.progress || 0) * 100)}%`;
  $("iac-op-message").textContent = operation.message || "";
  $("iac-op-command").textContent = operation.command ? `Команда: ${operation.command}` : "";
  $("btn-iac-cancel").hidden = !operation.running;

  const busy = Boolean(operation.running);
  const blocked = !app.state.connected || busy || Boolean(app.state.fan?.speed) || Boolean(app.state.scanning) || Boolean(app.state.adaptationReset?.inProgress);
  $("btn-iac-analysis").disabled = blocked;
  $("btn-iac-output-test").disabled = blocked || !configured;
  $("btn-iac-removal-prep").disabled = blocked || !configured;
  $("btn-iac-install-prep").disabled = blocked || !configured;
  $("btn-iac-target-test").disabled = blocked || !configured;
  $("btn-iac-increase").disabled = blocked || !configured;
  $("btn-iac-decrease").disabled = blocked || !configured;
  $("btn-iac-reset").disabled = blocked || !configured;

  const result = $("iac-result");
  const showAction = iac.lastAction && (!iac.lastAnalysis || iac.lastAction.finishedAt > iac.lastAnalysis.finishedAt);
  if (showAction) {
    result.innerHTML = renderAction(iac.lastAction);
  } else if (iac.lastAnalysis) {
    result.innerHTML = renderAnalysis(iac.lastAnalysis);
  } else if (iac.lastAction) {
    result.innerHTML = renderAction(iac.lastAction);
  } else {
    result.innerHTML = `<div class="iac-result-empty">Анализ ещё не выполнялся. Для жалобы на провалы запустите «Полный анализ РХХ» на прогретом работающем двигателе. ${live.readAt ? `Последние live-данные: ${timeAgo(live.readAt)}.` : ""}</div>`;
  }

  maybeFetchIacSamples();
  renderIacAssistant();
}
