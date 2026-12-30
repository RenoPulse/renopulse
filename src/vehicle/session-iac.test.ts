import { expect, test } from "bun:test";
import siriusProfile from "../../profiles/renault-kline-sirius32.json";
import type { EcuProfile, IacSample } from "../types";
import { analyzeIacSamples, carryForwardIacSignals, classifyIacIdleSample } from "./iac-metrics";
import { klineSession } from "./session-test-utils";

const ecu = siriusProfile as EcuProfile;

async function waitIac(session: any, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (session.state.iac.operation.running && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(session.state.iac.operation.running).toBe(false);
}

function baseHandler(command: string): string | undefined {
  if (command === "3E") return "7E";
  if (command === "21 AB") return "61 AB 00 00 02 EE 2E 05 33 00 12 0C";
  if (command === "21 A9") return "61 A9 00 00 C0 5A 6C 81 70 32 30 00 2B 64 00 00";
  if (command === "21 A2") return "61 A2 A0 00 00";
  if (command === "21 A1") return "61 A1 " + Array(20).fill("00").join(" ");
  return undefined;
}

test("decodes Sirius/EMS3132 frame 21 AB with DDT byte layout and scaling", async () => {
  const { session } = klineSession(ecu, (command) => {
    if (command === "21 AB") return "61 AB 02 EE 02 F6 2E 05 33 02 12 0C";
    return baseHandler(command);
  });
  const sample = await session["readIacNativeSnapshot"](session["elm"]!);
  expect(sample).not.toBe(null);
  expect(sample!.rpm).toBe(750);
  expect(sample!.targetRpm).toBe(758);
  expect(sample!.deltaRpm).toBe(-8);
  expect(sample!.integral).toBe(0x2e);
  expect(sample!.adaptation).toBeCloseTo(1.96, 2);
  expect(sample!.duty).toBeCloseTo(19.99, 2);
  expect(sample!.aftersalesCorrectionRpm).toBe(32);
  expect(sample!.openSteps).toBe(18);
  expect(sample!.closeSteps).toBe(12);
  expect(session.state.iac.live.nativeSupported).toBe(true);
  expect(session.state.iac.live.rpm).toBe(750);
  expect(session.state.live.rpm).toBe(750);
});


test("decodes Sirius big-endian bit offsets for idle flags and output faults", async () => {
  const { session } = klineSession(ecu, (command) => {
    if (command === "21 A2") return "61 A2 A0 20 C0";
    if (command === "21 A1") {
      const data = Array(20).fill("00");
      data[15] = "80"; // byte 18, BitOffset 0: короткое на +АКБ
      data[16] = "80"; // byte 19: короткое на массу
      data[17] = "80"; // byte 20: обрыв
      data[18] = "80"; // byte 21: активная неисправность
      data[19] = "80"; // byte 22: неисправность в памяти
      return "61 A1 " + data.join(" ");
    }
    return baseHandler(command);
  });

  const flags = await session["readIacFlags"](session["elm"]!);
  expect(flags).toMatchObject({
    afterIgnition: true,
    throttleReleased: true,
    acceleratedIdle: true,
    idleActive: true,
    richnessLoopActive: true,
  });
  expect(await session["readIacOutputFaults"](session["elm"]!)).toBe(true);
  expect(session.state.iac.live.circuit).toMatchObject({
    shortToBattery: true,
    shortToGround: true,
    openCircuit: true,
    present: true,
    memorized: true,
  });
});


test("decodes Sirius frame 21 AA fuel, ignition and EVAP values", async () => {
  const { session } = klineSession(ecu, (command) => {
    if (command === "21 AA") return "61 AA 02 EE 53 80 81 03 7F 54 00 12 00 55";
    return baseHandler(command);
  });

  const fuel = await session["readIacFuelSnapshot"](session["elm"]!);
  expect(fuel).toMatchObject({
    rpm: 750,
    enrichmentRaw: 0x53,
    richnessOffsetRaw: 0x80,
    richnessGainRaw: 0x81,
    canisterPurgeDuty: 0x12,
  });
  expect(fuel!.injectionMs).toBeCloseTo(3.58, 2);
  expect(fuel!.ignitionAdvance).toBeCloseTo(7.88, 2);
  expect(fuel!.fuelConsumptionLph).toBeCloseTo(0.85, 2);
});

test("decodes Sirius frame 21 A9 throttle learning, oxygen and consumption context", async () => {
  const { session } = klineSession(ecu, (command) => {
    // Реальный кадр с Logan: закрытый дроссель 0x2D, обучение 0x2D, MAP 0x3D.
    if (command === "21 A9") return "61 A9 03 4D CA 3D 2D 87 43 35 2A 00 2D 0F 2A 00 04 97";
    return baseHandler(command);
  });

  const engine = await session["readIacEngineSnapshot"](session["elm"]!);
  expect(engine).toMatchObject({
    rpm: 845,
    closedThrottleLearnDeg: 18,
    speed: 0,
  });
  expect(engine!.throttlePotentiometerDeg).toBeCloseTo(18, 1);
  expect(engine!.throttle).toBeCloseTo(0, 1);
  expect(engine!.map).toBeCloseTo(32.9, 1);
  expect(engine!.o2UpstreamMv).toBeCloseTo(517.3, 1);
  expect(engine!.voltage).toBeCloseTo(14.46, 2);
});

test("calculates throttle opening from scaled potentiometer and learned closed position", async () => {
  const { session } = klineSession(ecu, (command) => {
    // Потенциометр 0x38 = 22.4°, обученное закрытое положение 0x2D = 18°.
    if (command === "21 A9") return "61 A9 03 4D CA 3D 38 87 43 35 2A 00 2D 0F 2A 00 04 97";
    return baseHandler(command);
  });

  const engine = await session["readIacEngineSnapshot"](session["elm"]!);
  expect(engine!.throttlePotentiometerDeg).toBeCloseTo(22.4, 1);
  expect(engine!.closedThrottleLearnDeg).toBeCloseTo(18, 1);
  expect(engine!.throttle).toBeCloseTo(6.9, 1);
});

test("IAC adaptation reset uses point command 11 80, not global 11 FF", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "11 80") return "51 80";
    return baseHandler(command);
  });

  session.resetIacAdaptation({ confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Готово");
  expect(commands).toContain("11 80");
  expect(commands).not.toContain("11 FF");
  expect(session.state.iac.lastAction?.ok).toBe(true);
  expect(session.state.iac.lastAction?.message).toContain("11 80");
});

test("output test uses documented Sirius Output Control start/status and skips stop after natural completion", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "30 83 00 02") return "70 83 01";
    if (command === "30 83 01 00") return "70 83 02";
    if (command === "30 83 11 00") return "70 83 11";
    return baseHandler(command);
  });

  session.startIacOutputTest({ cycles: 2, confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Готово");
  expect(commands).toContain("30 83 00 02");
  expect(commands).toContain("30 83 01 00");
  expect(commands).not.toContain("30 83 11 00");
  expect(session.state.iac.lastAction?.ok).toBe(true);
  expect((session.state.iac.lastAction?.details ?? []).join("\n")).toContain("дополнительная команда остановки не требуется");
});


test("removal preparation performs a short output test and returns safe removal instructions", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "30 83 00 02") return "70 83 01";
    if (command === "30 83 01 00") return "70 83 02";
    if (command === "30 83 11 00") return "70 83 11";
    return baseHandler(command);
  });

  expect(() => session.startIacRemovalPrep({})).toThrow("подтверждения");
  session.startIacRemovalPrep({ confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Готово");
  expect(session.state.iac.lastAction?.kind).toBe("removal-prep");
  expect(commands).toContain("30 83 00 02");
  expect(commands).toContain("30 83 01 00");
  expect(session.state.iac.lastAction?.message).toContain("Конечное положение штока");
  const details = (session.state.iac.lastAction?.details ?? []).join("\n");
  expect(details).toContain("Не тяните и не вдавливайте шток");
  expect(details).toContain("извлекайте клапан целиком за корпус");
  expect(details).toContain("сброс обучения 11 80");
});

test("install preparation runs a full output cycle and returns rod back instructions", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "30 83 00 01") return "70 83 01";
    if (command === "30 83 01 00") return "70 83 02";
    if (command === "30 83 11 00") return "70 83 11";
    return baseHandler(command);
  });

  expect(() => session.startIacInstallPrep({})).toThrow("подтверждения");
  session.startIacInstallPrep({ confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Готово");
  expect(session.state.iac.lastAction?.kind).toBe("install-prep");
  expect(session.state.iac.lastAction?.message).toContain("Возврат штока РХХ выполнен");
  expect(commands).toContain("30 83 00 01");
  expect(commands).toContain("30 83 01 00");
  expect(commands).not.toContain("30 83 11 00");
  expect(session.state.iac.lastAction?.ok).toBe(true);
  const details = (session.state.iac.lastAction?.details ?? []).join("\n");
  expect(details).toContain("самопроверку РХХ");
  expect(details).toContain("не вдавливайте шток рукой");
  expect(details).toContain("сброс обучения РХХ 11 80");
});

test("install preparation returns control without sending stop when ECU already rejected stop after finish", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "30 83 00 01") return "70 83 01";
    if (command === "30 83 01 00") return "70 83 02";
    if (command === "30 83 11 00") return "7F 30 12";
    return baseHandler(command);
  });

  session.startIacInstallPrep({ confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Готово");
  expect(session.state.iac.lastAction?.ok).toBe(true);
  expect(commands).not.toContain("30 83 11 00");
});

test("output test refuses to actuate when engine rpm cannot be verified", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "3E") return "7E";
    return "NO DATA";
  });

  session.startIacOutputTest({ cycles: 2, confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("Не удалось достоверно прочитать обороты");
  expect(commands).not.toContain("30 83 00 02");
});

test("output test still sends stop when the start command is not confirmed", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "30 83 00 02") return "NO DATA";
    if (command === "30 83 11 00") return "70 83 11";
    return baseHandler(command);
  });

  session.startIacOutputTest({ cycles: 2, confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(commands).toContain("30 83 00 02");
  expect(commands).toContain("30 83 11 00");
  expect(commands.indexOf("30 83 00 02")).toBeLessThan(commands.indexOf("30 83 11 00"));
  expect((session.state.iac.lastAction?.details ?? []).join("\n")).toContain("Команда остановки подтверждена");
});

test("output test is marked failed when stop is not confirmed", async () => {
  const { session } = klineSession(ecu, (command) => {
    if (command === "30 83 00 02") return "70 83 01";
    if (command === "30 83 01 00") return "70 83 01";
    if (command === "30 83 11 00") return "NO DATA";
    return baseHandler(command);
  });

  session.startIacOutputTest({ cycles: 2, confirm: true });
  await waitIac(session, 9000);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.lastAction?.ok).toBe(false);
  expect(session.state.iac.operation.message).toContain("остановки РХХ не подтверждена");
  expect((session.state.iac.lastAction?.details ?? []).join("\n")).toContain("Команда остановки не подтверждена");
}, 12_000);

test("output test stops immediately if the engine starts during actuation", async () => {
  let abReads = 0;
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 AB") {
      abReads++;
      return abReads <= 2
        ? "61 AB 00 00 02 EE 2E 05 33 00 12 0C"
        : "61 AB 02 EE 02 EE 2E 05 33 00 12 0C";
    }
    if (command === "30 83 00 02") return "70 83 01";
    if (command === "30 83 01 00") return "70 83 01";
    if (command === "30 83 11 00") return "70 83 11";
    return baseHandler(command);
  });

  session.startIacOutputTest({ cycles: 2, confirm: true });
  await waitIac(session, 7000);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("Двигатель был запущен во время actuator test");
  expect(commands).toContain("30 83 11 00");
});

test("output test refuses to actuate while the vehicle is moving", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 A9") return "61 A9 00 00 C0 5A 6C 81 70 32 30 14 2B 64 00 00";
    return baseHandler(command);
  });

  session.startIacOutputTest({ cycles: 2, confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("Автомобиль движется");
  expect(commands).not.toContain("30 83 00 02");
});

test("adaptation reset refuses to run while the vehicle is moving", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 A9") return "61 A9 00 00 C0 5A 6C 81 70 32 30 14 2B 64 00 00";
    if (command === "11 80") return "51 80";
    return baseHandler(command);
  });

  session.resetIacAdaptation({ confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("Автомобиль движется");
  expect(commands).not.toContain("11 80");
});

test("target step sends documented correction command and requires confirmation", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "3B D1 10") return "7B D1";
    return baseHandler(command);
  });

  expect(() => session.startIacTargetStep({ direction: "increase" })).toThrow("подтверждения");
  session.startIacTargetStep({ direction: "increase", confirm: true });
  await waitIac(session);

  expect(commands).toContain("3B D1 10");
  expect(session.state.iac.lastAction?.ok).toBe(true);
  expect(session.state.iac.operation.phase).toBe("Готово");
});


test("target step warns not to repeat when an unconfirmed command still changed correction", async () => {
  let abReads = 0;
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 AB") {
      abReads++;
      return abReads <= 2
        ? "61 AB 00 00 02 EE 2E 05 33 00 12 0C"
        : "61 AB 00 00 02 EE 2E 05 33 01 12 0C";
    }
    if (command === "3B D1 10") return "NO DATA";
    return baseHandler(command);
  });

  session.startIacTargetStep({ direction: "increase", confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("уже изменилась");
  expect(session.state.iac.operation.message).toContain("Не повторяйте команду вслепую");
  expect(commands.filter((c) => c === "3B D1 10")).toHaveLength(1);
});

test("target step refuses correction while the vehicle is moving", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 A9") return "61 A9 00 00 C0 5A 6C 81 70 32 30 14 2B 64 00 00";
    if (command === "3B D1 10") return "7B D1";
    return baseHandler(command);
  });

  session.startIacTargetStep({ direction: "increase", confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("Автомобиль движется");
  expect(commands).not.toContain("3B D1 10");
});

test("target step refuses correction above calm idle rpm", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 AB") return "61 AB 05 DC 05 DC 2E 05 33 00 12 0C";
    if (command === "3B D1 10") return "7B D1";
    return baseHandler(command);
  });

  session.startIacTargetStep({ direction: "increase", confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("вне безопасного диапазона");
  expect(commands).not.toContain("3B D1 10");
});

test("target step refuses correction when throttle release cannot be confirmed", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 AB") return "61 AB 02 EE 02 EE 2E 05 33 00 12 0C";
    if (command === "21 A2") return "61 A2 80 00 00";
    if (command === "3B D1 10") return "7B D1";
    return baseHandler(command);
  });

  session.startIacTargetStep({ direction: "increase", confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("дросселя");
  expect(commands).not.toContain("3B D1 10");
});

test("active target test refuses to start above calm idle rpm", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "21 AB") return "61 AB 05 DC 05 DC 2E 05 33 00 12 0C";
    if (command === "3B D1 10") return "7B D1";
    return baseHandler(command);
  });

  session.startIacTargetTest({ steps: 2, confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Ошибка");
  expect(session.state.iac.operation.message).toContain("500–1200");
  expect(commands).not.toContain("3B D1 10");
});

test("active target test restores exactly the number of applied correction steps", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "3B D1 10") return "7B D1";
    if (command === "3B D1 20") return "7B D1";
    if (command === "21 AB") return "61 AB 02 EE 02 EE 2E 05 33 00 12 0C";
    return baseHandler(command);
  });
  const sample = (rpm: number): IacSample => ({
    time: Date.now(),
    source: "native",
    rpm,
    targetRpm: 750,
    deltaRpm: rpm - 750,
    throttleReleased: true,
  });
  session["collectIacSamples"] = async (_elm: unknown, seconds: number) =>
    Array.from({ length: 8 }, (_, i) => sample(seconds === 7 ? 785 : 748 + i));

  session.startIacTargetTest({ steps: 2, confirm: true });
  await waitIac(session);

  expect(commands.filter((c) => c === "3B D1 10")).toHaveLength(2);
  expect(commands.filter((c) => c === "3B D1 20")).toHaveLength(2);
  expect(session.state.iac.lastAction?.ok).toBe(true);
  expect(session.state.iac.operation.phase).toBe("Готово");
});

test("cancelled target test still sends confirmed inverse correction steps", async () => {
  const { session, commands } = klineSession(ecu, (command) => {
    if (command === "3B D1 10") return "7B D1";
    if (command === "3B D1 20") return "7B D1";
    if (command === "21 AB") return "61 AB 02 EE 02 EE 2E 05 33 00 12 0C";
    return baseHandler(command);
  });
  const sample = (): IacSample => ({
    time: Date.now(),
    source: "native",
    rpm: 750,
    targetRpm: 750,
    deltaRpm: 0,
    throttleReleased: true,
  });
  session["collectIacSamples"] = async (_elm: unknown, _seconds: number, control: any, phase: string) => {
    if (phase === "Наблюдение реакции") {
      session.cancelIacOperation();
      control.throwIfCancelled();
    }
    return Array.from({ length: 4 }, sample);
  };

  session.startIacTargetTest({ steps: 2, confirm: true });
  await waitIac(session);

  expect(session.state.iac.operation.phase).toBe("Отменено");
  expect(commands.filter((c) => c === "3B D1 10")).toHaveLength(2);
  expect(commands.filter((c) => c === "3B D1 20")).toHaveLength(2);
  const details = (session.state.iac.lastAction?.details ?? []).join("\n");
  expect(details).toContain("После прерывания теста обратные шаги");
  expect(details).toContain("совпадает с исходным");
});

test("analysis report detects idle drops, high IAC duty and positive adaptation", () => {
  const started = Date.now() - 30_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 100; i++) {
    const dropping = i >= 40 && i < 48;
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: dropping ? 500 : 745 + (i % 5) * 3,
      targetRpm: 750,
      deltaRpm: dropping ? -250 : (i % 5) * 3 - 5,
      duty: 28,
      adaptation: 6.2,
      openSteps: 30,
      closeSteps: 8,
      throttleReleased: true,
      coolant: 88,
      voltage: 14.1,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 25_000, {
    normalDutyMin: 6,
    normalDutyMax: 22,
    nominalIdleRpm: 750,
  });
  expect(result.valid).toBe(true);
  expect(result.stats.dropCount).toBe(1);
  expect(result.stats.worstDropRpm).toBe(500);
  expect(result.findings.some((f) => f.title.includes("провалы"))).toBe(true);
  expect(result.findings.some((f) => f.title.includes("аномально высокое"))).toBe(true);
  expect(result.findings.some((f) => f.title.includes("сторону открытия"))).toBe(true);
});

test("does not flag high IAC duty as critical on a cold engine", () => {
  const started = Date.now() - 30_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 60; i++) {
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: 843 + (i % 3),
      targetRpm: 869,
      deltaRpm: -26,
      duty: 36.4,
      adaptation: 0.39,
      throttleReleased: true,
      coolant: 45,
      voltage: 14.4,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 15_000, {
    normalDutyMin: 6,
    normalDutyMax: 22,
    nominalIdleRpm: 800,
  });
  expect(result.findings.some((f) => f.title.includes("аномально высокое"))).toBe(false);
  expect(result.findings.some((f) => f.title.includes("непрогретом"))).toBe(true);
});

test("analysis uses fuel, oxygen, closed-loop and EVAP context", () => {
  const started = Date.now() - 30_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 80; i++) {
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: 745 + (i % 3),
      targetRpm: 800,
      deltaRpm: -55 + (i % 3),
      duty: 18,
      adaptation: 0,
      coolant: 87,
      voltage: 14,
      injectionMs: 4.55,
      ignitionAdvance: 1.2,
      o2UpstreamMv: 450 + (i % 2) * 10,
      canisterPurgeDuty: i > 40 ? 18 : 0,
      richnessLoopActive: false,
      acRequest: i % 10 === 0,
      powerSteeringActive: false,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 20_000, { nominalIdleRpm: 800 });
  expect(result.stats.injectionMsMean).toBeCloseTo(4.55, 2);
  expect(result.stats.o2UpstreamMeanMv).toBeCloseTo(455, 1);
  expect(result.stats.canisterPurgeDutyMax).toBe(18);
  expect(result.stats.richnessLoopActiveShare).toBe(0);
  expect(result.stats.o2UpstreamSwitchCount).toBe(0);
  expect(result.findings.some((f) => f.title.includes("Регулирование смеси"))).toBe(true);
  expect(result.findings.some((f) => f.title.includes("лямбды почти не переключается"))).toBe(true);
  expect(result.findings.some((f) => f.title.includes("дополнительная нагрузка"))).toBe(true);
  expect(result.findings.some((f) => f.title.includes("Время впрыска"))).toBe(true);
});

test("idle classifier distinguishes driving, throttle, inactive, idle and unknown", () => {
  expect(classifyIacIdleSample({ speed: 30 })).toBe("driving");
  expect(classifyIacIdleSample({ speed: 0, throttleReleased: false })).toBe("throttle");
  expect(classifyIacIdleSample({ speed: 0, throttle: 8 })).toBe("throttle");
  expect(classifyIacIdleSample({ speed: 0, throttleReleased: true, idleActive: false })).toBe("inactive");
  expect(classifyIacIdleSample({ speed: 0, throttleReleased: true, idleActive: true })).toBe("idle");
  expect(classifyIacIdleSample({})).toBe("unknown");
  // Движение важнее отпущенной педали: в накате регуляция ХХ всё равно неактивна по смыслу.
  expect(classifyIacIdleSample({ speed: 15, throttleReleased: true, idleActive: true })).toBe("driving");
});

test("carryForwardIacSignals extends sparse speed and flags for up to 4 seconds", () => {
  const t0 = 1_000_000;
  const samples: IacSample[] = [
    { time: t0, source: "native", speed: 40, throttleReleased: true },
    { time: t0 + 500, source: "native" },
    { time: t0 + 2000, source: "native" },
    { time: t0 + 5100, source: "native" },
  ];
  const filled = carryForwardIacSignals(samples);
  expect(filled[1]?.speed).toBe(40);
  expect(filled[2]?.speed).toBe(40);
  expect(filled[3]?.speed).toBeUndefined();
  expect(filled[1]?.throttleReleased).toBe(true);
  // Исходные объекты не мутируются.
  expect(samples[1]?.speed).toBeUndefined();
});

test("analysis excludes driving segments from idle statistics", () => {
  const started = Date.now() - 40_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 160; i++) {
    const driving = i >= 60 && i < 110;
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: driving ? 2100 : 748 + (i % 4),
      targetRpm: 750,
      deltaRpm: driving ? 1350 : (i % 4) - 2,
      duty: driving ? 45 : 15,
      adaptation: 1,
      speed: driving ? 55 : 0,
      throttleReleased: true,
      idleActive: true,
      coolant: 88,
      voltage: 14.2,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 40_000, { nominalIdleRpm: 750 });
  expect(result.valid).toBe(true);
  // Средние считаются только по стоящему автомобилю: без влияния 2100 об/мин движения.
  expect(result.stats.rpmMean).toBeLessThan(800);
  expect(result.stats.dutyMean).toBeLessThan(20);
  expect(result.stats.drivingExcludedSamples).toBe(50);
  expect(result.stats.idleValidSamples).toBe(110);
  expect(result.stats.idleValidShare).toBeCloseTo(0.688, 3);
  expect(result.findings.some((f) => f.text.includes("движение автомобиля"))).toBe(true);
});

test("analysis excludes sparse-speed driving via carry-forward classification", () => {
  const started = Date.now() - 30_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 100; i++) {
    const driving = i >= 40 && i < 70;
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: driving ? 1800 : 750,
      targetRpm: 750,
      // Скорость приходит редко — раз в 10 точек, как в реальном цикле обогащения.
      speed: i % 10 === 0 ? (driving ? 40 : 0) : undefined,
      throttleReleased: true,
      idleActive: true,
      coolant: 88,
      voltage: 14,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 25_000, { nominalIdleRpm: 750 });
  expect(result.valid).toBe(true);
  // Большая часть движущегося участка исключена, несмотря на редкие отсчёты скорости.
  expect(result.stats.drivingExcludedSamples ?? 0).toBeGreaterThan(20);
  expect(result.stats.rpmMean).toBeLessThan(850);
});

test("analysis reports mostly non-idle recording as limited but honest", () => {
  const started = Date.now() - 20_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 80; i++) {
    const idle = i < 15;
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: idle ? 750 : 2200,
      targetRpm: 750,
      speed: idle ? 0 : 60,
      throttleReleased: true,
      idleActive: true,
      coolant: 88,
      voltage: 14,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 20_000, { nominalIdleRpm: 750 });
  expect(result.valid).toBe(true);
  expect(result.stats.idleValidShare).toBeCloseTo(0.188, 3);
  const exclusion = result.findings.find((f) => f.text.includes("исключены"));
  expect(exclusion).toBeDefined();
  expect(exclusion?.severity).toBe("warn");
});

test("analysis builds health score and structured vacuum leak hypothesis", () => {
  const started = Date.now() - 20_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 80; i++) {
    samples.push({
      time: started + i * 250,
      source: "native",
      rpm: 820 + (i % 3),
      targetRpm: 750,
      deltaRpm: 70 + (i % 3),
      duty: 3.1,
      adaptation: -6.2,
      throttleReleased: true,
      idleActive: true,
      speed: 0,
      coolant: 88,
      voltage: 14.1,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 20_000, { nominalIdleRpm: 750 });
  expect(result.valid).toBe(true);
  expect(result.health?.value).toBeGreaterThan(0);
  expect(result.health?.components.length).toBeGreaterThan(2);
  const hypothesis = result.hypotheses?.find((item) => item.key === "vacuum-leak");
  expect(hypothesis).toBeDefined();
  expect(hypothesis?.confidence).toBe("high");
  expect(hypothesis?.recommendations.length).toBeGreaterThan(0);
  expect(result.recommendations?.length).toBeGreaterThan(0);
});

test("analysis detects weak idle response to air-conditioning load", () => {
  const started = Date.now() - 12_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 120; i++) {
    const time = started + i * 100;
    const loaded = time >= started + 4000;
    let rpm = 750;
    if (time >= started + 4300 && time < started + 5200) rpm = 640;
    else if (time >= started + 5200 && time < started + 5900) rpm = 705;
    samples.push({
      time,
      source: "native",
      rpm,
      targetRpm: 750,
      deltaRpm: rpm - 750,
      duty: loaded ? 18 : 13,
      adaptation: 0,
      throttleReleased: true,
      idleActive: true,
      speed: 0,
      acRequest: loaded,
      coolant: 88,
      voltage: 14.1,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 12_000, { nominalIdleRpm: 750 });
  expect(result.loadResponse?.count).toBe(1);
  const event = result.loadResponse?.events[0];
  expect(event?.source).toBe("ac");
  expect(event?.assessment).toBe("weak");
  expect(event?.rpmDip).toBeGreaterThan(90);
  expect(result.events?.some((item) => item.type === "load")).toBe(true);
  expect(result.hypotheses?.some((item) => item.key === "iac-regulation")).toBe(true);
});

test("analysis summarizes cold-start warmup behavior", () => {
  const started = Date.now() - 120_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 240; i++) {
    const progress = i / 239;
    const target = Math.round(1050 - progress * 300);
    samples.push({
      time: started + i * 500,
      source: "native",
      rpm: target + ((i % 3) - 1) * 6,
      targetRpm: target,
      duty: 24 - progress * 9,
      adaptation: 0.5,
      throttleReleased: true,
      idleActive: true,
      speed: 0,
      coolant: 35 + progress * 47,
      voltage: 14.2,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 120_000, { nominalIdleRpm: 750 });
  expect(result.warmup?.assessment).toBe("normal");
  expect(result.warmup?.coolantRise).toBeGreaterThan(40);
  expect(result.warmup?.targetDropRpm).toBeGreaterThan(250);
  expect(result.events?.some((item) => item.type === "warmup")).toBe(true);
});

test("analysis links a voltage dip with degraded idle power quality", () => {
  const started = Date.now() - 10_000;
  const samples: IacSample[] = [];
  for (let i = 0; i < 100; i++) {
    const time = started + i * 100;
    const dipping = time >= started + 4000 && time < started + 5400;
    const rpm = dipping ? 690 : 750;
    samples.push({
      time,
      source: "native",
      rpm,
      targetRpm: 750,
      deltaRpm: rpm - 750,
      duty: 14,
      adaptation: 0,
      throttleReleased: true,
      idleActive: true,
      speed: 0,
      coolant: 88,
      voltage: dipping ? 12.8 : 14.2,
    });
  }
  const result = analyzeIacSamples(samples, started, started + 10_000, { nominalIdleRpm: 750 });
  expect(result.powerQuality?.voltageDropCount).toBeGreaterThan(0);
  expect(result.powerQuality?.largestVoltageDrop).toBeGreaterThan(1);
  expect(result.powerQuality?.assessment).toBe("bad");
  expect(result.hypotheses?.some((item) => item.key === "power-supply")).toBe(true);
  expect(result.events?.some((item) => item.type === "voltage")).toBe(true);
});
