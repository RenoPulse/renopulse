import { api } from "../api.js";
import { $, toast } from "../dom.js";
import { renderState } from "../render.js";
import { app } from "../store.js";

export async function readDtcs() {
  if (!app.state.connected) return;
  try {
    const data = await api("/api/dtcs/read", {});
    app.state = data.state;
    renderState();
    const total =
      (data.dtcs?.stored?.length || 0) +
      (data.dtcs?.pending?.length || 0) +
      (data.dtcs?.permanent?.length || 0);
    if (data.state?.dtcs?.supported === false) {
      toast("ЭБУ не поддерживает стандартное чтение DTC (сервисы 03/18 отклонены)", "warn", 8000);
    } else {
      toast(total ? `Найдено кодов: ${total}` : "Коды неисправностей не найдены", total ? "warn" : "ok");
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

export async function clearDtcs() {
  if (!app.state.connected) return;
  if (!window.confirm("Стереть коды неисправностей из памяти ЭБУ? Действие необратимо.")) {
    return;
  }
  try {
    const data = await api("/api/dtcs/clear", {});
    app.state = data.state;
    renderState();
    toast("Коды неисправностей стёрты", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}

export async function scanEcus() {
  if (!app.state.connected) return;
  const button = $("btn-scan");
  button.disabled = true;
  button.textContent = "Сканирование…";
  try {
    const data = await api("/api/scan", {});
    const answered = (data.found || []).filter((item) => item.answered);
    if (answered.length) {
      toast(`Отвечают адреса: ${answered.map((item) => item.address).join(", ")}`, "ok", 8000);
    } else {
      toast("Ни один адрес не ответил. Проверьте зажигание и K-line.", "warn", 8000);
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Поиск ЭБУ на K-line";
  }
}

export async function refreshIdentity() {
  if (!app.state.connected) return;
  try {
    const data = await api("/api/identity", {});
    app.state = data.state;
    renderState();
    toast("Данные автомобиля обновлены", "ok");
  } catch (error) {
    toast(error.message, "error");
  }
}
