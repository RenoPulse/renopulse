import { api } from "../api.js";
import { $, toast } from "../dom.js";
import { currentProfile, profileFanSupported, saveSelection } from "../profile-utils.js";
import { renderState } from "../render.js";
import { app } from "../store.js";

export async function applyFanIds(silent = false) {
  const profile = currentProfile();
  const ids = {};
  for (const speed of ["low", "high"]) {
    if (!profileFanSupported(profile, speed)) continue;
    const id = $(`fan-id-${speed}`).value.trim();
    ids[speed] = id;
    localStorage.setItem(`renopulse.fanid.${profile.id}.${speed}`, id);
  }
  if (!Object.keys(ids).length) return;
  if (!app.state.connected) return;
  try {
    await api("/api/fan/ids", ids);
    if (!silent) toast("ID команд обновлены", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

export function openFanModal(speed) {
  if (!profileFanSupported(currentProfile(), speed === 1 ? "low" : "high")) {
    toast("Для этого профиля тест вентилятора недоступен", "warn");
    return;
  }
  if (!app.state.connected) {
    toast("Сначала подключитесь к автомобилю", "warn");
    return;
  }
  if (app.state.fan?.speed) {
    toast("Сначала остановите текущий тест", "warn");
    return;
  }
  app.pendingSpeed = speed;
  const seconds = $("fan-duration").value;
  $("modal-text").textContent = `Будет включена ${speed === 1 ? "1-я (низкая)" : "2-я (высокая)"} скорость вентилятора на ${seconds} секунд.`;
  for (const checkbox of document.querySelectorAll("[data-check]")) checkbox.checked = false;
  $("modal-confirm").disabled = true;
  $("modal").hidden = false;
  setTimeout(() => $("modal-confirm").focus(), 60);
}

export function closeModal() {
  $("modal").hidden = true;
}

export function updateModalChecks() {
  const checks = [...document.querySelectorAll("[data-check]")];
  $("modal-confirm").disabled = !checks.every((checkbox) => checkbox.checked);
}

export async function confirmFanStart() {
  closeModal();
  const seconds = Number($("fan-duration").value) || 20;
  saveSelection();
  try {
    await applyFanIds(true);
    await api("/api/fan/start", { speed: app.pendingSpeed, seconds });
    toast(`Вентилятор: скорость ${app.pendingSpeed} включена`, "ok");
  } catch (error) {
    toast(error.message, "error", 9000);
  }
}

export async function stopFan() {
  try {
    const data = await api("/api/fan/stop", {});
    app.state = data.state;
    renderState();
    if (app.state.fan?.error) {
      toast(`Остановка не подтверждена: ${app.state.fan.error}`, "error", 9000);
    } else {
      toast("Тест вентилятора остановлен", "info");
    }
  } catch (error) {
    toast(error.message, "error");
  }
}
