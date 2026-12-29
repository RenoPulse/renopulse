import { $, clamp } from "../dom.js";
import { currentProfile, profileFanSupported } from "../profile-utils.js";
import { app } from "../store.js";

export function renderFan() {
  const fan = app.state.fan || { speed: 0 };
  const profile = currentProfile();
  const lowSupported = profileFanSupported(profile, "low");
  const highSupported = profileFanSupported(profile, "high");
  const low = $("fan-low");
  const high = $("fan-high");
  low.classList.toggle("active", fan.speed === 1);
  high.classList.toggle("active", fan.speed === 2);
  low.querySelector(".fan-state").textContent = fan.speed === 1 ? "Работает" : lowSupported ? "Выкл" : "Недоступно";
  high.querySelector(".fan-state").textContent = fan.speed === 2 ? "Работает" : highSupported ? "Выкл" : "Недоступно";
  $("fan-stop").disabled = !fan.speed;

  const timer = $("fan-timer");
  timer.classList.toggle("active", Boolean(fan.speed));
  const total = Number(fan.total) || Number($("fan-duration").value) || 20;
  const left = Number(fan.secondsLeft) || 0;
  $("fan-seconds").textContent = fan.speed ? String(left) : "—";
  $("fan-ring").style.strokeDashoffset = String(100 - clamp(left / total, 0, 1) * 100);
  $("fan-ring").style.stroke = fan.speed === 2 ? "var(--red)" : "var(--amber)";

  const status = $("fan-status");
  if (fan.error) {
    status.className = "fan-status err";
    status.textContent = `Остановка не подтверждена: ${fan.error}. Проверьте вентилятор вручную и повторите СТОП.`;
  } else if (fan.speed) {
    status.className = "fan-status on";
    status.textContent = `Скорость ${fan.speed} · ${fan.command || ""} · осталось ${left} с`;
  } else {
    status.className = "fan-status";
    status.textContent = !lowSupported && !highSupported
      ? "Для этого профиля доступна только диагностика OBD — тест вентилятора отключён"
      : app.state.connected
        ? "Вентилятор не активен"
        : "Подключитесь к автомобилю";
  }

  const disabled = !app.state.connected || Boolean(app.state.connecting);
  low.disabled = disabled || !lowSupported;
  high.disabled = disabled || !highSupported;
}
