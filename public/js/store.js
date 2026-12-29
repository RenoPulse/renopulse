import { EMPTY_STATE } from "./constants.js";

export const app = {
  state: structuredClone(EMPTY_STATE),
  profiles: [],
  renderedProfile: null,
  fanIdDrafts: new Map(),
  ports: [],
  logs: [],
  ws: null,
  wsTimer: null,
  pendingSpeed: 1,
  adaptationResetBusy: false,
  lastError: "",
  busy: false,
  hardwareTestBusy: false,
  hardwareResult: null,
  profileDetectBusy: false,
  profileDetectResult: null,
  chartSamples: [],
  lastChartSampleAt: 0,
};
