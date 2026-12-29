import { api } from "../api.js";
import { STORAGE } from "../constants.js";
import { $, toast } from "../dom.js";
import { app } from "../store.js";

export async function loadPorts() {
  const button = $("btn-refresh-ports");
  button.disabled = true;
  try {
    const data = await api("/api/ports");
    app.ports = data.ports || [];
    renderPorts();
  } catch (error) {
    toast(`Не удалось получить список портов: ${error.message}`, "error");
  } finally {
    button.disabled = false;
  }
}

export function renderPorts() {
  const select = $("port-select");
  const stored = localStorage.getItem(STORAGE.port);
  const activePort = (app.state.connected || app.state.connecting) && app.state.port ? app.state.port : "";
  const current = activePort || select.value || stored || "";
  select.innerHTML = "";

  const demo = new Option("Демо-стенд (симулятор)", "__sim__");
  select.add(demo);

  for (const port of app.ports) {
    const details = [port.friendlyName, port.manufacturer].filter(Boolean).join(" · ");
    const label = `${port.path}${details ? ` — ${details}` : ""}${port.likelyAdapter ? "  ● адаптер" : ""}`;
    select.add(new Option(label, port.path));
  }

  if ([...select.options].some((option) => option.value === current)) {
    select.value = current;
  } else {
    const adapter =
      app.ports.find((port) => port.likelyAdapter) ||
      app.ports.find((port) => port.path !== "COM1") ||
      app.ports[0];
    select.value = adapter ? adapter.path : "__sim__";
  }

  updateModeBadge();
  if (!app.ports.length && !app.state.connected) {
    $("conn-note").className = "conn-note";
    $("conn-note").innerHTML =
      '<span class="dot small"></span> USB-адаптер не найден — доступен демо-стенд';
  }
}

export function updateModeBadge() {
  const simulator = $("port-select").value === "__sim__";
  $("conn-mode").textContent = simulator ? "ДЕМО" : "USB";
  $("conn-mode").classList.toggle("zero", simulator);
}
