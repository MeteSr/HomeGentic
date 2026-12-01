/**
 * MCPA.1 grant actors sign as the grant's identity and read canister ids from the Worker's settings
 * MCPA.2 a missing canister id fails that call only
 */
import { describe, it, expect, afterEach } from "@jest/globals";
import { Actor } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { grantActors, MCP_CANISTER_IDS } from "../src/mcp/actors";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("MCPA.1", () => {
  it("builds actors for quote, property and each OQL source, signing as the grant", async () => {
    for (const k of MCP_CANISTER_IDS) process.env[k] = "aaaaa-aa";
    const id = Ed25519KeyIdentity.generate();
    const a = grantActors(id);
    const quote = await a.quote();
    expect(Actor.canisterIdOf(quote as any).toText()).toBe("aaaaa-aa");
    const agent = Actor.agentOf(quote as any)!;
    expect((await agent.getPrincipal()).toText()).toBe(id.getPrincipal().toText());
    for (const s of ["job", "bills", "property", "maintenance", "recurring", "sensor"] as const) {
      expect(typeof (await a.oql(s)).execute).toBe("function");
    }
    expect(typeof (await a.property()).getMyProperties).toBe("function");
  });

  it("names every canister id it needs", () => {
    expect(MCP_CANISTER_IDS.sort()).toEqual([
      "CANISTER_ID_BILLS",
      "CANISTER_ID_JOB",
      "CANISTER_ID_MAINTENANCE",
      "CANISTER_ID_PROPERTY",
      "CANISTER_ID_QUOTE",
      "CANISTER_ID_RECURRING",
      "CANISTER_ID_SENSOR",
    ]);
  });
});

describe("MCPA.2", () => {
  it("fails only the call whose canister id is missing", async () => {
    for (const k of MCP_CANISTER_IDS) process.env[k] = "aaaaa-aa";
    delete process.env.CANISTER_ID_SENSOR;
    const a = grantActors(Ed25519KeyIdentity.generate());
    await expect(a.oql("sensor")).rejects.toThrow(/CANISTER_ID_SENSOR/);
    await expect(a.oql("job")).resolves.toBeDefined();
  });
});
