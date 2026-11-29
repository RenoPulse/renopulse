import { expect, test } from "bun:test";
import { decodeMonitorStatus, decodeSupportedPids } from "./diagnostics";

test("decodeMonitorStatus decodes MIL, DTC count and readiness", () => {
  const status = decodeMonitorStatus([0x82, 0x07, 0xe5, 0x00]);
  expect(status.mil).toBe(true);
  expect(status.dtcCount).toBe(2);
  expect(status.compressionIgnition).toBe(false);
  expect(status.readiness.find((item) => item.key === "misfire")).toMatchObject({
    supported: true,
    complete: true,
  });
  expect(status.readiness.find((item) => item.key === "oxygen")).toMatchObject({
    supported: true,
    complete: true,
  });
});

test("decodeMonitorStatus treats readiness bit 1 as incomplete", () => {
  const status = decodeMonitorStatus([0x00, 0x77, 0xff, 0xff]);
  expect(status.readiness.find((item) => item.key === "misfire")).toMatchObject({
    supported: true,
    complete: false,
  });
  expect(status.readiness.find((item) => item.key === "catalyst")).toMatchObject({
    supported: true,
    complete: false,
  });
});

test("decodeSupportedPids decodes OBD bit mask order", () => {
  const pids = decodeSupportedPids(0, [0x80, 0x00, 0x00, 0x01]);
  expect(pids.has(0x01)).toBe(true);
  expect(pids.has(0x20)).toBe(true);
  expect(pids.has(0x02)).toBe(false);
});
