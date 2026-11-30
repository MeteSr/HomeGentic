/**
 * A2AID.5: the Worker serves HomeGentic's key directory and signed Agent Card
 * publicly (no API key), so contractors' agents can check our requests.
 */
jest.mock("../paymentCanister", () => ({
  activateInCanister: jest.fn(),
  activateSubscriptionUntil: jest.fn(),
  consumeAgentCredit: jest.fn(),
  grantAgentCreditsOnce: jest.fn(),
  recordGift: jest.fn(),
  AlreadyConsumedError: class AlreadyConsumedError extends Error {},
  PAID_TIERS: new Set(["Pro", "ContractorPro"]),
  PRINCIPAL_RE: /^(?=.{1,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/,
  fetchSubscriptionTier: jest.fn(),
  getAgent: jest.fn(),
}));
jest.mock("../monitoringCanister", () => ({
  recordServiceError: jest.fn().mockResolvedValue(undefined),
  getCriticalCycleAlerts: jest.fn().mockResolvedValue([]),
  checkCycleLevels: jest.fn().mockResolvedValue([]),
  recordFrontendError: jest.fn(),
}));
jest.mock("../authCanister", () => ({ resolveAgentSessionOwner: jest.fn() }));

import { describe, it, expect } from "@jest/globals";
import worker from "../src/index";
import { generateSigningKeyPkcs8, importSigningKey, verifyAgentCard } from "../src/a2aIdentity";

function makeEnv(over: Record<string, unknown> = {}): any {
  const kv = new Map<string, string>();
  return {
    VOICE_AGENT_API_KEY: "pubkey",
    FRONTEND_ORIGIN: "https://app.test",
    NODE_ENV: "production",
    CANISTER_ID_AUTH: "auth-id",
    RATE_LIMIT: {
      get: async (k: string) => kv.get(k) ?? null,
      put: async (k: string, v: string) => {
        kv.set(k, v);
      },
    },
    ...over,
  };
}
const ctx: any = { waitUntil: () => {} };
const get = (env: any, path: string) =>
  worker.fetch(new Request(`https://worker.test${path}`, { headers: { "CF-Connecting-IP": "1.2.3.4" } }), env, ctx);

describe("A2AID.5 Worker routes", () => {
  it("serves the key directory and the signed card without an API key", async () => {
    const pkcs8 = await generateSigningKeyPkcs8();
    const k = await importSigningKey(pkcs8);
    const env = makeEnv({ A2A_SIGNING_KEY: pkcs8 });

    const dir = await get(env, "/.well-known/http-message-signatures-directory");
    expect(dir.status).toBe(200);
    expect(await dir.json()).toEqual({ keys: [k.jwk] });

    const card = await get(env, "/.well-known/agent-card.json");
    expect(card.status).toBe(200);
    const body = await card.json();
    expect(body.url).toBe("https://worker.test");
    expect(await verifyAgentCard(body, k.jwk)).toBe(true);
  });

  it("is 503 when the signing key isn't set", async () => {
    expect((await get(makeEnv(), "/.well-known/agent-card.json")).status).toBe(503);
  });
});

describe("ASK.5 /api/agents/ask needs a signed-in homeowner", () => {
  it("is 401 without an agent session", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/api/agents/ask", {
        method: "POST",
        headers: { "CF-Connecting-IP": "1.2.3.4", "x-api-key": "pubkey", "content-type": "application/json" },
        body: JSON.stringify({ contractorId: "aaaaa-aa", skill: "availability", serviceType: "Plumbing", zip: "32801" }),
      }),
      makeEnv(),
      ctx,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "session_required" });
  });
});
