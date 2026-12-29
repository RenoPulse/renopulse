import {
  appendLog,
  renderAll,
  renderLogs,
  renderProfiles,
  renderServerStatus,
  renderState,
} from "./render.js";
import { app } from "./store.js";

export function connectWs() {
  if (app.wsTimer) {
    clearTimeout(app.wsTimer);
    app.wsTimer = null;
  }
  const proto = location.protocol === "https:" ? "wss" : "ws";
  app.ws = new WebSocket(`${proto}://${location.host}/ws`);

  app.ws.onopen = () => {
    renderServerStatus(true);
  };

  app.ws.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.type === "hello") {
      if (Array.isArray(message.profiles)) {
        app.profiles = message.profiles;
        renderProfiles();
      }
      if (message.state) {
        app.state = message.state;
        renderAll();
      }
      if (Array.isArray(message.logs)) {
        app.logs = message.logs;
        renderLogs();
      }
    } else if (message.type === "state") {
      app.state = message.state;
      renderState();
    } else if (message.type === "log" && message.entry) {
      appendLog(message.entry);
    }
  };

  app.ws.onclose = () => {
    renderServerStatus(false);
    app.wsTimer = setTimeout(connectWs, 1600);
  };

  app.ws.onerror = () => {
    try {
      app.ws.close();
    } catch {
      // ignore
    }
  };
}
