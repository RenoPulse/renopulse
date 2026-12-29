import { api } from "../api.js";
import { $, toast } from "../dom.js";
import { saveSelection } from "../profile-utils.js";
import {
  renderConnectionButton,
  renderFan,
  renderFanIds,
  renderHardwareButton,
  renderHardwareTest,
  renderProfileDetect,
  renderProfileDetectButton,
  renderState,
  setBusy,
  updateProfileHint,
} from "../render.js";
import { app } from "../store.js";
import { applyFanIds } from "./fan.js";

export async function toggleConnect() {
  if (app.state.connected || app.state.connecting) {
    if (app.state.connecting) return;
    try {
      setBusy(true);
      const data = await api("/api/disconnect", {});
      app.state = data.state;
      renderState();
      toast("Отключено", "info");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(false);
    }
    return;
  }

  const port = $("port-select").value;
  const profileId = $("profile-select").value;
  const baudValue = $("baud-select").value;
  if (!profileId) {
    toast("Выберите профиль ЭБУ", "warn");
    return;
  }

  saveSelection();
  setBusy(true);
  try {
    const data = await api("/api/connect", {
      port,
      profileId,
      baudRate: baudValue ? Number(baudValue) : undefined,
      simulator: port === "__sim__",
    });
    app.state = data.state;
    renderState();
    toast(port === "__sim__" ? "Демо-стенд подключён" : "Автомобиль подключён", "ok");
    await applyFanIds(true);
  } catch (error) {
    toast(error.message, "error", 9000);
  } finally {
    setBusy(false);
  }
}

export async function runHardwareCheck() {
  if (app.state.connected || app.state.connecting) {
    toast("Отключитесь от автомобиля перед самопроверкой", "warn");
    return;
  }
  const port = $("port-select").value;
  const profileId = $("profile-select").value;
  const baudValue = $("baud-select").value;
  if (!profileId) {
    toast("Выберите профиль ЭБУ", "warn");
    return;
  }
  app.hardwareTestBusy = true;
  app.hardwareResult = null;
  renderConnectionButton();
  renderHardwareButton();
  renderProfileDetectButton();
  renderHardwareTest();
  try {
    const data = await api("/api/hardware-test", {
      port,
      profileId,
      baudRate: baudValue ? Number(baudValue) : undefined,
      simulator: port === "__sim__",
    });
    app.hardwareResult = data.result;
    toast(data.result.summary, data.result.ok ? "ok" : "warn", 9000);
  } catch (error) {
    app.hardwareResult = {
      ok: false,
      summary: error.message,
      steps: [{ key: "api", title: "Самопроверка", status: "error", detail: error.message }],
    };
    toast(error.message, "error", 9000);
  } finally {
    app.hardwareTestBusy = false;
    renderConnectionButton();
    renderHardwareButton();
    renderProfileDetectButton();
    renderHardwareTest();
  }
}

export async function runProfileDetect() {
  if (app.state.connected || app.state.connecting) {
    toast("Отключитесь от автомобиля перед подбором профиля", "warn");
    return;
  }
  const port = $("port-select").value;
  const baudValue = $("baud-select").value;
  app.profileDetectBusy = true;
  app.profileDetectResult = null;
  renderConnectionButton();
  renderHardwareButton();
  renderProfileDetectButton();
  renderProfileDetect();
  try {
    const data = await api("/api/profile-detect", {
      port,
      baudRate: baudValue ? Number(baudValue) : undefined,
      simulator: port === "__sim__",
    });
    app.profileDetectResult = data.result;
    if (data.result.recommendedProfileId) {
      $("profile-select").value = data.result.recommendedProfileId;
      updateProfileHint();
      renderFanIds();
      renderFan();
      saveSelection();
    }
    toast(data.result.summary, data.result.ok ? "ok" : "warn", 9000);
  } catch (error) {
    app.profileDetectResult = {
      ok: false,
      summary: error.message,
      candidates: [],
      recommendedProfileId: null,
    };
    toast(error.message, "error", 9000);
  } finally {
    app.profileDetectBusy = false;
    renderConnectionButton();
    renderHardwareButton();
    renderProfileDetectButton();
    renderProfileDetect();
  }
}
