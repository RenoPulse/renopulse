import type { EcuProfile } from "../types";
import type { VehicleSession } from "../vehicle/session";
import { handleApi } from "./api";
import { staticAsset } from "./assets";
import { isLocalHostHeader, isLocalOrigin } from "./security";
import type { SerialReservation } from "./types";

export async function handleRequest(
  request: Request,
  srv: Bun.Server<unknown>,
  session: VehicleSession,
  profiles: EcuProfile[],
  serialReservation: SerialReservation,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (!isLocalHostHeader(request.headers.get("host")) || !isLocalOrigin(request.headers.get("origin"))) {
    return new Response("Forbidden", { status: 403 });
  }

  if (path === "/ws") {
    const upgraded = srv.upgrade(request, { data: { id: crypto.randomUUID() } });
    return upgraded
      ? (undefined as unknown as Response)
      : new Response("WebSocket upgrade failed", { status: 400 });
  }

  if (path.startsWith("/api/")) {
    return handleApi(request, path, session, profiles, serialReservation);
  }

  const asset = staticAsset(path);
  if (asset) {
    return new Response(asset.body, {
      headers: {
        "Content-Type": asset.type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new Response("Not found", { status: 404 });
}
