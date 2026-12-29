import { api } from "../api.js";
import { $, toast } from "../dom.js";
import { adaptationResetConfig, renderAdaptationReset, renderState } from "../render.js";
import { app } from "../store.js";

export function openAdaptModal() {
  const cfg = adaptationResetConfig();
  if (!app.state.connected) {
    toast("Сначала подключитесь к автомобилю", "warn");
    return;
  }
  if (!cfg) {
    toast("Для выбранного профиля сброс адаптаций не настроен", "warn");
    return;
  }
  if (app.adaptationResetBusy || app.state.adaptationReset?.inProgress) {
    toast("Сброс адаптаций уже выполняется", "warn");
    return;
  }
  if (app.state.fan?.speed) {
    toast("Сначала остановите тест вентилятора", "warn");
    return;
  }
  if (app.state.scanning) {
    toast("Дождитесь завершения поиска ЭБУ", "warn");
    return;
  }

  $("adapt-modal-text").textContent =
    cfg.description || "Будет выполнен сброс обученных адаптаций двигателя.";
  $("adapt-modal-cmd").textContent = `Команды профиля: ${cfg.commands.join("  →  ")}`;
  $("adapt-modal-warn").textContent =
    cfg.warning ||
    "Адаптации будут стёрты безвозвратно. После сброса возможен нестабильный холостой ход, пока ЭБУ не обучится заново. Потребуется переадаптация на прогретом двигателе.";
  for (const checkbox of document.querySelectorAll("[data-adapt-check]")) checkbox.checked = false;
  $("adapt-modal-confirm").disabled = true;
  $("adapt-modal").hidden = false;
  setTimeout(() => $("adapt-modal-confirm").focus(), 60);
}

export function closeAdaptModal() {
  $("adapt-modal").hidden = true;
}

export function updateAdaptModalChecks() {
  const checks = [...document.querySelectorAll("[data-adapt-check]")];
  $("adapt-modal-confirm").disabled = !checks.every((checkbox) => checkbox.checked);
}

export async function confirmAdaptationReset() {
  const checks = [...document.querySelectorAll("[data-adapt-check]")];
  if (!checks.length || !checks.every((checkbox) => checkbox.checked)) return;
  closeAdaptModal();
  app.adaptationResetBusy = true;
  renderAdaptationReset();
  try {
    const data = await api("/api/adaptations/reset", { confirm: true });
    app.state = data.state;
    renderState();
    toast(
      "Адаптации ЭБУ сброшены. Выполните переадаптацию (прогрев и спокойную поездку)",
      "ok",
      10000,
    );
  } catch (error) {
    toast(error.message, "error", 12000);
  } finally {
    app.adaptationResetBusy = false;
    renderAdaptationReset();
  }
}
