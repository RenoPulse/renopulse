export { Elm327Client } from "./elm327/client";
export { configureProtocolForProfile } from "./elm327/protocol";
export { isNegativeResponse, probeTimeoutMs, profileProbeCandidates } from "./elm327/probing";
export { payloadBytes, spacedHex } from "./elm327/response";
export { ElmTimeoutError } from "./elm327/types";
export type { ElmOptions, ElmResult } from "./elm327/types";
