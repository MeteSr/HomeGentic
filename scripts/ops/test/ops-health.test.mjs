// The hourly watchdog's reading of a relay's /health (security audit 2026-12-23, SA-1).
import test from "node:test";
import assert from "node:assert/strict";
import { healthProblem } from "../opsAlerts.mjs";

test("a relay that answers 200 with a running, or no, poller is fine", () => {
  assert.equal(healthProblem("Relay", 200, { ok: true, poller: "ok" }), null);
  assert.equal(healthProblem("Relay", 200, { ok: true, poller: "off" }), null);
  assert.equal(healthProblem("Gateway", 200, { ok: true }), null);
  assert.equal(healthProblem("Gateway", 200, null), null);
});

test("a stuck poller is a problem even though /health answers 200", () => {
  assert.match(
    healthProblem("Relay", 200, { ok: true, poller: "stalled" }),
    /Relay: notifications have stopped going out/,
  );
});

test("any other status is a problem", () => {
  assert.match(healthProblem("Relay", 503, { ok: false }), /Relay \/health → 503/);
});
