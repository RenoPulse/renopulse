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
