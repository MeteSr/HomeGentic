/**
 * Playwright specs inject devices and alerts per property
 * (window.__e2e_devices / __e2e_alerts); the sensor service answers from them.
 */
import { describe, it, expect, afterEach } from "vitest";
import { sensorService } from "@/services/sensor";
import { setE2eMock } from "@/utils/e2eMock";

afterEach(() => {
  setE2eMock("devices", undefined);
  setE2eMock("alerts", undefined);
});

describe("sensorService with injected test data", () => {
  it("returns the injected devices for a property, or none", async () => {
    setE2eMock("devices", { p1: [{ id: "d1" }] });
    expect((await sensorService.getDevicesForProperty("p1")).map((d) => d.id)).toEqual(["d1"]);
    expect(await sensorService.getDevicesForProperty("p2")).toEqual([]);
  });

  it("returns the injected pending alerts for a property, or none", async () => {
    setE2eMock("alerts", { p1: [{ id: "e1" }] });
    expect((await sensorService.getPendingAlerts("p1")).map((e) => e.id)).toEqual(["e1"]);
    expect(await sensorService.getPendingAlerts("p2")).toEqual([]);
  });
});
