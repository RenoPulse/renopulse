import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function collectJsModules(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const pattern = /(?:import|export)\s+(?:[^'";]+?\s+from\s+)?["'](\.[^"']+)["']/g;
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      const resolved = path.normalize(path.join(path.dirname(file), specifier));
      if (existsSync(resolved) && resolved.endsWith(".js")) queue.push(resolved);
    }
  }
  return seen;
}

test("every browser ES module is embedded in PUBLIC_ASSETS", () => {
  const entry = path.resolve("public/app.js");
  const assetsSource = readFileSync(path.resolve("src/server/public-assets.ts"), "utf8");
  const missing: string[] = [];
  for (const file of collectJsModules(entry)) {
    const webPath = `/${path.relative(path.resolve("public"), file).replaceAll(path.sep, "/")}`;
    if (!assetsSource.includes(`"${webPath}"`)) missing.push(webPath);
  }
  expect(missing).toEqual([]);
});
