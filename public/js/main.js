import { api } from "./api.js";
import { EMPTY_STATE, STORAGE } from "./constants.js";
import { $, toast } from "./dom.js";
import { bindEvents } from "./events.js";
import {
  buildLiveRows,
  buildTicks,
  loadPorts,
  renderAll,
  renderProfiles,
} from "./render.js";
import { app } from "./store.js";
import { connectWs } from "./websocket.js";

export async function boot() {
  buildTicks("coolant-ticks");
  buildTicks("rpm-ticks");
  buildLiveRows();
  bindEvents();
  restoreSelections();

  try {
    const [profilesData, stateData] = await Promise.all([
      api("/api/profiles"),
      api("/api/state"),
    ]);
    app.profiles = profilesData.profiles || [];
    app.state = stateData.state || structuredClone(EMPTY_STATE);
    renderProfiles();
    renderAll();
  } catch (error) {
    toast(`Сервер недоступен: ${error.message}`, "error");
  }

  await loadPorts();
  connectWs();
}

export function restoreSelections() {
  const baud = localStorage.getItem(STORAGE.baud);
  if (baud !== null) $("baud-select").value = baud;
  const duration = localStorage.getItem(STORAGE.duration);
  if (duration) $("fan-duration").value = duration;
}

boot();
