import { expect, test } from "bun:test";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import type { EcuProfile } from "../types";
import { klineSession } from "./session-test-utils";

test("parallel session recoveries are mutually exclusive (single ATPC/10 A0 cycle)", async () => {
  let alive = false;
  const { session, commands } = klineSession(siriusProfile as EcuProfile, (command) => {
    if (command === "3E") return alive ? "7E" : "NO DATA";
    if (command === "10 A0") {
      alive = true;
      return "50";
    }
    return undefined;
  });

  const elm = session["elm"]!;
  const results = await Promise.all([
    session["ensureSession"](elm),
    session["ensureSession"](elm),
    session["recoverSession"](),
  ]);

  expect(results).toEqual([true, true, true]);
  expect(commands.filter((c) => c === "ATPC")).toHaveLength(1);
  expect(commands.filter((c) => c === "ATSP4")).toHaveLength(1);
  expect(commands.filter((c) => c === "10 A0")).toHaveLength(1);
  expect(session["sessionRecoveryPromise"]).toBe(null);

  // После завершения блокировка снимается, и новая потеря сессии снова восстанавливается.
  alive = false;
  const again = await session["ensureSession"](elm);
  expect(again).toBe(true);
  expect(commands.filter((c) => c === "ATPC")).toHaveLength(2);
});
