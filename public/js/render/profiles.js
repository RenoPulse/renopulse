import { STORAGE } from "../constants.js";
import { $, escapeHtml } from "../dom.js";
import { currentProfile, profileFanSupported } from "../profile-utils.js";
import { app } from "../store.js";

export function renderProfiles() {
  const select = $("profile-select");
  const stored = localStorage.getItem(STORAGE.profile);
  const activeProfile = (app.state.connected || app.state.connecting) && app.state.profileId ? app.state.profileId : "";
  const current = activeProfile || select.value || stored;
  select.innerHTML = "";
  for (const profile of app.profiles) {
    select.add(new Option(profile.name, profile.id));
  }
  if (current && app.profiles.some((p) => p.id === current)) select.value = current;
  else if (app.profiles[0]) select.value = app.profiles[0].id;
  updateProfileHint();
  renderFanIds();
}

export function updateProfileHint() {
  const profile = currentProfile();
  const hint = $("profile-hint");
  if (!profile) {
    hint.textContent = "Профиль не выбран";
    return;
  }
  const fanSupported = profileFanSupported(profile, "low") || profileFanSupported(profile, "high");
  const status = !fanSupported
    ? "только диагностика OBD · вентилятор недоступен"
    : profile.verified
      ? "команды проверены"
      : "ID требует проверки";
  hint.innerHTML = `${escapeHtml(profile.vehicle)} · ${escapeHtml(profile.ecu)}<br><span class="${profile.verified && fanSupported ? "hint-ok" : "hint-warn"}">${status}</span>`;
}

export function renderFanIds() {
  const profile = currentProfile();
  const changed = profile?.id !== app.renderedProfile?.id;
  if (changed && app.renderedProfile) {
    app.fanIdDrafts.set(app.renderedProfile.id, {
      low: $("fan-id-low").value,
      high: $("fan-id-high").value,
    });
  }
  let anySupported = false;
  for (const [speed, fallback] of [["low", "9F"], ["high", "A0"]]) {
    const input = $(`fan-id-${speed}`);
    const supported = profileFanSupported(profile, speed);
    if (changed) {
      input.value = supported
        ? app.fanIdDrafts.get(profile.id)?.[speed] ?? localStorage.getItem(`renopulse.fanid.${profile.id}.${speed}`) ?? ""
        : "";
    }
    input.placeholder = supported ? profile.fan[speed].id || fallback : "недоступно";
    input.disabled = !supported;
    anySupported ||= supported;
  }
  $("btn-apply-ids").disabled = !anySupported;
  app.renderedProfile = profile;
}
