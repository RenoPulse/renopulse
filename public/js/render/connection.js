import { $ } from "../dom.js";
import { app } from "../store.js";

export function renderConnectionButton() {
  const button = $("btn-connect");
  if (app.busy || app.state.connecting) {
    button.textContent = "Подключение…";
    button.disabled = true;
    button.classList.remove("connected");
    return;
  }
  button.disabled = app.hardwareTestBusy || app.profileDetectBusy;
  if (app.state.connected) {
    button.textContent = "Отключиться";
    button.classList.add("connected");
  } else {
    button.textContent = "Подключиться";
    button.classList.remove("connected");
  }
}
