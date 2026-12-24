/**
 * TDD — 14.4.3: Stable memory schema migration safety
 *
 * Verifies that:
 *  1. ReportSnapshot in the report canister includes schemaVersion: ?Nat
 *  2. SNAPSHOT_SCHEMA_VERSION constant exists and is > 1
 *  3. applyDisclosure passes schemaVersion through
 *  4. generateReport sets schemaVersion on new snapshots
 *  5. Upgrade runbook exists and contains required sections
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { canisterSource } from "../helpers/canisterSource";

const ROOT = resolve(__dirname, "../../../../");

function read(rel: string): string {
  return readFileSync(resolve(ROOT, rel), "utf-8");
}

describe("14.4.3: report canister schema versioning", () => {
  const canister = canisterSource("report");

  it("ReportSnapshot type includes schemaVersion: ?Nat", () => {
    expect(canister).toMatch(/schemaVersion\s*:\s*\?Nat/);
  });

  it("SNAPSHOT_SCHEMA_VERSION is a transient constant > 1 (reflects current schema)", () => {
    // transient: a stable `let` would keep its install-time value across upgrades.
    const match = canister.match(/transient let SNAPSHOT_SCHEMA_VERSION\s*:\s*Nat\s*=\s*(\d+)/);
    expect(match).not.toBeNull();
    const version = parseInt(match![1], 10);
    expect(version).toBeGreaterThan(1);
  });

  it("generateReport stamps new snapshots with the current schema version", () => {
    expect(canister).toMatch(/schemaVersion\s*=\s*\?SNAPSHOT_SCHEMA_VERSION/);
  });

  it("applyDisclosure passes schemaVersion through from the input snapshot", () => {
    expect(canister).toMatch(/schemaVersion\s*=\s*snap\.schemaVersion/);
  });

  it("new fields use ?T (optional) pattern — not bare required types", () => {
    // The rooms field is also ?[RoomInput] — confirm the pattern is consistent
    expect(canister).toMatch(/rooms\s*:\s*\?\[RoomInput\]/);
    expect(canister).toMatch(/schemaVersion\s*:\s*\?Nat/);
  });
});

describe("14.4.3: upgrade runbook documentation", () => {
  const runbook = read("docs/UPGRADE_RUNBOOK.md");

  it("runbook exists", () => {
    expect(runbook.length).toBeGreaterThan(0);
  });

  it("runbook documents the schema version table", () => {
    expect(runbook).toMatch(/schemaVersion|Schema Version/i);
    expect(runbook).toMatch(/\?1|\?2/);
  });

  it("runbook describes the upgrade procedure steps", () => {
    expect(runbook).toMatch(/Step \d/i);
    // Deploys go through icp-cli (icp.yaml); the runbook must say how.
    expect(runbook).toMatch(/icp deploy/);
    // EOP: it must explain there are no pre/postupgrade hooks to rely on.
    expect(runbook).toMatch(/preupgrade|postupgrade/);
    expect(runbook).toMatch(/stable-compat/);
  });

  it("runbook describes the rollback procedure", () => {
    expect(runbook).toMatch(/[Rr]ollback/);
    // Either restore the pre-upgrade snapshot or redeploy the last tagged release.
    expect(runbook).toMatch(/icp canister snapshot restore/);
    expect(runbook).toMatch(/git checkout <last mainnet-\* tag>/);
  });

  it("runbook warns against removing stable variables", () => {
    expect(runbook).toMatch(/[Nn]ever remove|[Nn]ever rename/i);
  });

  it("runbook says a record field change needs a migration file or a new stable var", () => {
    expect(runbook).toMatch(/even adding an optional `\?T` field, is rejected by EOP unless a migration converts the data/);
    expect(runbook).toMatch(/next migration file/);
    expect(runbook).toMatch(/new stable var/);
  });
});
