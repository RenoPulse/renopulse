(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const STORAGE = {
    port: "renopulse.port",
    profile: "renopulse.profile",
    baud: "renopulse.baud",
    duration: "renopulse.duration",
  };

  const LIVE_DEFS = [
    { key: "rpm", name: "Обороты", unit: "об/мин", digits: 0, min: 0, max: 7000 },
    { key: "coolant", name: "Температура ОЖ", unit: "°C", digits: 0, min: 0, max: 120 },
    { key: "speed", name: "Скорость", unit: "км/ч", digits: 0, min: 0, max: 220 },
    { key: "voltage", name: "Напряжение", unit: "В", digits: 1, min: 8, max: 15 },
    { key: "load", name: "Нагрузка", unit: "%", digits: 0, min: 0, max: 100 },
    { key: "throttle", name: "Дроссель", unit: "%", digits: 0, min: 0, max: 100 },
    { key: "intake", name: "Темп. воздуха", unit: "°C", digits: 0, min: -20, max: 80 },
    { key: "maf", name: "Расход воздуха", unit: "г/с", digits: 1, min: 0, max: 120 },
    { key: "map", name: "Давление во впуске", unit: "кПа", digits: 0, min: 0, max: 110 },
    { key: "fuelPressure", name: "Давление топлива", unit: "кПа", digits: 0, min: 0, max: 600 },
    { key: "timingAdvance", name: "Опережение зажигания", unit: "°", digits: 1, min: -20, max: 60 },
    { key: "fuelLevel", name: "Уровень топлива", unit: "%", digits: 0, min: 0, max: 100 },
    { key: "fuelTrimShort", name: "Краткосрочная коррекция", unit: "%", digits: 1, min: -25, max: 25 },
    { key: "fuelTrimLong", name: "Долгосрочная коррекция", unit: "%", digits: 1, min: -25, max: 25 },
    { key: "runtime", name: "Время с запуска", unit: "с", digits: 0, min: 0, max: 600 },
  ];

  const EMPTY_STATE = {
    connected: false,
    connecting: false,
    demo: false,
    port: null,
    baudRate: null,
    profileId: null,
    adapter: null,
    vin: null,
    ecu: null,
    live: {},
    dtcs: { stored: [], pending: [], permanent: [], readAt: null, supported: true },
    monitor: { mil: null, dtcCount: null, compressionIgnition: null, readiness: [], readAt: null },
    freezeFrame: { dtc: null, values: {}, raw: null, readAt: null },
    recording: { active: false, startedAt: null, samples: 0, lastSampleAt: null },
    fan: { speed: 0, until: null, total: 0, secondsLeft: 0, command: null, error: null },
    adaptationReset: { inProgress: false, lastAt: null, lastOk: null, lastMessage: null },
    scanning: false,
    error: null,
    lastUpdate: 0,
  };

  let state = structuredClone(EMPTY_STATE);
  let profiles = [];
  let renderedProfile = null;
  const fanIdDrafts = new Map();
  let ports = [];
  let logs = [];
  let ws = null;
  let wsTimer = null;
  let pendingSpeed = 1;
  let adaptationResetBusy = false;
  let lastError = "";
  let busy = false;
  let hardwareTestBusy = false;
  let hardwareResult = null;
  let profileDetectBusy = false;
  let profileDetectResult = null;
  let chartSamples = [];
  let lastChartSampleAt = 0;
  const CHART_MAX_SAMPLES = 240;

  /* ----------------------------- API ----------------------------- */

  async function api(path, body) {
    const options = body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    };
    const response = await fetch(path, options);
    const data = await response.json().catch(() => ({
      ok: false,
      error: `HTTP ${response.status}`,
    }));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }
    return data;
  }

  /* --------------------------- Helpers --------------------------- */

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value, digits = 0) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
    return Number(value).toFixed(digits);
  }

  function toast(message, type = "info", timeout = 5200) {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    $("toasts").appendChild(el);
    setTimeout(() => {
      el.classList.add("hide");
      setTimeout(() => el.remove(), 220);
    }, timeout);
  }

  function setBusy(value) {
    busy = value;
    renderConnectionButton();
    renderHardwareButton();
    renderProfileDetectButton();
  }

  function currentProfile() {
    const activeId = (state.connected || state.connecting) && state.profileId
      ? state.profileId
      : $("profile-select").value;
    return profiles.find((p) => p.id === activeId) || null;
  }

  function profileFanSupported(profile, speed) {
    const action = profile?.fan?.[speed];
    return Boolean(action && action.type !== "none");
  }

  function saveSelection() {
    localStorage.setItem(STORAGE.port, $("port-select").value);
    localStorage.setItem(STORAGE.profile, $("profile-select").value);
    localStorage.setItem(STORAGE.baud, $("baud-select").value);
    localStorage.setItem(STORAGE.duration, $("fan-duration").value);
  }

  /* --------------------------- WebSocket -------------------------- */

  function connectWs() {
    if (wsTimer) {
      clearTimeout(wsTimer);
      wsTimer = null;
    }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);

    ws.onopen = () => {
      renderServerStatus(true);
    };

    ws.onmessage = (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "hello") {
        if (Array.isArray(message.profiles)) {
          profiles = message.profiles;
          renderProfiles();
        }
        if (message.state) {
          state = message.state;
          renderAll();
        }
        if (Array.isArray(message.logs)) {
          logs = message.logs;
          renderLogs();
        }
      } else if (message.type === "state") {
        state = message.state;
        renderState();
      } else if (message.type === "log" && message.entry) {
        appendLog(message.entry);
      }
    };

    ws.onclose = () => {
      renderServerStatus(false);
      wsTimer = setTimeout(connectWs, 1600);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }

  function renderServerStatus(online) {
    if (!online) {
      const pill = $("pill-conn");
      pill.className = "pill danger";
      pill.querySelector("span").textContent = "Нет связи с сервером";
    } else {
      renderState();
    }
  }

  /* ---------------------------- Boot ----------------------------- */

  async function boot() {
    buildTicks("coolant-ticks");
    buildTicks("rpm-ticks");
    buildLiveRows();
    bindEvents();
    restoreSelections();

    try {
      const [profilesData, stateData] = await Promise.all([
        api("/api/profiles"),
        api("/api/state"),
      ]);
      profiles = profilesData.profiles || [];
      state = stateData.state || structuredClone(EMPTY_STATE);
      renderProfiles();
      renderAll();
    } catch (error) {
      toast(`Сервер недоступен: ${error.message}`, "error");
    }

    await loadPorts();
    connectWs();
  }

  function restoreSelections() {
    const baud = localStorage.getItem(STORAGE.baud);
    if (baud !== null) $("baud-select").value = baud;
    const duration = localStorage.getItem(STORAGE.duration);
    if (duration) $("fan-duration").value = duration;
  }

  /* --------------------------- Ports ----------------------------- */

  async function loadPorts() {
    const button = $("btn-refresh-ports");
    button.disabled = true;
    try {
      const data = await api("/api/ports");
      ports = data.ports || [];
      renderPorts();
    } catch (error) {
      toast(`Не удалось получить список портов: ${error.message}`, "error");
    } finally {
      button.disabled = false;
    }
  }

  function renderPorts() {
    const select = $("port-select");
    const stored = localStorage.getItem(STORAGE.port);
    const activePort = (state.connected || state.connecting) && state.port ? state.port : "";
    const current = activePort || select.value || stored || "";
    select.innerHTML = "";

    const demo = new Option("Демо-стенд (симулятор)", "__sim__");
    select.add(demo);

    for (const port of ports) {
      const details = [port.friendlyName, port.manufacturer].filter(Boolean).join(" · ");
      const label = `${port.path}${details ? ` — ${details}` : ""}${port.likelyAdapter ? "  ● адаптер" : ""}`;
      select.add(new Option(label, port.path));
    }

    if ([...select.options].some((option) => option.value === current)) {
      select.value = current;
    } else {
      const adapter =
        ports.find((port) => port.likelyAdapter) ||
        ports.find((port) => port.path !== "COM1") ||
        ports[0];
      select.value = adapter ? adapter.path : "__sim__";
    }

    updateModeBadge();
    if (!ports.length && !state.connected) {
      $("conn-note").className = "conn-note";
      $("conn-note").innerHTML =
        '<span class="dot small"></span> USB-адаптер не найден — доступен демо-стенд';
    }
  }

  function updateModeBadge() {
    const simulator = $("port-select").value === "__sim__";
    $("conn-mode").textContent = simulator ? "ДЕМО" : "USB";
    $("conn-mode").classList.toggle("zero", simulator);
  }

  /* -------------------------- Profiles --------------------------- */

  function renderProfiles() {
    const select = $("profile-select");
    const stored = localStorage.getItem(STORAGE.profile);
    const activeProfile = (state.connected || state.connecting) && state.profileId ? state.profileId : "";
    const current = activeProfile || select.value || stored;
    select.innerHTML = "";
    for (const profile of profiles) {
      select.add(new Option(profile.name, profile.id));
    }
    if (current && profiles.some((p) => p.id === current)) select.value = current;
    else if (profiles[0]) select.value = profiles[0].id;
    updateProfileHint();
    renderFanIds();
  }

  function updateProfileHint() {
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

  function renderFanIds() {
    const profile = currentProfile();
    const changed = profile?.id !== renderedProfile?.id;
    if (changed && renderedProfile) {
      fanIdDrafts.set(renderedProfile.id, {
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
          ? fanIdDrafts.get(profile.id)?.[speed] ?? localStorage.getItem(`renopulse.fanid.${profile.id}.${speed}`) ?? ""
          : "";
      }
      input.placeholder = supported ? profile.fan[speed].id || fallback : "недоступно";
      input.disabled = !supported;
      anySupported ||= supported;
    }
    $("btn-apply-ids").disabled = !anySupported;
    renderedProfile = profile;
  }

  function escapeHtml(text) {
    return String(text)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  /* --------------------------- Gauges ---------------------------- */

  function buildTicks(id) {
    const group = $(id);
    if (!group) return;
    const ns = "http://www.w3.org/2000/svg";
    group.innerHTML = "";
    for (let i = 0; i <= 8; i++) {
      const angle = ((135 + (270 * i) / 8) * Math.PI) / 180;
      const inner = 61;
      const outer = i % 2 === 0 ? 71 : 67;
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", (100 + inner * Math.cos(angle)).toFixed(2));
      line.setAttribute("y1", (100 + inner * Math.sin(angle)).toFixed(2));
      line.setAttribute("x2", (100 + outer * Math.cos(angle)).toFixed(2));
      line.setAttribute("y2", (100 + outer * Math.sin(angle)).toFixed(2));
      if (i % 2 === 0) line.classList.add("major");
      group.appendChild(line);
    }
  }

  function setArc(id, fraction) {
    const el = $(id);
    if (!el) return;
    el.style.strokeDashoffset = String(100 - clamp(fraction, 0, 1) * 100);
  }

  function setNeedle(id, fraction) {
    const el = $(id);
    if (!el) return;
    const angle = -135 + 270 * clamp(fraction, 0, 1);
    el.style.transform = `rotate(${angle}deg)`;
  }

  function renderGauges() {
    const live = state.live || {};

    const coolant = Number(live.coolant);
    const hasCoolant = Number.isFinite(coolant) && live.coolant !== undefined;
    setArc("coolant-arc", hasCoolant ? coolant / 120 : 0);
    setNeedle("coolant-needle", hasCoolant ? coolant / 120 : 0);
    $("coolant-value").textContent = hasCoolant ? Math.round(coolant) : "—";
    $("coolant-arc").classList.toggle("hot", hasCoolant && coolant > 100);
    const coolantState = $("coolant-state");
    if (!hasCoolant) {
      coolantState.textContent = "нет данных";
      coolantState.className = "gauge-state";
    } else if (coolant < 55) {
      coolantState.textContent = "прогрев";
      coolantState.className = "gauge-state warn";
    } else if (coolant <= 100) {
      coolantState.textContent = "норма";
      coolantState.className = "gauge-state ok";
    } else {
      coolantState.textContent = "перегрев";
      coolantState.className = "gauge-state bad";
    }

    const rpm = Number(live.rpm);
    const hasRpm = Number.isFinite(rpm) && live.rpm !== undefined;
    setArc("rpm-arc", hasRpm ? rpm / 7000 : 0);
    setNeedle("rpm-needle", hasRpm ? rpm / 7000 : 0);
    $("rpm-value").textContent = hasRpm ? Math.round(rpm) : "—";
    const rpmState = $("rpm-state");
    if (!hasRpm) {
      rpmState.textContent = "нет данных";
      rpmState.className = "gauge-state";
    } else if (rpm < 50) {
      rpmState.textContent = "двигатель заглушён";
      rpmState.className = "gauge-state";
    } else if (rpm < 900) {
      rpmState.textContent = "холостой ход";
      rpmState.className = "gauge-state ok";
    } else {
      rpmState.textContent = "работает";
      rpmState.className = "gauge-state warn";
    }

    const voltage = Number(live.voltage ?? state.adapter?.voltage);
    const hasVoltage = Number.isFinite(voltage) && voltage > 0;
    $("voltage-value").textContent = hasVoltage ? voltage.toFixed(1) : "—";
    $("voltage-bar").style.width = hasVoltage
      ? `${clamp(((voltage - 10) / 5) * 100, 0, 100)}%`
      : "0%";
    const voltageHint = $("voltage-hint");
    if (!hasVoltage) {
      voltageHint.textContent = "нет данных";
    } else if (voltage < 11.6) {
      voltageHint.textContent = "низкое — проверьте АКБ";
    } else if (voltage < 13.2) {
      voltageHint.textContent = "норма (зажигание включено)";
    } else {
      voltageHint.textContent = "зарядка идёт";
    }

    $("fuel-value").textContent = Number.isFinite(Number(live.throttle))
      ? `${Math.round(Number(live.throttle))} %`
      : "—";
    $("speed-value").textContent = Number.isFinite(Number(live.speed))
      ? `${Math.round(Number(live.speed))} км/ч`
      : "—";
  }

  /* -------------------------- Live data -------------------------- */

  function buildLiveRows() {
    const list = $("live-list");
    list.innerHTML = "";
    for (const def of LIVE_DEFS) {
      const row = document.createElement("div");
      row.className = "live-row";
      row.innerHTML = `
        <span class="live-name">${escapeHtml(def.name)}</span>
        <span class="live-val" id="live-${def.key}">—</span>
        <span class="live-bar"><i id="livebar-${def.key}"></i></span>
      `;
      list.appendChild(row);
    }
  }

  function renderLive() {
    const live = state.live || {};
    for (const def of LIVE_DEFS) {
      const value = live[def.key];
      const valueEl = $(`live-${def.key}`);
      const barEl = $(`livebar-${def.key}`);
      if (!valueEl || !barEl) continue;
      if (value === null || value === undefined || !Number.isFinite(Number(value))) {
        valueEl.innerHTML = "—";
        barEl.style.width = "0%";
        continue;
      }
      const n = Number(value);
      valueEl.innerHTML = `${num(n, def.digits)}<small>${escapeHtml(def.unit)}</small>`;
      const fraction = (n - def.min) / (def.max - def.min);
      barEl.style.width = `${clamp(fraction * 100, 0, 100)}%`;
    }
    $("live-dot").classList.toggle("on", Boolean(state.connected));
  }

  /* ---------------------------- Chart ---------------------------- */

  function collectChartSample() {
    if (!state.connected) {
      drawChart();
      return;
    }
    const now = Date.now();
    if (now - lastChartSampleAt < 1000) return;
    lastChartSampleAt = now;

    const live = state.live || {};
    const numeric = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
    chartSamples.push({
      t: now,
      coolant: numeric(live.coolant),
      voltage: numeric(live.voltage ?? state.adapter?.voltage),
      fan: Number(state.fan?.speed || 0),
    });
    if (chartSamples.length > CHART_MAX_SAMPLES) {
      chartSamples.splice(0, chartSamples.length - CHART_MAX_SAMPLES);
    }
    drawChart();
  }

  function drawChart() {
    const canvas = $("live-chart");
    if (!canvas) return;
    const width = Math.max(280, Math.floor(canvas.getBoundingClientRect().width));
    const height = 178;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(255,255,255,0.018)";
    ctx.fillRect(0, 0, width, height);

    if (chartSamples.length < 2) {
      ctx.fillStyle = "#6f7f95";
      ctx.font = "12px Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("График появится после нескольких секунд опроса", width / 2, height / 2);
      return;
    }

    const left = 44;
    const right = 12;
    const plotWidth = width - left - right;
    const t0 = chartSamples[0].t;
    const t1 = Math.max(chartSamples[chartSamples.length - 1].t, t0 + 1000);
    const x = (time) => left + ((time - t0) / (t1 - t0)) * plotWidth;
    const yFor = (value, min, max, top, laneHeight) =>
      top + (1 - clamp((value - min) / (max - min), 0, 1)) * laneHeight;

    function lane(top, laneHeight, title, minText, maxText) {
      ctx.strokeStyle = "rgba(148,163,184,0.18)";
      ctx.lineWidth = 1;
      ctx.strokeRect(left, top, plotWidth, laneHeight);
      ctx.fillStyle = "#66788f";
      ctx.font = "10px Segoe UI, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(title, 6, top + 11);
      ctx.textAlign = "right";
      ctx.fillText(maxText, left - 5, top + 10);
      ctx.fillText(minText, left - 5, top + laneHeight);
      for (const fraction of [0.5]) {
        const y = top + laneHeight * fraction;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + plotWidth, y);
        ctx.strokeStyle = "rgba(148,163,184,0.09)";
        ctx.stroke();
      }
    }

    lane(14, 66, "ОЖ", "40", "120");
    lane(96, 48, "АКБ", "10", "15");

    function dashedLimit(value, min, max, top, laneHeight, color) {
      const y = yFor(value, min, max, top, laneHeight);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotWidth, y);
      ctx.stroke();
      ctx.restore();
    }

    dashedLimit(100, 40, 120, 14, 66, "rgba(248,113,113,0.42)");
    dashedLimit(11, 10, 15, 96, 48, "rgba(251,191,36,0.42)");

    function drawLine(key, min, max, top, laneHeight, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      for (const sample of chartSamples) {
        if (sample[key] === null) {
          started = false;
          continue;
        }
        const px = x(sample.t);
        const py = yFor(sample[key], min, max, top, laneHeight);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    drawLine("coolant", 40, 120, 14, 66, "#fb7185");
    drawLine("voltage", 10, 15, 96, 48, "#38bdf8");

    const stripTop = 158;
    const stripHeight = 9;
    ctx.fillStyle = "rgba(148,163,184,0.10)";
    ctx.fillRect(left, stripTop, plotWidth, stripHeight);
    for (let i = 0; i < chartSamples.length; i++) {
      const sample = chartSamples[i];
      if (!sample.fan) continue;
      const next = chartSamples[i + 1];
      const x0 = x(sample.t);
      const x1 = next ? x(next.t) : x(sample.t) + Math.max(2, plotWidth / CHART_MAX_SAMPLES);
      ctx.fillStyle = sample.fan === 2 ? "rgba(248,113,113,0.78)" : "rgba(251,191,36,0.72)";
      ctx.fillRect(x0, stripTop, Math.max(2, x1 - x0), stripHeight);
    }

    ctx.fillStyle = "#66788f";
    ctx.font = "10px Segoe UI, sans-serif";
    ctx.textAlign = "right";
    const minutes = Math.max(1, Math.round((t1 - t0) / 60000));
    ctx.fillText(`последние ${minutes} мин`, width - 12, height - 3);
  }

  /* ----------------------------- DTC ----------------------------- */

  function renderDtc() {
    const dtcs = state.dtcs || { stored: [], pending: [], permanent: [] };
    const all = [...dtcs.stored, ...dtcs.pending, ...dtcs.permanent];
    const count = $("dtc-count");
    const unsupported = dtcs.supported === false;
    count.textContent = unsupported ? "—" : String(all.length);
    count.classList.toggle("zero", unsupported || all.length === 0);

    const list = $("dtc-list");
    list.innerHTML = "";
    if (!all.length && unsupported) {
      list.className = "dtc-list empty";
      list.textContent = dtcs.readAt
        ? "ЭБУ не поддерживает стандартное чтение DTC (03/18 отклонены) — наличие ошибок по этому ответу определить нельзя"
        : "ЭБУ не поддерживает стандартное чтение DTC";
      return;
    }
    if (!all.length) {
      list.className = "dtc-list empty";
      list.textContent = dtcs.readAt ? "Коды неисправностей не найдены" : "Коды ещё не считаны";
      return;
    }
    list.className = "dtc-list";

    const groups = [
      ["Сохранённые", dtcs.stored],
      ["Ожидающие", dtcs.pending],
      ["Постоянные", dtcs.permanent],
    ];
    for (const [title, items] of groups) {
      if (!items || !items.length) continue;
      const header = document.createElement("div");
      header.className = "dtc-group";
      header.textContent = title;
      list.appendChild(header);
      for (const dtc of items) {
        const item = document.createElement("div");
        item.className = "dtc-item";
        const code = document.createElement("span");
        code.className = "dtc-code";
        code.textContent = dtc.code;
        const body = document.createElement("div");
        body.className = "dtc-body";
        const desc = document.createElement("div");
        desc.className = "dtc-desc";
        desc.textContent = dtc.description;
        const kind = document.createElement("div");
        kind.className = "dtc-kind";
        kind.textContent = `raw ${dtc.raw}`;
        body.append(desc, kind);
        item.append(code, body);
        list.appendChild(item);
      }
    }
  }

  function adaptationResetConfig() {
    const cfg = currentProfile()?.adaptationReset;
    if (!cfg || !Array.isArray(cfg.commands) || !cfg.commands.length) return null;
    return cfg;
  }

  function renderAdaptationReset() {
    const cfg = adaptationResetConfig();
    const info = state.adaptationReset || {};
    const running = adaptationResetBusy || Boolean(info.inProgress);
    const badge = $("adapt-badge");
    const hint = $("adapt-hint");
    const cmdEl = $("adapt-cmd");
    const statusEl = $("adapt-status");
    const button = $("btn-adapt-reset");
    if (!badge || !button) return;

    if (running) {
      badge.textContent = "выполняется";
      badge.classList.remove("zero");
    } else if (info.lastAt && info.lastOk === true) {
      badge.textContent = "сброшены";
      badge.classList.remove("zero");
    } else if (info.lastAt && info.lastOk === false) {
      badge.textContent = "ошибка";
      badge.classList.remove("zero");
    } else {
      badge.textContent = "—";
      badge.classList.add("zero");
    }

    hint.textContent = cfg
      ? cfg.description || "Сброс обученных значений двигателя по команде профиля."
      : "Для выбранного профиля команда сброса адаптаций не настроена.";
    cmdEl.hidden = !cfg;
    cmdEl.textContent = cfg ? `Команды: ${cfg.commands.join("  →  ")}` : "";

    button.disabled =
      !state.connected ||
      !cfg ||
      running ||
      Boolean(state.fan?.speed) ||
      Boolean(state.scanning);
    button.textContent = running ? "Сброс адаптаций выполняется…" : "Сбросить адаптации";

    statusEl.hidden = !info.lastMessage;
    statusEl.className = "adapt-status" + (info.lastOk === true ? " ok" : info.lastOk === false ? " bad" : "");
    statusEl.textContent = info.lastMessage || "";
  }

  function renderDiagnostics() {
    const monitor = state.monitor || { mil: null, readiness: [], readAt: null };
    const mil = $("mil-state");
    if (monitor.mil === null || monitor.mil === undefined) {
      mil.textContent = "не считано";
      mil.className = "";
    } else {
      mil.textContent = monitor.mil ? "включена" : "выключена";
      mil.className = monitor.mil ? "bad" : "ok";
    }

    const supported = (monitor.readiness || []).filter((item) => item.supported);
    const incomplete = supported.filter((item) => item.complete === false);
    const readiness = $("readiness-state");
    if (!monitor.readAt) {
      readiness.textContent = "не считано";
      readiness.className = "";
    } else if (!supported.length) {
      readiness.textContent = "ЭБУ не сообщил";
      readiness.className = "";
    } else {
      readiness.textContent = incomplete.length
        ? `не готовы: ${incomplete.length}/${supported.length}`
        : `готовы все (${supported.length})`;
      readiness.className = incomplete.length ? "warn" : "ok";
      readiness.title = incomplete.length
        ? incomplete.map((item) => item.name).join(", ")
        : supported.map((item) => item.name).join(", ");
    }

    const freezeBox = $("freeze-box");
    const freeze = state.freezeFrame || { dtc: null, values: {} };
    if (!freeze.dtc) {
      freezeBox.hidden = true;
      freezeBox.innerHTML = "";
      return;
    }

    const rows = LIVE_DEFS
      .filter((def) => freeze.values?.[def.key] !== undefined)
      .map((def) => {
        const value = freeze.values[def.key];
        return `<div><span>${escapeHtml(def.name)}</span><b>${num(value, def.digits)} ${escapeHtml(def.unit)}</b></div>`;
      })
      .join("");
    freezeBox.hidden = false;
    freezeBox.innerHTML = `
      <div class="freeze-title">Freeze frame <span class="mono">${escapeHtml(freeze.dtc)}</span></div>
      ${rows || '<div class="freeze-empty">ЭБУ не вернул значения стандартных PID</div>'}
    `;
  }

  function renderRecording() {
    const recording = state.recording || { active: false, samples: 0 };
    const button = $("btn-record-toggle");
    const status = $("record-status");
    button.classList.toggle("recording", Boolean(recording.active));
    button.textContent = recording.active ? "■ Остановить" : "● Запись CSV";
    button.disabled = !state.connected && !recording.active;
    status.textContent = recording.active
      ? `запись · ${recording.samples} точек`
      : recording.samples
        ? `готово · ${recording.samples} точек`
        : "не записывается";
    status.classList.toggle("on", Boolean(recording.active));
  }

  /* ----------------------------- Fan ----------------------------- */

  function renderFan() {
    const fan = state.fan || { speed: 0 };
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
        : state.connected
          ? "Вентилятор не активен"
          : "Подключитесь к автомобилю";
    }

    const disabled = !state.connected || Boolean(state.connecting);
    low.disabled = disabled || !lowSupported;
    high.disabled = disabled || !highSupported;
  }

  /* -------------------------- Connection ------------------------- */

  function renderHardwareButton() {
    const button = $("btn-hw-test");
    if (!button) return;
    button.disabled = hardwareTestBusy || profileDetectBusy || busy || state.connected || state.connecting;
    button.textContent = hardwareTestBusy ? "Проверка…" : "Проверить драйвер и кабель";
  }

  function renderProfileDetectButton() {
    const button = $("btn-profile-detect");
    if (!button) return;
    button.disabled = hardwareTestBusy || profileDetectBusy || busy || state.connected || state.connecting;
    button.textContent = profileDetectBusy ? "Подбор…" : "Подобрать профиль Logan";
  }

  function renderHardwareTest() {
    const box = $("hw-test");
    if (!box) return;
    if (!hardwareTestBusy && !hardwareResult) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    if (hardwareTestBusy) {
      box.innerHTML = '<div class="hw-summary">Идёт проверка COM-порта, адаптера и линии связи…</div>';
      return;
    }

    const rows = (hardwareResult.steps || []).map((step) => {
      const mark = step.status === "ok" ? "OK" : step.status === "warn" ? "!" : step.status === "skipped" ? "—" : "×";
      return `<div class="hw-step ${step.status}">
        <span class="hw-mark">${mark}</span>
        <div><b>${escapeHtml(step.title)}</b><p>${escapeHtml(step.detail)}</p>${step.advice ? `<small>${escapeHtml(step.advice)}</small>` : ""}</div>
      </div>`;
    }).join("");
    box.innerHTML = `<div class="hw-summary ${hardwareResult.ok ? "ok" : "bad"}">${escapeHtml(hardwareResult.summary)}</div>${rows}`;
  }

  function renderProfileDetect() {
    const box = $("profile-detect");
    if (!box) return;
    if (!profileDetectBusy && !profileDetectResult) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    if (profileDetectBusy) {
      box.innerHTML = '<div class="hw-summary">Подбор профиля: пробую профили Logan/Renault на выбранном порту…</div>';
      return;
    }

    const rows = (profileDetectResult.candidates || []).map((item) => {
      const status = item.status === "ok" ? "ok" : item.status === "no-response" ? "warn" : "error";
      const mark = item.status === "ok" ? "OK" : item.status === "no-response" ? "—" : "×";
      const useBtn = item.status === "ok"
        ? `<button class="link-btn use-profile-btn" data-profile-id="${escapeHtml(item.profileId)}">Использовать</button>`
        : "";
      return `<div class="hw-step ${status}">
        <span class="hw-mark">${mark}</span>
        <div>
          <b>${escapeHtml(item.name)}</b>
          <p>${escapeHtml(item.ecu)} · ${escapeHtml(item.detail)}</p>
          ${useBtn}
        </div>
      </div>`;
    }).join("");
    box.innerHTML = `<div class="hw-summary ${profileDetectResult.ok ? "ok" : "bad"}">${escapeHtml(profileDetectResult.summary)}</div>${rows}`;

    for (const btn of box.querySelectorAll(".use-profile-btn")) {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-profile-id");
        if (!id) return;
        $("profile-select").value = id;
        updateProfileHint();
        renderFanIds();
        renderFan();
        saveSelection();
        toast(`Выбран профиль: ${currentProfile()?.name ?? id}`, "ok");
      });
    }
  }

  function renderConnectionButton() {
    const button = $("btn-connect");
    if (busy || state.connecting) {
      button.textContent = "Подключение…";
      button.disabled = true;
      button.classList.remove("connected");
      return;
    }
    button.disabled = hardwareTestBusy || profileDetectBusy;
    if (state.connected) {
      button.textContent = "Отключиться";
      button.classList.add("connected");
    } else {
      button.textContent = "Подключиться";
      button.classList.remove("connected");
    }
  }

  function renderState() {
    const pill = $("pill-conn");
    if (state.connecting) {
      pill.className = "pill busy";
      pill.querySelector("span").textContent = "Подключение…";
    } else if (state.connected) {
      pill.className = "pill online";
      pill.querySelector("span").textContent = state.demo ? "Демо-стенд" : "Подключено";
    } else if (state.error) {
      pill.className = "pill danger";
      pill.querySelector("span").textContent = "Ошибка подключения";
    } else {
      pill.className = "pill";
      pill.querySelector("span").textContent = "Не подключено";
    }

    const voltage = Number(state.live?.voltage ?? state.adapter?.voltage);
    $("pill-voltage").querySelector("b").textContent =
      Number.isFinite(voltage) && voltage > 0 ? `${voltage.toFixed(1)} В` : "—";
    $("pill-protocol").querySelector("b").textContent =
      state.adapter?.protocol?.replace(/^AUTO,\s*/i, "") || "—";

    $("ecu-vin").textContent = state.vin || "—";
    $("ecu-name").textContent = state.ecu?.name || "—";
    $("ecu-addr").textContent = state.ecu?.address ? `0x${state.ecu.address}` : "—";
    $("ecu-adapter").textContent = state.adapter?.name
      ? `${state.adapter.name}${state.baudRate ? ` · ${state.baudRate}` : ""}`
      : "—";

    const note = $("conn-note");
    if (state.connected) {
      note.className = "conn-note ok";
      note.innerHTML = `<span class="dot small"></span> Связь установлена${state.demo ? " (демо)" : ""}`;
    } else if (state.connecting) {
      note.className = "conn-note warn";
      note.innerHTML = '<span class="dot small"></span> Идёт инициализация адаптера…';
    } else if (state.error) {
      note.className = "conn-note warn";
      note.innerHTML = `<span class="dot small"></span> ${escapeHtml(state.error)}`;
    } else {
      note.className = "conn-note";
      note.innerHTML = '<span class="dot small"></span> Зажигание включено, двигатель заглушён';
    }

    if (state.error && state.error !== lastError) {
      lastError = state.error;
      toast(state.error, "error", 8000);
    }
    if (!state.error) lastError = "";

    renderConnectionButton();
    renderHardwareButton();
    renderHardwareTest();
    renderGauges();
    renderLive();
    collectChartSample();
    renderDtc();
    renderDiagnostics();
    renderAdaptationReset();
    renderRecording();
    if (currentProfile() !== renderedProfile) {
      updateProfileHint();
      renderFanIds();
    }
    renderFan();
    $("btn-scan").disabled = !state.connected || state.demo;
    $("btn-dtc-read").disabled = !state.connected;
    $("btn-dtc-clear").disabled = !state.connected;
    $("btn-identity").disabled = !state.connected;
    $("btn-raw-send").disabled = !state.connected;
    $("raw-input").disabled = !state.connected;
  }

  function renderAll() {
    renderProfiles();
    renderPorts();
    renderState();
    renderLogs();
  }

  /* --------------------------- Actions --------------------------- */

  async function toggleConnect() {
    if (state.connected || state.connecting) {
      if (state.connecting) return;
      try {
        setBusy(true);
        const data = await api("/api/disconnect", {});
        state = data.state;
        renderState();
        toast("Отключено", "info");
      } catch (error) {
        toast(error.message, "error");
      } finally {
        setBusy(false);
      }
      return;
    }

    const port = $("port-select").value;
    const profileId = $("profile-select").value;
    const baudValue = $("baud-select").value;
    if (!profileId) {
      toast("Выберите профиль ЭБУ", "warn");
      return;
    }

    saveSelection();
    setBusy(true);
    try {
      const data = await api("/api/connect", {
        port,
        profileId,
        baudRate: baudValue ? Number(baudValue) : undefined,
        simulator: port === "__sim__",
      });
      state = data.state;
      renderState();
      toast(port === "__sim__" ? "Демо-стенд подключён" : "Автомобиль подключён", "ok");
      await applyFanIds(true);
    } catch (error) {
      toast(error.message, "error", 9000);
    } finally {
      setBusy(false);
    }
  }

  async function runHardwareCheck() {
    if (state.connected || state.connecting) {
      toast("Отключитесь от автомобиля перед самопроверкой", "warn");
      return;
    }
    const port = $("port-select").value;
    const profileId = $("profile-select").value;
    const baudValue = $("baud-select").value;
    if (!profileId) {
      toast("Выберите профиль ЭБУ", "warn");
      return;
    }
    hardwareTestBusy = true;
    hardwareResult = null;
    renderConnectionButton();
    renderHardwareButton();
    renderProfileDetectButton();
    renderHardwareTest();
    try {
      const data = await api("/api/hardware-test", {
        port,
        profileId,
        baudRate: baudValue ? Number(baudValue) : undefined,
        simulator: port === "__sim__",
      });
      hardwareResult = data.result;
      toast(data.result.summary, data.result.ok ? "ok" : "warn", 9000);
    } catch (error) {
      hardwareResult = {
        ok: false,
        summary: error.message,
        steps: [{ key: "api", title: "Самопроверка", status: "error", detail: error.message }],
      };
      toast(error.message, "error", 9000);
    } finally {
      hardwareTestBusy = false;
      renderConnectionButton();
      renderHardwareButton();
      renderProfileDetectButton();
      renderHardwareTest();
    }
  }

  async function runProfileDetect() {
    if (state.connected || state.connecting) {
      toast("Отключитесь от автомобиля перед подбором профиля", "warn");
      return;
    }
    const port = $("port-select").value;
    const baudValue = $("baud-select").value;
    profileDetectBusy = true;
    profileDetectResult = null;
    renderConnectionButton();
    renderHardwareButton();
    renderProfileDetectButton();
    renderProfileDetect();
    try {
      const data = await api("/api/profile-detect", {
        port,
        baudRate: baudValue ? Number(baudValue) : undefined,
        simulator: port === "__sim__",
      });
      profileDetectResult = data.result;
      if (data.result.recommendedProfileId) {
        $("profile-select").value = data.result.recommendedProfileId;
        updateProfileHint();
        renderFanIds();
        renderFan();
        saveSelection();
      }
      toast(data.result.summary, data.result.ok ? "ok" : "warn", 9000);
    } catch (error) {
      profileDetectResult = {
        ok: false,
        summary: error.message,
        candidates: [],
        recommendedProfileId: null,
      };
      toast(error.message, "error", 9000);
    } finally {
      profileDetectBusy = false;
      renderConnectionButton();
      renderHardwareButton();
      renderProfileDetectButton();
      renderProfileDetect();
    }
  }

  async function applyFanIds(silent = false) {
    const profile = currentProfile();
    const ids = {};
    for (const speed of ["low", "high"]) {
      if (!profileFanSupported(profile, speed)) continue;
      const id = $(`fan-id-${speed}`).value.trim();
      ids[speed] = id;
      localStorage.setItem(`renopulse.fanid.${profile.id}.${speed}`, id);
    }
    if (!Object.keys(ids).length) return;
    if (!state.connected) return;
    try {
      await api("/api/fan/ids", ids);
      if (!silent) toast("ID команд обновлены", "ok");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function readDtcs() {
    if (!state.connected) return;
    try {
      const data = await api("/api/dtcs/read", {});
      state = data.state;
      renderState();
      const total =
        (data.dtcs?.stored?.length || 0) +
        (data.dtcs?.pending?.length || 0) +
        (data.dtcs?.permanent?.length || 0);
      if (data.state?.dtcs?.supported === false) {
        toast("ЭБУ не поддерживает стандартное чтение DTC (сервисы 03/18 отклонены)", "warn", 8000);
      } else {
        toast(total ? `Найдено кодов: ${total}` : "Коды неисправностей не найдены", total ? "warn" : "ok");
      }
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function clearDtcs() {
    if (!state.connected) return;
    if (!window.confirm("Стереть коды неисправностей из памяти ЭБУ? Действие необратимо.")) {
      return;
    }
    try {
      const data = await api("/api/dtcs/clear", {});
      state = data.state;
      renderState();
      toast("Коды неисправностей стёрты", "ok");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function openAdaptModal() {
    const cfg = adaptationResetConfig();
    if (!state.connected) {
      toast("Сначала подключитесь к автомобилю", "warn");
      return;
    }
    if (!cfg) {
      toast("Для выбранного профиля сброс адаптаций не настроен", "warn");
      return;
    }
    if (adaptationResetBusy || state.adaptationReset?.inProgress) {
      toast("Сброс адаптаций уже выполняется", "warn");
      return;
    }
    if (state.fan?.speed) {
      toast("Сначала остановите тест вентилятора", "warn");
      return;
    }
    if (state.scanning) {
      toast("Дождитесь завершения поиска ЭБУ", "warn");
      return;
    }

    $("adapt-modal-text").textContent =
      cfg.description || "Будет выполнен сброс обученных адаптаций двигателя.";
    $("adapt-modal-cmd").textContent = `Команды профиля: ${cfg.commands.join("  →  ")}`;
    $("adapt-modal-warn").textContent =
      cfg.warning ||
      "Адаптации будут стёрты безвозвратно. После сброса возможен нестабильный холостой ход, пока ЭБУ не обучится заново. Потребуется переадаптация на прогретом двигателе.";
    for (const checkbox of document.querySelectorAll("[data-adapt-check]")) checkbox.checked = false;
    $("adapt-modal-confirm").disabled = true;
    $("adapt-modal").hidden = false;
    setTimeout(() => $("adapt-modal-confirm").focus(), 60);
  }

  function closeAdaptModal() {
    $("adapt-modal").hidden = true;
  }

  function updateAdaptModalChecks() {
    const checks = [...document.querySelectorAll("[data-adapt-check]")];
    $("adapt-modal-confirm").disabled = !checks.every((checkbox) => checkbox.checked);
  }

  async function confirmAdaptationReset() {
    const checks = [...document.querySelectorAll("[data-adapt-check]")];
    if (!checks.length || !checks.every((checkbox) => checkbox.checked)) return;
    closeAdaptModal();
    adaptationResetBusy = true;
    renderAdaptationReset();
    try {
      const data = await api("/api/adaptations/reset", { confirm: true });
      state = data.state;
      renderState();
      toast(
        "Адаптации ЭБУ сброшены. Выполните переадаптацию (прогрев и спокойную поездку)",
        "ok",
        10000,
      );
    } catch (error) {
      toast(error.message, "error", 12000);
    } finally {
      adaptationResetBusy = false;
      renderAdaptationReset();
    }
  }

  async function toggleRecording() {
    try {
      const active = Boolean(state.recording?.active);
      const data = await api(active ? "/api/recording/stop" : "/api/recording/start", {});
      state = data.state;
      renderState();
      toast(
        active
          ? `Запись остановлена, точек: ${state.recording?.samples ?? 0}. Нажмите «Скачать».`
          : "Запись параметров начата",
        active ? "info" : "ok",
      );
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function openFanModal(speed) {
    if (!profileFanSupported(currentProfile(), speed === 1 ? "low" : "high")) {
      toast("Для этого профиля тест вентилятора недоступен", "warn");
      return;
    }
    if (!state.connected) {
      toast("Сначала подключитесь к автомобилю", "warn");
      return;
    }
    if (state.fan?.speed) {
      toast("Сначала остановите текущий тест", "warn");
      return;
    }
    pendingSpeed = speed;
    const seconds = $("fan-duration").value;
    $("modal-text").textContent = `Будет включена ${speed === 1 ? "1-я (низкая)" : "2-я (высокая)"} скорость вентилятора на ${seconds} секунд.`;
    for (const checkbox of document.querySelectorAll("[data-check]")) checkbox.checked = false;
    $("modal-confirm").disabled = true;
    $("modal").hidden = false;
    setTimeout(() => $("modal-confirm").focus(), 60);
  }

  function closeModal() {
    $("modal").hidden = true;
  }

  function updateModalChecks() {
    const checks = [...document.querySelectorAll("[data-check]")];
    $("modal-confirm").disabled = !checks.every((checkbox) => checkbox.checked);
  }

  async function confirmFanStart() {
    closeModal();
    const seconds = Number($("fan-duration").value) || 20;
    saveSelection();
    try {
      await applyFanIds(true);
      await api("/api/fan/start", { speed: pendingSpeed, seconds });
      toast(`Вентилятор: скорость ${pendingSpeed} включена`, "ok");
    } catch (error) {
      toast(error.message, "error", 9000);
    }
  }

  async function stopFan() {
    try {
      const data = await api("/api/fan/stop", {});
      state = data.state;
      renderState();
      if (state.fan?.error) {
        toast(`Остановка не подтверждена: ${state.fan.error}`, "error", 9000);
      } else {
        toast("Тест вентилятора остановлен", "info");
      }
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function scanEcus() {
    if (!state.connected) return;
    const button = $("btn-scan");
    button.disabled = true;
    button.textContent = "Сканирование…";
    try {
      const data = await api("/api/scan", {});
      const answered = (data.found || []).filter((item) => item.answered);
      if (answered.length) {
        toast(`Отвечают адреса: ${answered.map((item) => item.address).join(", ")}`, "ok", 8000);
      } else {
        toast("Ни один адрес не ответил. Проверьте зажигание и K-line.", "warn", 8000);
      }
    } catch (error) {
      toast(error.message, "error");
    } finally {
      button.disabled = false;
      button.textContent = "Поиск ЭБУ на K-line";
    }
  }

  async function refreshIdentity() {
    if (!state.connected) return;
    try {
      const data = await api("/api/identity", {});
      state = data.state;
      renderState();
      toast("Данные автомобиля обновлены", "ok");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function sendRaw() {
    const input = $("raw-input");
    const command = input.value.trim();
    if (!command) return;
    if (!state.connected) {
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

  async function quitApp() {
    if (!window.confirm("Завершить RenoPulse? Связь с автомобилем будет закрыта.")) return;
    try {
      await api("/api/quit", {});
      document.body.innerHTML =
        '<div style="display:grid;place-items:center;height:100vh;color:#8b9aac;font-family:Segoe UI,sans-serif">RenoPulse остановлен. Окно можно закрыть.</div>';
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /* ----------------------------- Log ----------------------------- */

  function appendLog(entry) {
    logs.push(entry);
    if (logs.length > 400) logs.shift();
    const container = $("log");
    const empty = container.querySelector(".log-empty");
    if (empty) empty.remove();
    container.appendChild(createLogElement(entry));
    while (container.children.length > 400) container.firstElementChild?.remove();
    if ($("log-autoscroll").checked) container.scrollTop = container.scrollHeight;
  }

  function createLogElement(entry) {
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

  function renderLogs() {
    const container = $("log");
    container.innerHTML = "";
    if (!logs.length) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "Журнал пуст";
      container.appendChild(empty);
      return;
    }
    for (const entry of logs) container.appendChild(createLogElement(entry));
    container.scrollTop = container.scrollHeight;
  }

  /* ---------------------------- Events --------------------------- */

  function bindEvents() {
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
      chartSamples = [];
      lastChartSampleAt = 0;
      drawChart();
    });
    $("btn-scan").addEventListener("click", scanEcus);
    $("btn-identity").addEventListener("click", refreshIdentity);
    $("btn-apply-ids").addEventListener("click", () => applyFanIds(false));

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
      logs = [];
      renderLogs();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (!$("modal").hidden) closeModal();
      if (!$("adapt-modal").hidden) closeAdaptModal();
    });

    window.addEventListener("resize", drawChart);
  }

  boot();
})();
