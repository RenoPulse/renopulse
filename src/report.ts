import { dtcDescription } from "./obd/dtc";
import { PID_DEFINITIONS } from "./obd/pids";
import type { Dtc, LogEntry, VehicleState } from "./types";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function dateTime(value: number | null | undefined): string {
  return value ? new Date(value).toLocaleString("ru-RU", { hour12: false }) : "—";
}

function numberText(value: number | undefined, digits = 1): string {
  return value === undefined || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}

function dtcRows(items: Dtc[]): string {
  if (!items.length) return "<tr><td colspan=\"3\" class=\"muted\">нет</td></tr>";
  return items
    .map(
      (dtc) => `<tr>
        <td class=\"mono\">${escapeHtml(dtc.code)}</td>
        <td>${escapeHtml(dtc.description)}</td>
        <td class=\"mono\">${escapeHtml(dtc.raw)}</td>
      </tr>`,
    )
    .join("");
}

export function buildDiagnosticReport(state: VehicleState, logs: LogEntry[]): string {
  const liveRows = PID_DEFINITIONS.map((definition) => {
    const value = state.live[definition.key];
    return `<tr>
      <td>${escapeHtml(definition.name)}</td>
      <td>${numberText(value, definition.key === "voltage" || definition.key === "maf" || definition.key === "timingAdvance" ? 1 : 0)}</td>
      <td>${escapeHtml(definition.unit)}</td>
    </tr>`;
  }).join("");

  const monitor = state.monitor;
  const readinessRows = monitor.readiness.length
    ? monitor.readiness
        .filter((item) => item.supported)
        .map(
          (item) => `<tr>
            <td>${escapeHtml(item.name)}</td>
            <td>${item.complete ? "готов" : "не завершён"}</td>
          </tr>`,
        )
        .join("")
    : "<tr><td colspan=\"2\" class=\"muted\">не считано</td></tr>";

  const freeze = state.freezeFrame;
  const freezeRows = freeze.dtc
    ? PID_DEFINITIONS.filter((definition) => freeze.values[definition.key] !== undefined)
        .map((definition) => {
          const value = freeze.values[definition.key];
          return `<tr><td>${escapeHtml(definition.name)}</td><td>${numberText(value, 1)} ${escapeHtml(definition.unit)}</td></tr>`;
        })
        .join("")
    : "";

  const iac = state.iac;
  const iacLiveRows = iac
    ? `<tr><th>Целевой ХХ</th><td>${numberText(iac.live.targetRpm, 0)} об/мин</td></tr>
       <tr><th>Фактические обороты</th><td>${numberText(iac.live.rpm, 0)} об/мин</td></tr>
       <tr><th>Ошибка ХХ</th><td>${numberText(iac.live.deltaRpm, 0)} об/мин</td></tr>
       <tr><th>Заполнение/RCO РХХ</th><td>${numberText(iac.live.duty, 1)} %</td></tr>
       <tr><th>Обучение РХХ</th><td>${numberText(iac.live.adaptation, 1)} %</td></tr>
       <tr><th>Шаги открытия/закрытия</th><td>${iac.live.openSteps ?? "—"} / ${iac.live.closeSteps ?? "—"}</td></tr>
       <tr><th>Интеграл RCO</th><td>${iac.live.integral ?? "—"}</td></tr>
       <tr><th>Регуляция / педаль / ускоренный ХХ</th><td>${[
         iac.live.idleActive === undefined ? "регуляция —" : iac.live.idleActive ? "регуляция активна" : "регуляция неактивна",
         iac.live.throttleReleased === undefined ? "педаль —" : iac.live.throttleReleased ? "педаль отпущена" : "педаль нажата",
         iac.live.acceleratedIdle === undefined ? "ускоренный ХХ —" : iac.live.acceleratedIdle ? "ускоренный ХХ запрошен" : "ускоренный ХХ не запрошен",
       ].join("; ")}</td></tr>
       <tr><th>Сервисная коррекция</th><td>${numberText(iac.live.aftersalesCorrectionRpm, 0)} об/мин</td></tr>
       <tr><th>Впрыск / зажигание</th><td>${numberText(iac.live.injectionMs, 2)} мс / ${numberText(iac.live.ignitionAdvance, 1)}°</td></tr>
       <tr><th>Лямбда вверх / коррекция raw</th><td>${iac.live.o2UpstreamMv === undefined ? "—" : `${numberText(iac.live.o2UpstreamMv / 1000, 3)} В`} / ${iac.live.enrichmentRaw ?? "—"}</td></tr>
       <tr><th>Адаптации смеси / потенциометр / обучение закрытого</th><td>${iac.live.richnessOffsetRaw ?? "—"}/${iac.live.richnessGainRaw ?? "—"} / ${numberText(iac.live.throttlePotentiometerDeg, 1)}° / ${numberText(iac.live.closedThrottleLearnDeg, 0)}°</td></tr>
       <tr><th>Расход топлива</th><td>${numberText(iac.live.fuelConsumptionLph, 2)} л/ч</td></tr>
       <tr><th>Детонация: шум / максимальная коррекция</th><td>raw ${iac.live.knockNoiseRaw ?? "—"} / ${numberText(iac.live.knockCorrectionMax, 1)}°</td></tr>
       <tr><th>EVAP / кондиционер / руль / регулировка смеси</th><td>${[
         iac.live.canisterPurgeDuty === undefined ? "EVAP —" : `EVAP ${numberText(iac.live.canisterPurgeDuty, 0)}%`,
         iac.live.acRequest === undefined ? "A/C —" : iac.live.acRequest ? "A/C запрошен" : "A/C нет",
         iac.live.powerSteeringActive === undefined ? "руль —" : iac.live.powerSteeringActive ? "нагрузка руля" : "руль без нагрузки",
         iac.live.richnessLoopActive === undefined ? "смесь —" : iac.live.richnessLoopActive ? "смесь регулируется" : "смесь не регулируется",
         iac.live.doubleRichnessLoopActive === undefined ? "двойная смесь —" : iac.live.doubleRichnessLoopActive ? "двойная смесь активна" : "двойная смесь нет",
         iac.live.parkNeutral === undefined ? "P/N —" : iac.live.parkNeutral ? "Park/Neutral" : "не Park/Neutral",
         iac.live.afterIgnition === undefined ? "+APC —" : iac.live.afterIgnition ? "+после зажигания есть" : "+после зажигания нет",
       ].join("; ")}</td></tr>
       <tr><th>Цепь РХХ</th><td>${[
         ["неисправность", iac.live.circuit.present],
         ["обрыв", iac.live.circuit.openCircuit],
         ["КЗ на массу", iac.live.circuit.shortToGround],
         ["КЗ на +", iac.live.circuit.shortToBattery],
         ["в памяти", iac.live.circuit.memorized],
       ].map(([name, value]) => `${name}: ${value === undefined ? "—" : value ? "да" : "нет"}`).join("; ")}</td></tr>`
    : "";

  const iacAnalysisRows = iac?.lastAnalysis
    ? `<tr><th>Стабильность ±25 об/мин</th><td>${numberText((iac.lastAnalysis.stats.within25Share ?? 0) * 100, 0)}%</td></tr>
       <tr><th>Провалы</th><td>${iac.lastAnalysis.stats.dropCount}</td></tr>
       <tr><th>Худший провал</th><td>${numberText(iac.lastAnalysis.stats.worstDropRpm, 0)} об/мин</td></tr>
       <tr><th>Средняя ошибка</th><td>${numberText(iac.lastAnalysis.stats.deltaMean, 0)} об/мин</td></tr>
       <tr><th>Средний RCO</th><td>${numberText(iac.lastAnalysis.stats.dutyMean, 1)}%</td></tr>
       <tr><th>Среднее обучение</th><td>${numberText(iac.lastAnalysis.stats.adaptationMean, 1)}%</td></tr>
       <tr><th>Среднее напряжение / ОЖ</th><td>${numberText(iac.lastAnalysis.stats.voltageMean, 1)} В / ${numberText(iac.lastAnalysis.stats.coolantMean, 0)} °C</td></tr>
       <tr><th>Впрыск / зажигание</th><td>${numberText(iac.lastAnalysis.stats.injectionMsMean, 2)} мс / ${numberText(iac.lastAnalysis.stats.ignitionAdvanceMean, 1)}°</td></tr>
       <tr><th>Лямбда средняя / диапазон / переключения</th><td>${iac.lastAnalysis.stats.o2UpstreamMeanMv === undefined ? "—" : `${numberText(iac.lastAnalysis.stats.o2UpstreamMeanMv / 1000, 2)} В (${numberText(iac.lastAnalysis.stats.o2UpstreamMinMv, 0)}–${numberText(iac.lastAnalysis.stats.o2UpstreamMaxMv, 0)} мВ), переключений: ${iac.lastAnalysis.stats.o2UpstreamSwitchCount ?? "—"}`}</td></tr>
       <tr><th>Closed loop / коррекция raw</th><td>${numberText((iac.lastAnalysis.stats.richnessLoopActiveShare ?? 0) * 100, 0)}% / raw ${numberText(iac.lastAnalysis.stats.enrichmentRawMean, 0)}</td></tr>
       <tr><th>Расход средний/max</th><td>${numberText(iac.lastAnalysis.stats.fuelConsumptionLphMean, 2)} / ${numberText(iac.lastAnalysis.stats.fuelConsumptionLphMax, 2)} л/ч</td></tr>
       <tr><th>EVAP средний/max</th><td>${numberText(iac.lastAnalysis.stats.canisterPurgeDutyMean, 0)}% / ${numberText(iac.lastAnalysis.stats.canisterPurgeDutyMax, 0)}%</td></tr>
       <tr><th>A/C / нагрузка руля</th><td>${numberText((iac.lastAnalysis.stats.acRequestShare ?? 0) * 100, 0)}% / ${numberText((iac.lastAnalysis.stats.powerSteeringActiveShare ?? 0) * 100, 0)}% точек</td></tr>
       <tr><th>Колебания</th><td>${iac.lastAnalysis.stats.oscillationCount}</td></tr>
       <tr><th>Источник/точки</th><td>${iac.lastAnalysis.source === "native" ? "заводские рамки Renault" : "стандартный OBD"} / ${iac.lastAnalysis.stats.samples}</td></tr>`
    : "";
  const iacFindings = iac?.lastAnalysis?.findings.length
    ? `<ul>${iac.lastAnalysis.findings.map((finding) => `<li class="${finding.severity === "critical" ? "bad" : finding.severity === "warn" ? "warn" : finding.severity === "ok" ? "ok" : ""}"><b>${escapeHtml(finding.title)}</b> — ${escapeHtml(finding.text)}</li>`).join("")}</ul>`
    : "";

  const analysis = iac?.lastAnalysis;
  const iacHealth = analysis?.health;
  const iacHealthRows = iacHealth
    ? `<tr><th>Индекс здоровья ХХ</th><td class="${iacHealth.value >= 70 ? "ok" : iacHealth.value >= 50 ? "warn" : "bad"}">${iacHealth.value}/100 — ${escapeHtml(iacHealth.label)}</td></tr>
       ${iacHealth.components.map((component) => `<tr><th>${escapeHtml(component.title)}</th><td>${component.score}/100 — ${escapeHtml(component.detail)}</td></tr>`).join("")}`
    : "";
  const iacLoad = analysis?.loadResponse;
  const iacPower = analysis?.powerQuality;
  const iacWarmup = analysis?.warmup;
  const iacAdvancedRows = [
    iacLoad?.count
      ? `<tr><th>Реакция на нагрузку</th><td>событий: ${iacLoad.count}; средний провал ${numberText(iacLoad.averageDipRpm, 0)} об/мин; среднее восстановление ${numberText((iacLoad.averageRecoveryMs ?? 0) / 1000, 1)} с; медленных/слабых: ${iacLoad.slowCount}/${iacLoad.weakCount}</td></tr>`
      : "",
    iacPower
      ? `<tr><th>Качество питания</th><td>${escapeHtml(iacPower.detail)}; оценка: ${escapeHtml(iacPower.assessment)}</td></tr>`
      : "",
    iacWarmup && iacWarmup.assessment !== "unknown"
      ? `<tr><th>Прогрев</th><td>${escapeHtml(iacWarmup.detail)} Температура ${numberText(iacWarmup.startCoolant, 0)} → ${numberText(iacWarmup.endCoolant, 0)} °C; цель ${numberText(iacWarmup.initialTargetRpm, 0)} → ${numberText(iacWarmup.finalTargetRpm, 0)} об/мин.</td></tr>`
      : "",
  ].filter(Boolean).join("");
  const iacHypotheses = analysis?.hypotheses?.length
    ? `<h3>Диагностические гипотезы</h3><table><tr><th>Вероятность</th><th>Гипотеза</th><th>Улики и рекомендации</th></tr>${analysis.hypotheses.map((item) => `<tr><td class="${item.confidence === "high" ? "bad" : item.confidence === "medium" ? "warn" : ""}">${escapeHtml(item.confidence)}</td><td><b>${escapeHtml(item.title)}</b><br>${escapeHtml(item.summary)}</td><td><b>Улики:</b> ${escapeHtml(item.evidence.join("; "))}<br><b>Проверить:</b> ${escapeHtml(item.recommendations.join(" "))}</td></tr>`).join("")}</table>`
    : "";
  const iacRecommendations = analysis?.recommendations?.length
    ? `<h3>Автоматические рекомендации</h3><ol>${analysis.recommendations.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol>`
    : "";
  const iacEvents = analysis?.events?.length
    ? `<h3>События анализа ХХ</h3><table><tr><th>Время</th><th>Событие</th><th>Комментарий</th></tr>${analysis.events.slice(0, 30).map((event) => `<tr><td>${dateTime(event.time)}</td><td class="${event.severity === "critical" ? "bad" : event.severity === "warn" ? "warn" : event.severity === "ok" ? "ok" : ""}">${escapeHtml(event.title)}</td><td>${escapeHtml(event.text)}</td></tr>`).join("")}</table>`
    : "";

  const importantLogs = logs
    .filter((entry) => entry.level !== "tx" && entry.level !== "rx")
    .slice(-120)
    .map(
      (entry) => `<tr><td>${dateTime(entry.time)}</td><td>${escapeHtml(entry.level)}</td><td>${escapeHtml(entry.message)}</td></tr>`,
    )
    .join("");

  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>RenoPulse — диагностический отчёт</title>
<style>
  body{font-family:Segoe UI,Arial,sans-serif;margin:32px;color:#18202b;line-height:1.4}
  h1{margin:0 0 4px} h2{margin-top:28px;border-bottom:1px solid #ccd4de;padding-bottom:5px}
  .muted{color:#667085}.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}
  table{border-collapse:collapse;width:100%;font-size:13px}td,th{border:1px solid #d8dee7;padding:6px 8px;text-align:left;vertical-align:top}
  th{background:#f2f5f9}.mono{font-family:Consolas,monospace}.warn{color:#9a5b00;font-weight:600}.bad{color:#b42318;font-weight:600}.ok{color:#067647;font-weight:600}
  @media print{body{margin:12mm}.grid{grid-template-columns:1fr 1fr}}
</style>
</head>
<body>
<h1>RenoPulse — диагностический отчёт</h1>
<div class="muted">Сформирован: ${dateTime(Date.now())}</div>

<h2>Автомобиль и подключение</h2>
<table>
<tr><th>VIN</th><td class="mono">${escapeHtml(state.vin ?? "—")}</td></tr>
<tr><th>ЭБУ</th><td>${escapeHtml(state.ecu?.name ?? "—")}</td></tr>
<tr><th>Адрес ЭБУ</th><td class="mono">${escapeHtml(state.ecu?.address ? `0x${state.ecu.address}` : "—")}</td></tr>
<tr><th>Профиль</th><td>${escapeHtml(state.profileId ?? "—")}</td></tr>
<tr><th>Адаптер</th><td>${escapeHtml(state.adapter?.name ?? "—")}</td></tr>
<tr><th>Протокол</th><td>${escapeHtml(state.adapter?.protocol ?? "—")}</td></tr>
<tr><th>Порт</th><td class="mono">${escapeHtml(state.port ?? "—")}${state.baudRate ? ` · ${state.baudRate}` : ""}</td></tr>
<tr><th>Режим</th><td>${state.demo ? "демо-стенд" : "автомобиль"}</td></tr>
</table>

<h2>Статус OBD</h2>
<table>
<tr><th>MIL / Check Engine</th><td class="${monitor.mil ? "bad" : monitor.mil === false ? "ok" : ""}">${monitor.mil === null ? "не считано" : monitor.mil ? "включена" : "выключена"}</td></tr>
<tr><th>Подтверждённых DTC по PID 01</th><td>${monitor.dtcCount ?? "—"}</td></tr>
<tr><th>Тип зажигания</th><td>${monitor.compressionIgnition === null ? "—" : monitor.compressionIgnition ? "дизель / compression ignition" : "бензин / spark ignition"}</td></tr>
<tr><th>Считано</th><td>${dateTime(monitor.readAt)}</td></tr>
</table>

<h2>Коды неисправностей</h2>
<div class="muted">Считаны: ${dateTime(state.dtcs.readAt)}</div>
${state.dtcs.supported === false ? `<p class="bad">ЭБУ отклонил сервисы чтения DTC (03/07/0A и KWP 18) — пустые списки ниже не означают отсутствие неисправностей.</p>` : ""}
<h3>Сохранённые</h3><table><tr><th>Код</th><th>Расшифровка</th><th>RAW</th></tr>${dtcRows(state.dtcs.stored)}</table>
<h3>Ожидающие</h3><table><tr><th>Код</th><th>Расшифровка</th><th>RAW</th></tr>${dtcRows(state.dtcs.pending)}</table>
<h3>Постоянные</h3><table><tr><th>Код</th><th>Расшифровка</th><th>RAW</th></tr>${dtcRows(state.dtcs.permanent)}</table>

<h2>Freeze frame</h2>
${freeze.dtc ? `<p>Freeze frame сохранён для <b class="mono">${escapeHtml(freeze.dtc)}</b> — ${escapeHtml(dtcDescription(freeze.dtc))}; raw <span class="mono">${escapeHtml(freeze.raw ?? "")}</span>, считан ${dateTime(freeze.readAt)}.</p><table><tr><th>Параметр</th><th>Значение</th></tr>${freezeRows || "<tr><td colspan=\"2\" class=\"muted\">нет данных по стандартным PID</td></tr>"}</table>` : `<p class="muted">Freeze frame не сохранён или не поддерживается ЭБУ. Последняя проверка: ${dateTime(freeze.readAt)}.</p>`}

<h2>РХХ / регулятор холостого хода</h2>
${iac ? `<div class="grid"><section><h3>Текущее состояние</h3><table>${iacLiveRows}</table></section><section><h3>Последний анализ</h3>${iacAnalysisRows || iacHealthRows || iacAdvancedRows ? `<table>${iacHealthRows}${iacAnalysisRows}${iacAdvancedRows}</table>` : `<p class="muted">Полный анализ ещё не выполнялся.</p>`}${iac?.lastAction ? `<p><b>${escapeHtml(iac.lastAction.message)}</b> — ${dateTime(iac.lastAction.finishedAt)}</p>${iac.lastAction.details.length ? `<ul>${iac.lastAction.details.map((detail) => `<li>${escapeHtml(detail)}</li>`).join("")}</ul>` : ""}` : ""}</section></div>${iacFindings}${iacHypotheses}${iacRecommendations}${iacEvents}` : `<p class="muted">Модуль РХХ не активен.</p>`}

<h2>Readiness monitors</h2>
<table><tr><th>Монитор</th><th>Статус</th></tr>${readinessRows}</table>

<div class="grid">
<section>
<h2>Текущие параметры</h2>
<table><tr><th>Параметр</th><th>Значение</th><th>Ед.</th></tr>${liveRows}</table>
</section>
<section>
<h2>Вентилятор и запись</h2>
<table>
<tr><th>Состояние вентилятора</th><td>${state.fan.speed ? `включён, скорость ${state.fan.speed}` : "выключен"}</td></tr>
<tr><th>Команда</th><td class="mono">${escapeHtml(state.fan.command ?? "—")}</td></tr>
<tr><th>Ошибка остановки</th><td class="${state.fan.error ? "bad" : ""}">${escapeHtml(state.fan.error ?? "—")}</td></tr>
<tr><th>CSV-запись</th><td>${state.recording.active ? "активна" : "остановлена"}, точек: ${state.recording.samples}</td></tr>
<tr><th>Начало записи</th><td>${dateTime(state.recording.startedAt)}</td></tr>
<tr><th>Последняя точка</th><td>${dateTime(state.recording.lastSampleAt)}</td></tr>
</table>
</section>
</div>

<h2>Последние события журнала</h2>
<table><tr><th>Время</th><th>Уровень</th><th>Событие</th></tr>${importantLogs || "<tr><td colspan=\"3\" class=\"muted\">нет событий</td></tr>"}</table>
</body>
</html>`;
}
