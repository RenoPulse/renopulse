import type { VehicleSession } from "../vehicle/session";

export interface StartOptions {
  port: number;
  hostname?: string;
}

export interface RunningServer {
  server: Bun.Server<unknown>;
  port: number;
  url: string;
  session: VehicleSession;
}

export type SerialReservation = { owner: "connect" | "hardware-test" | "profile-detect" | null };
