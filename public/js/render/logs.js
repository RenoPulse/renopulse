import { $ } from "../dom.js";
import { app } from "../store.js";

export function appendLog(entry) {
  app.logs.push(entry);
  if (app.logs.length > 400) app.logs.shift();
  const container = $("log");
  const empty = container.querySelector(".log-empty");
  if (empty) empty.remove();
  container.appendChild(createLogElement(entry));
  while (container.children.length > 400) container.firstElementChild?.remove();
  if ($("log-autoscroll").checked) container.scrollTop = container.scrollHeight;
}

export function createLogElement(entry) {
  const row = document.createElement("div");
  row.className = `log-entry ${entry.level}`;
  const time = document.createElement("span");
  time.className = "log-time";
  time.textContent = new Date(entry.time).toLocaleTimeString("ru-RU", { hour12: false });
  const message = document.createElement("span");
  message.className = "log-msg";
  message.textContent = entry.message;
  row.append(time, message);
  return row;
}

export function renderLogs() {
  const container = $("log");
  container.innerHTML = "";
  if (!app.logs.length) {
    const empty = document.createElement("div");
    empty.className = "log-empty";
    empty.textContent = "Журнал пуст";
    container.appendChild(empty);
    return;
  }
  for (const entry of app.logs) container.appendChild(createLogElement(entry));
  container.scrollTop = container.scrollHeight;
}
