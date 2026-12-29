import { api } from "../api.js";
import { toast } from "../dom.js";
import { renderState } from "../render.js";
import { app } from "../store.js";

export async function toggleRecording() {
  try {
    const active = Boolean(app.state.recording?.active);
    const data = await api(active ? "/api/recording/stop" : "/api/recording/start", {});
    app.state = data.state;
    renderState();
    toast(
      active
        ? `Запись остановлена, точек: ${app.state.recording?.samples ?? 0}. Нажмите «Скачать».`
        : "Запись параметров начата",
      active ? "info" : "ok",
    );
  } catch (error) {
    toast(error.message, "error");
  }
}
