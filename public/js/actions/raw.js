import { api } from "../api.js";
import { $, toast } from "../dom.js";
import { app } from "../store.js";

export async function sendRaw() {
  const input = $("raw-input");
  const command = input.value.trim();
  if (!command) return;
  if (!app.state.connected) {
    toast("Нет связи с адаптером", "warn");
    return;
  }
  const compact = command.toUpperCase().replace(/\s+/g, "");
  const dangerous = /^(04|10|11|14|27|28|2E|2F|30|31|34|35|36|37|3B|85)/.test(compact);
  if (
    dangerous &&
    !window.confirm("Эта команда может менять состояние или записывать данные в ЭБУ. Отправить на свой риск?")
  ) {
    return;
  }

  const output = $("raw-output");
  output.textContent = "…";
  try {
    const data = await api("/api/raw", { command });
    const lines = [`> ${command}`];
    if (data.lines?.length) lines.push(...data.lines);
    if (!data.ok && data.error) lines.push(`! ${data.error}`);
    output.textContent = lines.join("\n");
  } catch (error) {
    output.textContent = `> ${command}\n! ${error.message}`;
  }
}
