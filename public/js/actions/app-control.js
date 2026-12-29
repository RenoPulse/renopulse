import { api } from "../api.js";
import { toast } from "../dom.js";

export async function quitApp() {
  if (!window.confirm("Завершить RenoPulse? Связь с автомобилем будет закрыта.")) return;
  try {
    await api("/api/quit", {});
    document.body.innerHTML =
      '<div style="display:grid;place-items:center;height:100vh;color:#8b9aac;font-family:Segoe UI,sans-serif">RenoPulse остановлен. Окно можно закрыть.</div>';
  } catch (error) {
    toast(error.message, "error");
  }
}
