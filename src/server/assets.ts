import { PUBLIC_ASSETS } from "./public-assets";

export function staticAsset(path: string): { body: string; type: string } | null {
  return PUBLIC_ASSETS[path] ?? null;
}
