import { api } from "../api.js";
import { $, toast } from "../dom.js";
import { renderState } from "../render.js";
import { app } from "../store.js";

let pendingAction = null;

const ACTIONS = {
  output: {
    title: "Actuator test РХХ",
    text: "ЭБУ выполнит заводской прогон регулятора холостого хода (Output Control, ID 83h). Клапан может щёлкать и перемещаться. Тест не задаёт направление штока по отдельности — он проверяет управляемость исполнителя целиком.",
    checks: [
      "Зажигание включено, двигатель заглушён",
      "Автомобиль стоит на месте, стояночный тормоз включён",
      "АКБ в норме, руки и одежда не касаются подвижных частей",
      "Понимаю, что ЭБУ будет самостоятельно управлять шаговым клапаном",
    ],
    endpoint: "/api/iac/output-test/start",
    body: () => ({ cycles: Number($("iac-output-cycles").value) || 6, confirm: true }),
  },
  removal: {
    title: "Подготовка РХХ к снятию",
    text: "Будет выполнен короткий заводской actuator test на 2 цикла и обязательная остановка. Это проверит управляемость клапана перед разборкой, но не зафиксирует шток в выдвинутом положении: такой команды в протоколе Sirius/EMS3132 нет. После теста приложение покажет безопасный порядок снятия корпуса клапана.",
    checks: [
      "Зажигание включено, двигатель заглушён",
      "Автомобиль стоит на месте, стояночный тормоз включён",
      "Понимаю, что конечное положение штока не задаётся и не гарантируется",
      "Не буду тянуть или вдавливать шток рукой — клапан снимается за корпус",
    ],
    endpoint: "/api/iac/removal-prep/start",
    body: () => ({ confirm: true }),
  },
  install: {
    title: "Загнать шток РХХ обратно",
    text: "Будет выполнен полный цикл заводского actuator test (1 цикл) с ожиданием завершения и обязательной остановкой. После цикла управление возвращается ЭБУ; клапан не удерживается в промежуточном положении. Если шток остался не в рабочем положении, операцию можно повторить или кратковременно выключить и включить зажигание для самопроверки РХХ.",
    checks: [
      "Зажигание включено, двигатель заглушён",
      "Автомобиль стоит на месте, стояночный тормоз включён",
      "Клапан установлен или надёжно закреплён, руки и одежда не касаются подвижных частей",
      "Понимаю, что ЭБУ будет самостоятельно двигать шток РХХ, и не буду вдавливать его рукой",
      "После возврата штока проверю положение и при необходимости выполню сброс обучения 11 80",
    ],
    endpoint: "/api/iac/install-prep/start",
    body: () => ({ confirm: true }),
  },
  target: {
    title: "Активный тест реакции РХХ",
    text: "На работающем двигателе целевые обороты будут временно увеличены на 2 сервисных шага (обычно +32 об/мин), затем приложение вернёт коррекцию обратным числом шагов и оценит реакцию.",
    checks: [
      "Автомобиль стоит на месте, стояночный тормоз включён",
      "Двигатель работает на спокойном холостом ходу и прогрет",
      "Кондиционер, фары и обогревы выключены, педаль газа не трогаю",
      "Не буду отключать адаптер/зажигание до завершения теста",
      "Понимаю, что сервисная коррекция будет изменена и затем восстановлена",
    ],
    endpoint: "/api/iac/target-test/start",
    body: () => ({ steps: 2, confirm: true }),
  },
  increase: {
    title: "Больше воздуха / +1 шаг",
    text: "Будет отправлена сервисная команда увеличения целевого холостого хода на один шаг (обычно 16 об/мин). Это сохраняемая коррекция ЭБУ, а не мгновенное прямое движение штока.",
    checks: [
      "Автомобиль стоит на месте, педаль газа отпущена",
      "Понимаю, что коррекция сохраняется в ЭБУ",
      "При необходимости верну её кнопкой «−1 шаг» или сбросом адаптаций",
    ],
    endpoint: "/api/iac/target-step",
    body: () => ({ direction: "increase", confirm: true }),
  },
  decrease: {
    title: "Меньше воздуха / −1 шаг",
    text: "Будет отправлена сервисная команда уменьшения целевого холостого хода на один шаг (обычно 16 об/мин). Не используйте для маскировки подсоса воздуха или неисправности.",
    checks: [
      "Автомобиль стоит на месте, педаль газа отпущена",
      "Понимаю, что коррекция сохраняется в ЭБУ",
      "При необходимости верну её кнопкой «+1 шаг» или сбросом адаптаций",
    ],
    endpoint: "/api/iac/target-step",
    body: () => ({ direction: "decrease", confirm: true }),
  },
  reset: {
    title: "Сброс обучения РХХ",
    text: "Для Sirius/EMS3132 будет отправлена команда 11 80 — точечный сброс обучения регулятора холостого хода (apprentissage RR), без полного сброса всех адаптаций 11 FF.",
    checks: [
      "Зажигание включено, двигатель заглушён",
      "Автомобиль стоит на месте, стояночный тормоз включён",
      "Понимаю, что после сброса холостой ход может временно работать нестабильно",
      "После сброса выполню процедуру переобучения из справки карточки",
    ],
    endpoint: "/api/iac/adaptation/reset",
    body: () => ({ confirm: true }),
  },
};

function operationRunningToast() {
  if (app.state.iac?.operation?.running) {
    toast("Дождитесь завершения текущей операции РХХ", "warn");
    return true;
  }
  return false;
}

export async function startIacAnalysis() {
  if (operationRunningToast()) return;
  try {
    const data = await api("/api/iac/analysis/start", {
      seconds: Number($("iac-analysis-duration").value) || 30,
    });
    app.state = data.state;
    renderState();
    toast("Пассивный анализ РХХ запущен — не трогайте педаль газа", "info", 6500);
  } catch (error) {
    toast(error.message, "error", 8000);
  }
}

export function openIacModal(action) {
  if (operationRunningToast()) return;
  if (!app.state.connected) {
    toast("Сначала подключитесь к автомобилю", "warn");
    return;
  }
  const config = ACTIONS[action];
  if (!config) return;
  pendingAction = action;
  $("iac-modal-title").textContent = config.title;
  $("iac-modal-text").textContent = config.text;
  const box = $("iac-modal-checks");
  box.innerHTML = "";
  for (const label of config.checks) {
    const item = document.createElement("li");
    item.innerHTML = `<label><input type="checkbox" data-iac-check /> ${label}</label>`;
    box.appendChild(item);
  }
  for (const checkbox of box.querySelectorAll("[data-iac-check]")) {
    checkbox.addEventListener("change", updateIacModalChecks);
  }
  $("iac-modal-confirm").disabled = true;
  $("iac-modal").hidden = false;
  setTimeout(() => $("iac-modal-confirm").focus(), 60);
}

export function updateIacModalChecks() {
  const checks = [...document.querySelectorAll("[data-iac-check]")];
  $("iac-modal-confirm").disabled = !checks.length || !checks.every((checkbox) => checkbox.checked);
}

export function closeIacModal() {
  $("iac-modal").hidden = true;
  pendingAction = null;
}

export async function confirmIacAction() {
  const action = pendingAction;
  if (!action) return closeIacModal();
  const config = ACTIONS[action];
  closeIacModal();
  try {
    const data = await api(config.endpoint, config.body());
    app.state = data.state;
    renderState();
    toast(`${config.title}: запущено`, "info", 6000);
  } catch (error) {
    toast(error.message, "error", 9000);
  }
}

export async function cancelIacOperation() {
  try {
    const data = await api("/api/iac/cancel", {});
    app.state = data.state;
    renderState();
    toast("Отмена операции РХХ запрошена", "warn");
  } catch (error) {
    toast(error.message, "error");
  }
}
