import { STORAGE } from "./constants.js";
import { $ } from "./dom.js";
import { app } from "./store.js";

export function currentProfile() {
  const activeId = (app.state.connected || app.state.connecting) && app.state.profileId
    ? app.state.profileId
    : $("profile-select").value;
  return app.profiles.find((p) => p.id === activeId) || null;
}

export function profileFanSupported(profile, speed) {
  const action = profile?.fan?.[speed];
  return Boolean(action && action.type !== "none");
}

export function saveSelection() {
  localStorage.setItem(STORAGE.port, $("port-select").value);
  localStorage.setItem(STORAGE.profile, $("profile-select").value);
  localStorage.setItem(STORAGE.baud, $("baud-select").value);
  localStorage.setItem(STORAGE.duration, $("fan-duration").value);
}
