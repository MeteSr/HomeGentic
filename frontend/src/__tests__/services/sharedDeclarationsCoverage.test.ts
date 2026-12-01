/**
 * Certificates (report), rooms (property) and the market canister used to be
 * called through interfaces written inside their services, outside
 * packages/shared/src/declarations — so check-declarations.sh never compared
 * them with the canisters, and their Error variants missed the common tags.
 * The browser's Candid decoder throws on a tag the client type doesn't list,
 * so a rate-limited certificate request surfaced as a decode error.
 *
 * DECL.1  every one of those methods is in the shared declaration and
 *         decodes every Errors.Common tag
 * DECL.2  the services call the canisters through the shared declarations
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { IDL } from "@icp-sdk/core/candid";

const COMMON_ERRORS: object[] = [
  { NotAuthorized: null },
  { NotFound: null },
  { InvalidInput: "bad" },
  { Paused: null },
  { RateLimited: null },
  { Unavailable: "property canister not answering" },
];

/** The declared result type of `method` (its first return value). */
async function resultType(canister: string, method: string): Promise<IDL.Type> {
  const { idlFactory } = await import(`@homegentic/shared/declarations/${canister}.ts`);
  const service = idlFactory({ IDL }) as IDL.ServiceClass;
  const func = service._fields.find(([name]) => name === method)?.[1] as IDL.FuncClass | undefined;
  if (!func) throw new Error(`${canister}.${method} is not in packages/shared/src/declarations/${canister}.ts`);
  return func.retTypes[0]!;
}

const METHODS: [canister: string, method: string][] = [
  ["report", "issueCert"],
  ["property", "createRoom"],
  ["property", "getRoom"],
  ["property", "updateRoom"],
  ["property", "deleteRoom"],
  ["property", "addFixture"],
  ["property", "updateFixture"],
  ["property", "removeFixture"],
  ["market", "submitScore"],
  ["market", "getZipStats"],
  ["market", "getMyScoreEncrypted"],
  ["market", "deleteMyData"],
];

describe("DECL.1 shared declarations decode every common error", () => {
  for (const [canister, method] of METHODS) {
    it(`${canister}.${method}`, async () => {
      const t = await resultType(canister, method);
      for (const err of COMMON_ERRORS) {
        const bytes = IDL.encode([t], [{ err }]);
        expect(IDL.decode([t], bytes)[0]).toEqual({ err });
      }
    });
  }

  it("declares the other methods those services call", async () => {
    for (const [canister, method] of [
      ["report", "verifyCert"],
      ["property", "getRoomsByProperty"],
      ["property", "getRoomMetrics"],
      ["market", "getNeighborhoodPublicKey"],
      ["market", "computePropertyScore"],
    ]) {
      await expect(resultType(canister, method)).resolves.toBeDefined();
    }
  });
});

// ── DECL.2 ────────────────────────────────────────────────────────────────────

const created: unknown[] = [];
const canisterIds: unknown[] = [];
// Every method answers RateLimited. ("then" stays undefined so the actor isn't a thenable.)
const actor = new Proxy(
  {},
  {
    get: (_t, key) => (key === "then" ? undefined : vi.fn().mockResolvedValue({ err: { RateLimited: null } })),
  },
);
vi.mock("@/services/actor", () => ({ getAgent: vi.fn().mockResolvedValue({}) }));
vi.mock("@icp-sdk/core/agent", async (orig) => ({
  ...(await orig<typeof import("@icp-sdk/core/agent")>()),
  Actor: {
    createActor: vi.fn((idl: unknown, opts: { canisterId: unknown }) => {
      created.push(idl);
      canisterIds.push(opts.canisterId);
      return actor;
    }),
  },
}));

describe("DECL.2 services use the shared declarations", () => {
  beforeEach(() => {
    created.length = 0;
    canisterIds.length = 0;
    vi.resetModules();
  });

  it("certificates use the report declaration and the report canister id the build defines", async () => {
    // vite.config.ts defines process.env.REPORT_CANISTER_ID; nothing defines
    // VITE_CANISTER_ID_REPORT, which cert.ts used to read.
    process.env.REPORT_CANISTER_ID = "rrkah-fqaaa-aaaaa-aaaaq-cai";
    const { idlFactory } = await import("@homegentic/shared/declarations/report");
    const { certService } = await import("@/services/cert");
    await certService.verifyCert("cert-1").catch(() => {});
    expect(created).toContain(idlFactory);
    expect(canisterIds).toContain("rrkah-fqaaa-aaaaa-aaaaq-cai");
  });

  it("a rate-limited certificate request keeps its error code", async () => {
    process.env.REPORT_CANISTER_ID = "rrkah-fqaaa-aaaaa-aaaaq-cai";
    const { certService } = await import("@/services/cert");
    await expect(certService.issueCert("p1", {} as never)).rejects.toMatchObject({ code: "RateLimited" });
  });

  it("rooms use the property declaration", async () => {
    process.env.PROPERTY_CANISTER_ID = "rrkah-fqaaa-aaaaa-aaaaq-cai";
    const { idlFactory } = await import("@homegentic/shared/declarations/property");
    const { roomService } = await import("@/services/room");
    await roomService.getRoomsByProperty("p1").catch(() => {});
    expect(created).toContain(idlFactory);
  });

  it("the market score calls use the market declaration", async () => {
    process.env.MARKET_CANISTER_ID = "rrkah-fqaaa-aaaaa-aaaaq-cai";
    const { idlFactory } = await import("@homegentic/shared/declarations/market");
    const { submitScore } = await import("@/services/market");
    await expect(submitScore("p1")).rejects.toMatchObject({ code: "RateLimited" });
    expect(created).toContain(idlFactory);
  });
});
