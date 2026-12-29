import { LIVE_DEFS } from "../constants.js";
import { $, clamp, escapeHtml, num } from "../dom.js";
import { app } from "../store.js";

export function buildLiveRows() {
  const list = $("live-list");
  list.innerHTML = "";
  for (const def of LIVE_DEFS) {
    const row = document.createElement("div");
    row.className = "live-row";
    row.innerHTML = `
      <span class="live-name">${escapeHtml(def.name)}</span>
      <span class="live-val" id="live-${def.key}">—</span>
      <span class="live-bar"><i id="livebar-${def.key}"></i></span>
    `;
    list.appendChild(row);
  }
}

export function renderLive() {
  const live = app.state.live || {};
  for (const def of LIVE_DEFS) {
    const value = live[def.key];
    const valueEl = $(`live-${def.key}`);
    const barEl = $(`livebar-${def.key}`);
    if (!valueEl || !barEl) continue;
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      valueEl.innerHTML = "—";
      barEl.style.width = "0%";
      continue;
    }
    const n = Number(value);
    valueEl.innerHTML = `${num(n, def.digits)}<small>${escapeHtml(def.unit)}</small>`;
    const fraction = (n - def.min) / (def.max - def.min);
    barEl.style.width = `${clamp(fraction * 100, 0, 100)}%`;
  }
  $("live-dot").classList.toggle("on", Boolean(app.state.connected));
}
