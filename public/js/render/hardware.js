import { $, escapeHtml, toast } from "../dom.js";
import { currentProfile, saveSelection } from "../profile-utils.js";
import { app } from "../store.js";
import { renderFan } from "./fan.js";
import { renderFanIds, updateProfileHint } from "./profiles.js";

export function renderHardwareButton() {
  const button = $("btn-hw-test");
  if (!button) return;
  button.disabled = app.hardwareTestBusy || app.profileDetectBusy || app.busy || app.state.connected || app.state.connecting;
  button.textContent = app.hardwareTestBusy ? "Проверка…" : "Проверить драйвер и кабель";
}

export function renderProfileDetectButton() {
  const button = $("btn-profile-detect");
  if (!button) return;
  button.disabled = app.hardwareTestBusy || app.profileDetectBusy || app.busy || app.state.connected || app.state.connecting;
  button.textContent = app.profileDetectBusy ? "Подбор…" : "Подобрать профиль Logan";
}

export function renderHardwareTest() {
  const box = $("hw-test");
  if (!box) return;
  if (!app.hardwareTestBusy && !app.hardwareResult) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  if (app.hardwareTestBusy) {
    box.innerHTML = '<div class="hw-summary">Идёт проверка COM-порта, адаптера и линии связи…</div>';
    return;
  }

  const rows = (app.hardwareResult.steps || []).map((step) => {
    const mark = step.status === "ok" ? "OK" : step.status === "warn" ? "!" : step.status === "skipped" ? "—" : "×";
    return `<div class="hw-step ${step.status}">
      <span class="hw-mark">${mark}</span>
      <div><b>${escapeHtml(step.title)}</b><p>${escapeHtml(step.detail)}</p>${step.advice ? `<small>${escapeHtml(step.advice)}</small>` : ""}</div>
    </div>`;
  }).join("");
  box.innerHTML = `<div class="hw-summary ${app.hardwareResult.ok ? "ok" : "bad"}">${escapeHtml(app.hardwareResult.summary)}</div>${rows}`;
}

export function renderProfileDetect() {
  const box = $("profile-detect");
  if (!box) return;
  if (!app.profileDetectBusy && !app.profileDetectResult) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  if (app.profileDetectBusy) {
    box.innerHTML = '<div class="hw-summary">Подбор профиля: пробую профили Logan/Renault на выбранном порту…</div>';
    return;
  }

  const rows = (app.profileDetectResult.candidates || []).map((item) => {
    const status = item.status === "ok" ? "ok" : item.status === "no-response" ? "warn" : "error";
    const mark = item.status === "ok" ? "OK" : item.status === "no-response" ? "—" : "×";
    const useBtn = item.status === "ok"
      ? `<button class="link-btn use-profile-btn" data-profile-id="${escapeHtml(item.profileId)}">Использовать</button>`
      : "";
    return `<div class="hw-step ${status}">
      <span class="hw-mark">${mark}</span>
      <div>
        <b>${escapeHtml(item.name)}</b>
        <p>${escapeHtml(item.ecu)} · ${escapeHtml(item.detail)}</p>
        ${useBtn}
      </div>
    </div>`;
  }).join("");
  box.innerHTML = `<div class="hw-summary ${app.profileDetectResult.ok ? "ok" : "bad"}">${escapeHtml(app.profileDetectResult.summary)}</div>${rows}`;

  for (const btn of box.querySelectorAll(".use-profile-btn")) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-profile-id");
      if (!id) return;
      $("profile-select").value = id;
      updateProfileHint();
      renderFanIds();
      renderFan();
      saveSelection();
      toast(`Выбран профиль: ${currentProfile()?.name ?? id}`, "ok");
    });
  }
}
