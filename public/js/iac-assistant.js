import { api } from "./api.js";
import { $, escapeHtml, num, toast } from "./dom.js";
import { app } from "./store.js";

const SNAPSHOT_STORAGE = "renopulse.iac.snapshots.v1";
const MAX_SNAPSHOTS = 40;

const SCENARIOS = {
  basic: {
    title: "Базовая диагностика",
    steps: [
      {
        kind: "note",
        title: "Подготовка",
        text: "Поставьте автомобиль на стояночный тормоз, прогрейте двигатель до 80–90 °C, выключите фары, обогревы и кондиционер. Педаль газа не трогайте.",
      },
      {
        kind: "analysis",
        label: "Базовый замер",
        seconds: 30,
        title: "Замер спокойного холостого хода",
        text: "Сейчас будет выполнен пассивный замер на 30 секунд. Не трогайте педали, руль и электропотребители.",
      },
      {
        kind: "done",
        title: "Готово",
        text: "Посмотрите индекс здоровья, гипотезы и рекомендации. Сохраните результат как эталон или как снимок «до» перед обслуживанием.",
      },
    ],
  },
  load: {
    title: "Тест реакции на нагрузку",
    steps: [
      {
        kind: "note",
        title: "Подготовка базового замера",
        text: "Двигатель должен быть прогрет. Сначала выключите все потребители: фары, обогрев стекла, вентилятор отопителя и кондиционер.",
      },
      {
        kind: "analysis",
        label: "Без нагрузки",
        seconds: 30,
        title: "Фаза 1 — без нагрузки",
        text: "Идёт базовый замер без потребителей. Не трогайте педаль газа и руль.",
      },
      {
        kind: "note",
        title: "Включите нагрузку",
        text: "Включите ближний/дальний свет, обогрев заднего стекла и вентилятор отопителя на максимум. Если безопасно и руль не упирается, можно кратко повернуть руль. Затем нажмите «Дальше».",
      },
      {
        kind: "analysis",
        label: "С нагрузкой",
        seconds: 30,
        title: "Фаза 2 — с нагрузкой",
        text: "Идёт замер с включёнными потребителями. Не меняйте нагрузку до конца фазы.",
      },
      {
        kind: "done",
        title: "Сравнение готово",
        text: "Мастер сравнил фазы. Нормально: небольшой кратковременный провал и возврат к цели за 1–3 секунды. После завершения выключите лишние потребители.",
      },
    ],
  },
  cold: {
    title: "Холодный запуск и прогрев",
    steps: [
      {
        kind: "note",
        title: "Условия холодного теста",
        text: "Двигатель должен быть холодным, желательно после ночной стоянки. Подключитесь заранее, затем запустите двигатель и не трогайте педаль газа.",
      },
      {
        kind: "analysis",
        label: "Холодный прогрев",
        seconds: 120,
        title: "Запись первых минут прогрева",
        text: "Идёт двухминутная запись. Смотрите снижение целевых оборотов, рост температуры и исчезновение нестабильности по мере прогрева.",
      },
      {
        kind: "done",
        title: "Готово",
        text: "Если нестабильность остаётся после 80–90 °C, это уже не объясняется холодным пуском. Сравните результат с прогретым базовым замером.",
      },
    ],
  },
  relearn: {
    title: "Сброс и переобучение РХХ",
    steps: [
      {
        kind: "note",
        title: "Перед сбросом",
        text: "Выполняйте процедуру после чистки/замены РХХ или дросселя. Зажигание включено, двигатель заглушён, автомобиль стоит на месте.",
      },
      {
        kind: "action",
        action: "adaptation-reset",
        title: "Сброс обучения",
        text: "Нажмите «Сбросить обучение РХХ» в блоке управления ниже и подтвердите операцию. После успешного завершения вернитесь сюда и нажмите «Дальше».",
      },
      {
        kind: "note",
        title: "Пауза и прогрев",
        text: "Выключите зажигание на 10–15 секунд. Затем запустите двигатель, выключите потребители и прогрейте до 80–90 °C, не трогая педаль газа.",
      },
      {
        kind: "analysis",
        label: "Контроль переобучения",
        seconds: 60,
        title: "Проверка стабильного холостого хода",
        text: "Идёт минутная проверка после переобучения. Двигатель должен спокойно работать без нажатий на педаль.",
      },
      {
        kind: "done",
        title: "Переобучение проверено",
        text: "Сравните этот результат со снимком до сброса. Если индекс не улучшился, причина обычно не в обученном смещении, а в механике, подсосе, смеси или питании.",
      },
    ],
  },
};

let wizard = {
  scenario: null,
  stepIndex: 0,
  status: "idle",
  operationStartedAt: null,
  measurements: [],
  error: null,
  startedAt: null,
};

let snapshots = loadSnapshots();
let offlineAnalysis = null;

function loadSnapshots() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SNAPSHOT_STORAGE) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => item?.analysis?.stats) : [];
  } catch {
    return [];
  }
}

function persistSnapshots() {
  localStorage.setItem(SNAPSHOT_STORAGE, JSON.stringify(snapshots.slice(0, MAX_SNAPSHOTS)));
}

function currentScenario() {
  return wizard.scenario ? SCENARIOS[wizard.scenario] : null;
}

function currentStep() {
  return currentScenario()?.steps[wizard.stepIndex] || null;
}

function resetWizard() {
  wizard = {
    scenario: null,
    stepIndex: 0,
    status: "idle",
    operationStartedAt: null,
    measurements: [],
    error: null,
    startedAt: null,
  };
  renderIacAssistant();
}

function enterWizardStep() {
  const step = currentStep();
  if (!step) {
    wizard.status = "complete";
    return;
  }
  wizard.error = null;
  wizard.operationStartedAt = null;
  if (step.kind === "analysis") {
    wizard.status = "starting";
    api("/api/iac/analysis/start", { seconds: step.seconds })
      .then((data) => {
        wizard.operationStartedAt = data.state?.iac?.operation?.startedAt ?? Date.now();
        wizard.status = "running";
        renderIacAssistant();
      })
      .catch((error) => {
        wizard.status = "error";
        wizard.error = error.message;
        renderIacAssistant();
      });
  } else if (step.kind === "done") {
    wizard.status = "complete";
  } else {
    wizard.status = "waiting";
  }
}

function startWizard() {
  const key = $("iac-wizard-scenario")?.value || "basic";
  wizard = {
    scenario: key,
    stepIndex: 0,
    status: "starting",
    operationStartedAt: null,
    measurements: [],
    error: null,
    startedAt: Date.now(),
  };
  enterWizardStep();
  renderIacAssistant();
}

function advanceWizard() {
  if (!wizard.scenario) return;
  wizard.stepIndex++;
  enterWizardStep();
  renderIacAssistant();
}

function nextWizard() {
  const step = currentStep();
  if (!step) return;
  if (step.kind === "action") {
    const action = app.state.iac?.lastAction;
    if (!action || action.kind !== step.action || !action.ok || action.finishedAt < (wizard.startedAt || 0)) {
      toast("Сначала выполните сброс обучения РХХ кнопкой в блоке управления", "warn");
      return;
    }
  }
  advanceWizard();
}

function captureFinishedAnalysis() {
  if (wizard.status !== "running" || !wizard.operationStartedAt) return;
  const operation = app.state.iac?.operation || {};
  if (!operation.finishedAt || operation.startedAt !== wizard.operationStartedAt) return;
  const analysis = app.state.iac?.lastAnalysis;
  const step = currentStep();
  if (analysis && step?.kind === "analysis") {
    wizard.measurements.push({ label: step.label || step.title, analysis });
  }
  if (operation.phase === "Ошибка" || operation.phase === "Отменено") {
    wizard.status = "error";
    wizard.error = operation.message || "Замер не завершён";
    return;
  }
  advanceWizard();
}

function metric(value, digits = 0, unit = "") {
  return value === undefined || value === null || !Number.isFinite(Number(value))
    ? "—"
    : `${num(value, digits)}${unit}`;
}

function signedDelta(value, digits = 0, unit = "") {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return "—";
  return `${value > 0 ? "+" : ""}${num(value, digits)}${unit}`;
}

function analysisName(analysis) {
  if (!analysis) return "—";
  return new Date(analysis.finishedAt).toLocaleString("ru-RU", { hour12: false });
}

function comparisonRows(a, b) {
  const defs = [
    ["Индекс здоровья", (x) => x?.health?.value, 0, "", true],
    ["Стабильность ±25", (x) => x?.stats?.within25Share === undefined ? undefined : x.stats.within25Share * 100, 0, "%", true],
    ["Провалы", (x) => x?.stats?.dropCount, 0, "", false],
    ["Колебания", (x) => x?.stats?.oscillationCount, 0, "", false],
    ["Средняя ошибка", (x) => Math.abs(x?.stats?.deltaMean ?? NaN), 0, " об/мин", false],
    ["Средний RCO", (x) => x?.stats?.dutyMean, 1, "%", null],
    ["Обучение", (x) => Math.abs(x?.stats?.adaptationMean ?? NaN), 1, "%", false],
    ["Напряжение", (x) => x?.stats?.voltageMean, 1, " В", true],
    ["Слабых реакций на нагрузку", (x) => x?.loadResponse?.weakCount ?? 0, 0, "", false],
    ["Медленных реакций", (x) => x?.loadResponse?.slowCount ?? 0, 0, "", false],
  ];
  return defs.map(([label, getter, digits, unit, higherBetter]) => {
    const av = getter(a);
    const bv = getter(b);
    const valid = Number.isFinite(Number(av)) && Number.isFinite(Number(bv));
    const delta = valid ? bv - av : undefined;
    let cls = "";
    if (valid && higherBetter !== null && Math.abs(delta) > 0.001) {
      const improved = higherBetter ? delta > 0 : delta < 0;
      cls = improved ? "good" : "bad";
    }
    return `<div class="compare-row ${cls}"><span>${escapeHtml(label)}</span><b>${metric(av, digits, unit)}</b><b>${metric(bv, digits, unit)}</b><em>${valid ? signedDelta(delta, digits, unit) : "—"}</em></div>`;
  }).join("");
}

export function comparisonHtml(a, b, titleA = "А / до", titleB = "B / после") {
  if (!a || !b) {
    return `<div class="iac-result-empty">Выберите два снимка для сравнения. Удобный порядок: слева «до», справа «после».</div>`;
  }
  return `
    <div class="compare-head"><span>Показатель</span><b>${escapeHtml(titleA)}</b><b>${escapeHtml(titleB)}</b><em>Δ</em></div>
    ${comparisonRows(a, b)}
    <div class="compare-note">А: ${escapeHtml(analysisName(a))}; B: ${escapeHtml(analysisName(b))}. Зелёная Δ — изменение в лучшую сторону, красная — ухудшение.</div>
  `;
}

function analysisOverviewHtml(analysis) {
  if (!analysis) return "";
  const hypotheses = (analysis.hypotheses || []).slice(0, 3).map((item) =>
    `<div class="iac-hypothesis ${escapeHtml(item.confidence)}"><b>${escapeHtml(item.title)}</b><span>${escapeHtml(item.confidence === "high" ? "высокая вероятность" : item.confidence === "medium" ? "средняя вероятность" : "низкая вероятность")}</span><p>${escapeHtml(item.summary)}</p></div>`,
  ).join("");
  const recommendations = (analysis.recommendations || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  return `
    <div class="offline-analysis-summary">
      <h4>Результат анализа — индекс ${metric(analysis.health?.value, 0)}/100 (${escapeHtml(analysis.health?.label || "—")})</h4>
      ${hypotheses ? `<div class="iac-hypotheses">${hypotheses}</div>` : ""}
      ${recommendations ? `<ol class="iac-recommendations">${recommendations}</ol>` : ""}
    </div>
  `;
}

function snapshotLabel(snapshot) {
  return `${snapshot.baseline ? "★ " : ""}${snapshot.label} · ${new Date(snapshot.createdAt).toLocaleDateString("ru-RU")} ${new Date(snapshot.createdAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}

function fillSnapshotSelect(id, preferred) {
  const select = $(id);
  if (!select) return "";
  const previous = preferred ?? select.value;
  select.innerHTML = `<option value="">— не выбран —</option>` + snapshots.map((item) =>
    `<option value="${escapeHtml(item.id)}">${escapeHtml(snapshotLabel(item))}</option>`,
  ).join("");
  if (snapshots.some((item) => item.id === previous)) select.value = previous;
  return select.value;
}

function snapshotById(id) {
  return snapshots.find((item) => item.id === id) || null;
}

function addSnapshot(analysis, label, { baseline = false, origin = "live" } = {}) {
  if (!analysis?.stats) throw new Error("Нет завершённого анализа для сохранения");
  const signature = `${analysis.startedAt}:${analysis.finishedAt}`;
  let item = snapshots.find((snapshot) => snapshot.signature === signature);
  if (!item) {
    item = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      signature,
      createdAt: Date.now(),
      label: "",
      baseline: false,
      origin,
      profileId: app.state.profileId || null,
      vin: app.state.vin || null,
      analysis,
    };
    snapshots.unshift(item);
  }
  item.label = label?.trim() || item.label || new Date(analysis.finishedAt).toLocaleString("ru-RU", { hour12: false });
  item.origin = origin;
  item.analysis = analysis;
  if (baseline) {
    for (const snapshot of snapshots) snapshot.baseline = false;
    item.baseline = true;
  }
  snapshots = snapshots.slice(0, MAX_SNAPSHOTS);
  persistSnapshots();
  return item;
}

function saveCurrentSnapshot(baseline = false) {
  const analysis = app.state.iac?.lastAnalysis;
  if (!analysis) {
    toast("Сначала выполните анализ РХХ", "warn");
    return;
  }
  const fallback = baseline ? "Эталон" : analysis.health?.label || "Снимок ХХ";
  const item = addSnapshot(analysis, $("iac-snapshot-label")?.value || fallback, { baseline });
  toast(baseline ? `Эталон сохранён: ${item.label}` : `Снимок сохранён: ${item.label}`, "ok");
  renderIacAssistant();
}

function compareSelected() {
  const a = snapshotById($("iac-snapshot-a")?.value)?.analysis;
  const b = snapshotById($("iac-snapshot-b")?.value)?.analysis;
  const box = $("iac-comparison");
  if (!box) return;
  box.innerHTML = comparisonHtml(a, b, snapshotById($("iac-snapshot-a")?.value)?.label || "А / до", snapshotById($("iac-snapshot-b")?.value)?.label || "B / после");
}

function exportSnapshots() {
  if (!snapshots.length) {
    toast("Библиотека снимков пуста", "warn");
    return;
  }
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: Date.now(), snapshots }, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `renopulse-iac-snapshots-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function importSnapshots(file) {
  try {
    const parsed = JSON.parse(await file.text());
    const incoming = Array.isArray(parsed) ? parsed : parsed.snapshots;
    if (!Array.isArray(incoming)) throw new Error("В файле нет массива snapshots");
    let added = 0;
    for (const item of incoming) {
      if (!item?.analysis?.stats) continue;
      const copy = {
        id: item.id || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        signature: item.signature || `${item.analysis.startedAt}:${item.analysis.finishedAt}`,
        createdAt: item.createdAt || Date.now(),
        label: String(item.label || "Импортированный снимок"),
        baseline: Boolean(item.baseline),
        origin: item.origin || "import",
        profileId: item.profileId || null,
        vin: item.vin || null,
        analysis: item.analysis,
      };
      if (!snapshots.some((snapshot) => snapshot.signature === copy.signature)) {
        snapshots.unshift(copy);
        added++;
      }
    }
    snapshots = snapshots.slice(0, MAX_SNAPSHOTS);
    persistSnapshots();
    toast(`Импортировано снимков: ${added}`, added ? "ok" : "warn");
    renderIacAssistant();
  } catch (error) {
    toast(`Не удалось импортировать JSON: ${error.message}`, "error");
  }
}

function parseCsvLine(line) {
  const out = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        value += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      out.push(value);
      value = "";
    } else {
      value += char;
    }
  }
  out.push(value);
  return out;
}

const CSV_KEYS = {
  rpm: "rpm",
  target_rpm: "targetRpm",
  delta_rpm: "deltaRpm",
  iac_duty_percent: "duty",
  iac_adaptation_percent: "adaptation",
  iac_integral_raw: "integral",
  iac_open_steps: "openSteps",
  iac_close_steps: "closeSteps",
  idle_active: "idleActive",
  throttle_released: "throttleReleased",
  accelerated_idle: "acceleratedIdle",
  aftersales_correction_rpm: "aftersalesCorrectionRpm",
  injection_ms: "injectionMs",
  enrichment_raw: "enrichmentRaw",
  richness_offset_raw: "richnessOffsetRaw",
  richness_gain_raw: "richnessGainRaw",
  throttle_potentiometer_deg: "throttlePotentiometerDeg",
  closed_throttle_learn_deg: "closedThrottleLearnDeg",
  fuel_consumption_lph: "fuelConsumptionLph",
  ignition_advance_deg: "ignitionAdvance",
  canister_purge_percent: "canisterPurgeDuty",
  o2_upstream_mv: "o2UpstreamMv",
  o2_downstream_mv: "o2DownstreamMv",
  after_ignition: "afterIgnition",
  power_steering_active: "powerSteeringActive",
  ac_request: "acRequest",
  richness_loop_active: "richnessLoopActive",
  park_neutral: "parkNeutral",
  double_richness_loop_active: "doubleRichnessLoopActive",
  coolant_c: "coolant",
  voltage_v: "voltage",
  throttle: "throttle",
  speed_kmh: "speed",
  speed: "speed",
  coolant: "coolant",
  voltage: "voltage",
  map: "map",
  maf: "maf",
  timingadvance: "timingAdvance",
  timing_advance: "timingAdvance",
};

const BOOLEAN_KEYS = new Set([
  "idleActive",
  "throttleReleased",
  "acceleratedIdle",
  "afterIgnition",
  "powerSteeringActive",
  "acRequest",
  "richnessLoopActive",
  "parkNeutral",
  "doubleRichnessLoopActive",
]);

function parseIacCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error("CSV пуст или содержит только заголовок");
  const headers = parseCsvLine(lines[0]).map((item) => item.trim().toLowerCase());
  const samples = [];
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    const row = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? "";
    });
    const time = Number(row.timestamp_ms) || Date.parse(row.timestamp_iso || "");
    if (!Number.isFinite(time)) continue;
    const sample = { time, source: row.source === "native" ? "native" : "obd" };
    for (const [csvKey, targetKey] of Object.entries(CSV_KEYS)) {
      const raw = row[csvKey];
      if (raw === undefined || raw === "") continue;
      if (BOOLEAN_KEYS.has(targetKey)) sample[targetKey] = raw === "1" || raw.toLowerCase() === "true";
      else {
        const value = Number(raw);
        if (Number.isFinite(value)) sample[targetKey] = value;
      }
    }
    samples.push(sample);
  }
  if (samples.length < 2) throw new Error("Не найдено строк с timestamp");
  return samples;
}

async function analyzeCsvFile(file) {
  try {
    const samples = parseIacCsv(await file.text());
    const data = await api("/api/iac/analyze-samples", {
      samples,
      profileId: app.state.profileId || undefined,
    });
    offlineAnalysis = data.analysis;
    const item = addSnapshot(data.analysis, `CSV: ${file.name.replace(/\.csv$/i, "")}`, { origin: "csv" });
    $("iac-snapshot-b").value = item.id;
    $("iac-comparison").innerHTML = analysisOverviewHtml(offlineAnalysis);
    $("iac-snapshot-status").textContent = `CSV проанализирован: ${samples.length} точек, сохранён как «${item.label}»`;
    toast("CSV успешно проанализирован и сохранён в библиотеку", "ok");
    renderIacAssistant();
  } catch (error) {
    toast(`Не удалось проанализировать CSV: ${error.message}`, "error");
  } finally {
    $("iac-csv-file").value = "";
  }
}

function renderWizard() {
  const scenario = currentScenario();
  const step = currentStep();
  const progress = $("iac-wizard-progress");
  const instruction = $("iac-wizard-instruction");
  const result = $("iac-wizard-result");
  const startButton = $("btn-iac-wizard-start");
  const nextButton = $("btn-iac-wizard-next");
  const resetButton = $("btn-iac-wizard-reset");
  if (!progress || !instruction || !result) return;

  startButton.hidden = Boolean(wizard.scenario);
  nextButton.hidden = !(wizard.status === "waiting" && step);
  resetButton.hidden = !wizard.scenario;

  if (!scenario) {
    progress.innerHTML = "";
    instruction.innerHTML = "Выберите сценарий. Мастер подскажет порядок действий, сам запустит пассивные замеры и сравнит фазы, где это возможно.";
    result.innerHTML = "";
    return;
  }

  progress.innerHTML = scenario.steps.map((item, index) => {
    const cls = index < wizard.stepIndex || wizard.status === "complete" ? "done" : index === wizard.stepIndex ? "active" : "";
    return `<span class="${cls}"><i>${index + 1}</i>${escapeHtml(item.title)}</span>`;
  }).join("");

  if (wizard.status === "error") {
    instruction.innerHTML = `<b>Ошибка:</b> ${escapeHtml(wizard.error || "Сценарий прерван")}. Можно сбросить мастер и повторить.`;
  } else if (wizard.status === "complete") {
    instruction.innerHTML = `<b>${escapeHtml(step?.title || scenario.title)}</b><br>${escapeHtml(step?.text || "Сценарий завершён.")}`;
  } else {
    instruction.innerHTML = `<b>${escapeHtml(step?.title || "")}</b><br>${escapeHtml(step?.text || "")}${wizard.status === "running" || wizard.status === "starting" ? "<br><em>Ждите — замер выполняется автоматически.</em>" : ""}`;
  }

  if (wizard.scenario === "load" && wizard.measurements.length >= 2) {
    result.innerHTML = comparisonHtml(
      wizard.measurements[0]?.analysis,
      wizard.measurements[1]?.analysis,
      wizard.measurements[0]?.label || "Без нагрузки",
      wizard.measurements[1]?.label || "С нагрузкой",
    );
  } else if (wizard.measurements.length) {
    const latest = wizard.measurements[wizard.measurements.length - 1]?.analysis;
    result.innerHTML = latest ? analysisOverviewHtml(latest) : "";
  } else {
    result.innerHTML = "";
  }
}

function renderHealthPill() {
  const pill = $("iac-health-pill");
  const analysis = app.state.iac?.lastAnalysis;
  if (!pill) return;
  if (!analysis?.health) {
    pill.hidden = true;
    return;
  }
  const value = analysis.health.value;
  pill.hidden = false;
  pill.textContent = `ХХ ${value}/100 · ${analysis.health.label}`;
  pill.className = `iac-health-pill ${value >= 70 ? "good" : value >= 50 ? "warn" : "bad"}`;
}

function renderSnapshots() {
  const a = fillSnapshotSelect("iac-snapshot-a");
  const b = fillSnapshotSelect("iac-snapshot-b");
  const baseline = snapshots.find((item) => item.baseline);
  if (!a && baseline) $("iac-snapshot-a").value = baseline.id;
  if (!b) {
    const latest = snapshots.find((item) => item.id !== $("iac-snapshot-a").value);
    if (latest) $("iac-snapshot-b").value = latest.id;
  }
  const status = $("iac-snapshot-status");
  if (status) {
    status.textContent = snapshots.length
      ? `В библиотеке ${snapshots.length} снимков${baseline ? `, эталон: «${baseline.label}»` : ""}`
      : "Библиотека пуста. Сохраните текущий анализ или загрузите CSV/JSON.";
  }
}

export function renderIacAssistant() {
  if (!$("iac-assistant")) return;
  captureFinishedAnalysis();
  renderHealthPill();
  renderWizard();
  renderSnapshots();
}

export function initIacAssistant() {
  $("btn-iac-wizard-start")?.addEventListener("click", startWizard);
  $("btn-iac-wizard-next")?.addEventListener("click", nextWizard);
  $("btn-iac-wizard-reset")?.addEventListener("click", resetWizard);
  $("btn-iac-save-snapshot")?.addEventListener("click", () => saveCurrentSnapshot(false));
  $("btn-iac-save-baseline")?.addEventListener("click", () => saveCurrentSnapshot(true));
  $("btn-iac-compare")?.addEventListener("click", compareSelected);
  $("iac-snapshot-a")?.addEventListener("change", compareSelected);
  $("iac-snapshot-b")?.addEventListener("change", compareSelected);
  $("btn-iac-export-snapshots")?.addEventListener("click", exportSnapshots);
  $("iac-import-snapshots")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (file) importSnapshots(file);
    event.target.value = "";
  });
  $("btn-iac-delete-snapshot")?.addEventListener("click", () => {
    const id = $("iac-snapshot-a")?.value;
    const item = snapshotById(id);
    if (!item) {
      toast("Выберите снимок А для удаления", "warn");
      return;
    }
    if (!confirm(`Удалить снимок «${item.label}» из локальной библиотеки?`)) return;
    snapshots = snapshots.filter((snapshot) => snapshot.id !== id);
    persistSnapshots();
    $("iac-snapshot-status").textContent = "";
    renderIacAssistant();
  });
  $("iac-csv-file")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (file) analyzeCsvFile(file);
  });
}
