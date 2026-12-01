/**
 * bindProcessEnv (src/processEnv.ts): the Worker copies the bindings a handler
 * needs into process.env, where the canister modules read them at call time.
 * One helper instead of 39 hand-written `(process.env as any).X = …` lines.
 */

import { describe, it, expect, beforeEach } from "@jest/globals";
import { bindProcessEnv } from "../src/processEnv";

describe("bindProcessEnv", () => {
  beforeEach(() => {
    delete process.env.CANISTER_ID_JOB;
    delete process.env.DFX_NETWORK;
    delete process.env.DFX_IDENTITY_PEM;
  });

  it("copies the named bindings", () => {
    bindProcessEnv({ CANISTER_ID_JOB: "job-id", IC_HOST: "https://icp-api.io" }, ["CANISTER_ID_JOB", "IC_HOST"]);
    expect(process.env.CANISTER_ID_JOB).toBe("job-id");
    expect(process.env.IC_HOST).toBe("https://icp-api.io");
  });

  it("sets a missing binding to empty text, never the text \"undefined\"", () => {
    bindProcessEnv({}, ["CANISTER_ID_JOB"]);
    expect(process.env.CANISTER_ID_JOB).toBe("");
  });

  it("defaults DFX_NETWORK to ic", () => {
    bindProcessEnv({}, ["DFX_NETWORK"]);
    expect(process.env.DFX_NETWORK).toBe("ic");
    bindProcessEnv({ DFX_NETWORK: "local" }, ["DFX_NETWORK"]);
    expect(process.env.DFX_NETWORK).toBe("local");
  });

  it("copies only the bindings it is given (the photo cron never gets DFX_IDENTITY_PEM)", () => {
    bindProcessEnv({ DFX_IDENTITY_PEM: "secret", CANISTER_ID_JOB: "job-id" }, ["CANISTER_ID_JOB"]);
    expect(process.env.DFX_IDENTITY_PEM).toBeUndefined();
  });
});
