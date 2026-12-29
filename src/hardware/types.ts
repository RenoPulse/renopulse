export type HardwareStepStatus = "ok" | "warn" | "error" | "skipped";

export interface HardwareTestStep {
  key: string;
  title: string;
  status: HardwareStepStatus;
  detail: string;
  advice?: string;
}

export interface HardwareTestResult {
  ok: boolean;
  summary: string;
  steps: HardwareTestStep[];
  port: string | null;
  baudRate: number | null;
  adapter: string | null;
  voltage: number | null;
  testedAt: number;
}

export interface HardwareTestOptions {
  port: string;
  baudRate?: number;
  profileId: string;
  simulator?: boolean;
}

export interface ProfileDetectOptions {
  port: string;
  baudRate?: number;
  simulator?: boolean;
  profileIds?: string[];
}

export interface ProfileDetectCandidate {
  profileId: string;
  name: string;
  vehicle: string;
  ecu: string;
  status: "ok" | "no-response" | "error";
  detail: string;
  protocol?: string;
}

export interface ProfileDetectResult {
  ok: boolean;
  summary: string;
  candidates: ProfileDetectCandidate[];
  recommendedProfileId: string | null;
  port: string | null;
  baudRate: number | null;
  adapter: string | null;
  testedAt: number;
}
