import {
  closeAdaptModal,
  confirmAdaptationReset,
  openAdaptModal,
  updateAdaptModalChecks,
} from "./actions/adaptations.js";
import { quitApp } from "./actions/app-control.js";
import { runHardwareCheck, runProfileDetect, toggleConnect } from "./actions/connection.js";
import { clearDtcs, readDtcs, refreshIdentity, scanEcus } from "./actions/diagnostics.js";
import {
  applyFanIds,
  closeModal,
  confirmFanStart,
  openFanModal,
  stopFan,
  updateModalChecks,
} from "./actions/fan.js";
import {
  cancelIacOperation,
  closeIacModal,
  confirmIacAction,
  openIacModal,
  startIacAnalysis,
} from "./actions/iac.js";
import { sendRaw } from "./actions/raw.js";
import { toggleRecording } from "./actions/recording.js";
import { initIacAssistant } from "./iac-assistant.js";
import { $ } from "./dom.js";
import { saveSelection } from "./profile-utils.js";
import {
  drawChart,
  drawIacCharts,
  loadPorts,
  renderAdaptationReset,
  renderFan,
  renderFanIds,
  renderLogs,
  updateModeBadge,
  updateProfileHint,
} from "./render.js";
import { app } from "./store.js";

export function bindEvents() {
  $("btn-connect").addEventListener("click", toggleConnect);
  $("btn-hw-test").addEventListener("click", runHardwareCheck);
  $("btn-profile-detect").addEventListener("click", runProfileDetect);
  $("btn-refresh-ports").addEventListener("click", loadPorts);
  $("btn-quit").addEventListener("click", quitApp);
  $("port-select").addEventListener("change", () => {
    updateModeBadge();
    saveSelection();
  });
  $("baud-select").addEventListener("change", saveSelection);
  $("profile-select").addEventListener("change", () => {
    updateProfileHint();
    renderFanIds();
    renderFan();
    renderAdaptationReset();
    saveSelection();
  });
  $("fan-duration").addEventListener("change", saveSelection);

  $("btn-dtc-read").addEventListener("click", readDtcs);
  $("btn-dtc-clear").addEventListener("click", clearDtcs);
  $("btn-adapt-reset").addEventListener("click", openAdaptModal);
  $("adapt-modal-close").addEventListener("click", closeAdaptModal);
  $("adapt-modal-cancel").addEventListener("click", closeAdaptModal);
  $("adapt-modal-confirm").addEventListener("click", confirmAdaptationReset);
  for (const checkbox of document.querySelectorAll("[data-adapt-check]")) {
    checkbox.addEventListener("change", updateAdaptModalChecks);
  }
  $("adapt-modal").addEventListener("click", (event) => {
    if (event.target === $("adapt-modal")) closeAdaptModal();
  });
  $("btn-record-toggle").addEventListener("click", toggleRecording);
  $("btn-chart-clear").addEventListener("click", () => {
    app.chartSamples = [];
    app.lastChartSampleAt = 0;
    drawChart();
  });
  $("btn-scan").addEventListener("click", scanEcus);
  $("btn-identity").addEventListener("click", refreshIdentity);
  $("btn-apply-ids").addEventListener("click", () => applyFanIds(false));

  $("btn-iac-analysis").addEventListener("click", startIacAnalysis);
  $("btn-iac-output-test").addEventListener("click", () => openIacModal("output"));
  $("btn-iac-removal-prep").addEventListener("click", () => openIacModal("removal"));
  $("btn-iac-install-prep").addEventListener("click", () => openIacModal("install"));
  $("btn-iac-target-test").addEventListener("click", () => openIacModal("target"));
  $("btn-iac-increase").addEventListener("click", () => openIacModal("increase"));
  $("btn-iac-decrease").addEventListener("click", () => openIacModal("decrease"));
  $("btn-iac-reset").addEventListener("click", () => openIacModal("reset"));
  $("btn-iac-cancel").addEventListener("click", cancelIacOperation);
  $("iac-modal-close").addEventListener("click", closeIacModal);
  $("iac-modal-cancel").addEventListener("click", closeIacModal);
  $("iac-modal-confirm").addEventListener("click", confirmIacAction);
  $("iac-modal").addEventListener("click", (event) => {
    if (event.target === $("iac-modal")) closeIacModal();
  });
  initIacAssistant();

  $("fan-low").addEventListener("click", () => openFanModal(1));
  $("fan-high").addEventListener("click", () => openFanModal(2));
  $("fan-stop").addEventListener("click", stopFan);

  $("modal-close").addEventListener("click", closeModal);
  $("modal-cancel").addEventListener("click", closeModal);
  $("modal-confirm").addEventListener("click", confirmFanStart);
  for (const checkbox of document.querySelectorAll("[data-check]")) {
    checkbox.addEventListener("change", updateModalChecks);
  }
  $("modal").addEventListener("click", (event) => {
    if (event.target === $("modal")) closeModal();
  });

  $("btn-raw-send").addEventListener("click", sendRaw);
  $("raw-input").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      sendRaw();
    }
  });

  $("btn-log-clear").addEventListener("click", () => {
    app.logs = [];
    renderLogs();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("modal").hidden) closeModal();
    if (!$("adapt-modal").hidden) closeAdaptModal();
    if (!$("iac-modal").hidden) closeIacModal();
  });

  window.addEventListener("resize", () => {
    drawChart();
    drawIacCharts();
  });
  $("iac-charts")?.addEventListener("toggle", drawIacCharts);
}
