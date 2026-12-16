/**
 * /api/agent counts one user question as one assistant call (ease-of-use
 * audit 2026-12-16, Mete's decision): the tool round trips that answer the
 * same question share its `questionId` and aren't counted again, up to
 * AGENT_TURNS_PER_QUESTION turns.
 *
 * QUESTION.1 the turns of one question count as one call
 * QUESTION.2 a turn past AGENT_TURNS_PER_QUESTION counts as a new call
 * QUESTION.3 without a questionId (older apps) every call counts
 * QUESTION.4 a malformed questionId is ignored, so every call counts
 * QUESTION.5 a question whose first turn was refused gets no free turns
 * QUESTION.6 a question id belongs to its principal: reusing another user's id counts
 * QUESTION.7 a Free caller can ask TIER_LIMITS.Free questions with several turns each
 */

jest.mock("../paymentCanister", () => ({
  activateInCanister: jest.fn(),
  activateSubscriptionUntil: jest.fn(),
  consumeAgentCredit: jest.fn().mockRejectedValue(new Error("none")),
  grantAgentCreditsOnce: jest.fn(),
  AlreadyConsumedError: class AlreadyConsumedError extends Error {},
  PAID_TIERS: new Set(["Pro", "ContractorPro"]),
  fetchSubscriptionTier: jest.fn().mockResolvedValue("Free"),
}));
jest.mock("../monitoringCanister", () => ({
  recordServiceError: jest.fn().mockResolvedValue(undefined),
  getCriticalCycleAlerts: jest.fn().mockResolvedValue([]),
  checkCycleLevels: jest.fn().mockResolvedValue([]),
  recordFrontendError: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../authCanister", () => ({ resolveAgentSessionOwner: jest.fn() }));
const mockModelCalls = jest.fn();
jest.mock("../anthropicProvider", () => ({
  AnthropicProvider: jest.fn().mockImplementation(function (this: any) {
    this.onUsage = null;
    this.completeWithTools = async () => {
      mockModelCalls();
      this.onUsage?.({ inputTokens: 400, outputTokens: 100 });
      return { type: "answer", text: "done", toolCalls: [], stopReason: "end_turn", content: [] };
    };
  }),
}));
jest.mock("../src/session", () => ({
  SESSION_HEADER: "x-agent-session",
  resolveSessionPrincipal: jest.fn(async (token: string | null) => (token?.startsWith("hgs_") ? token.slice(4) : null)),
}));
jest.mock("../src/tier", () => ({
  resolveTier: jest.fn(async (p: string) => (p.startsWith("pro") ? "Pro" : "Free")),
}));

import { describe, it, expect, beforeEach } from "@jest/globals";
import { RateLimiterDO, type CounterNamespace, type CounterStorage } from "../src/rateLimiterDO";
import { hitCounter, getAgentUsage, AGENT_TURNS_PER_QUESTION } from "../src/rateLimiter";
import { TIER_LIMITS } from "../agentLimiter";
import worker from "../src/index";

function fakeStorage(): CounterStorage {
  const data = new Map<string, unknown>();
  return {
    async get<T>(k: string) {
      return data.get(k) as T | undefined;
    },
    async put<T>(k: string, v: T) {
      data.set(k, v);
    },
    async deleteAll() {
      data.clear();
    },
    async setAlarm() {},
  };
}
function fakeNamespace(): CounterNamespace {
  const objects = new Map<string, RateLimiterDO>();
  return {
    idFromName: (name: string) => name,
    get: (id: string) => {
      if (!objects.has(id)) objects.set(id, new RateLimiterDO({ storage: fakeStorage() }));
      const obj = objects.get(id)!;
      return { fetch: (_u: string, init?: RequestInit) => obj.fetch(new Request("https://do/", init)) };
    },
  };
}
function fakeKV(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
    delete: async (k: string) => {
      store.delete(k);
    },
  } as unknown as KVNamespace;
}

const API_KEY = "pubkey";
const env = (): any => ({
  ANTHROPIC_API_KEY: "sk-ant",
  VOICE_AGENT_API_KEY: API_KEY,
  FRONTEND_ORIGIN: "https://app.test",
  NODE_ENV: "production",
  CANISTER_ID_AUTH: "auth-id",
  RATE_LIMIT: fakeKV(),
  RATE_LIMITER: fakeNamespace(),
  TURNSTILE_SECRET_KEY: "ts-secret",
  TURNSTILE_SITE_KEY: "ts-site",
});

const Q1 = "6f1c2a4e-8b3d-4f7a-9c1e-2d5b7a9e0f13";
const Q2 = "0a9b8c7d-6e5f-4a3b-8c1d-0e9f8a7b6c5d";
let ip = 0;
let users = 0;

async function ask(e: any, who: string, questionId?: unknown) {
  const body: Record<string, unknown> = { messages: [{ role: "user", content: "Hi" }] };
  if (questionId !== undefined) body.questionId = questionId;
  const req = new Request("https://worker.test/api/agent", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "x-agent-session": `hgs_${who}`,
      "CF-Connecting-IP": `10.7.${Math.floor(++ip / 250)}.${ip % 250}`,
    },
    body: JSON.stringify(body),
  });
  const res = await worker.fetch(req, e, { waitUntil: () => {} } as any);
  await res.text();
  return res.status;
}

const used = async (e: any, who: string, tier = "Pro") => (await getAgentUsage(who, tier, e)).used;

/** A Free account that has passed the one-time human check. */
async function verifiedFree(e: any) {
  const who = `free${++users}`;
  await hitCounter(e, `human:${who}`, 1, 3600);
  return who;
}

describe("one question = one assistant call", () => {
  beforeEach(() => mockModelCalls.mockReset());

  it("QUESTION.1 the turns of one question count as one call", async () => {
    const e = env();
    const who = `pro${++users}`;
    for (let t = 0; t < AGENT_TURNS_PER_QUESTION; t++) expect(await ask(e, who, Q1)).toBe(200);
    expect(mockModelCalls).toHaveBeenCalledTimes(AGENT_TURNS_PER_QUESTION);
    expect(await used(e, who)).toBe(1);
    expect(await ask(e, who, Q2)).toBe(200);
    expect(await used(e, who)).toBe(2);
  });

  it("QUESTION.2 a turn past the per-question cap counts as a new call", async () => {
    const e = env();
    const who = `pro${++users}`;
    for (let t = 0; t < AGENT_TURNS_PER_QUESTION + 1; t++) await ask(e, who, Q1);
    expect(await used(e, who)).toBe(2);
  });

  it("QUESTION.3 without a questionId every call counts", async () => {
    const e = env();
    const who = `pro${++users}`;
    await ask(e, who);
    await ask(e, who);
    expect(await used(e, who)).toBe(2);
  });

  it.each([
    ["too short", "abc"],
    ["not text", 42],
    ["odd characters", "x".repeat(20) + ":*"],
  ])("QUESTION.4 a malformed questionId (%s) is ignored", async (_what, id) => {
    const e = env();
    const who = `pro${++users}`;
    await ask(e, who, id);
    await ask(e, who, id);
    expect(await used(e, who)).toBe(2);
  });

  it("QUESTION.5 a question whose first turn was refused gets no free turns", async () => {
    const e = env();
    const who = await verifiedFree(e);
    for (let i = 0; i < TIER_LIMITS.Free; i++) expect(await ask(e, who)).toBe(200);
    expect(await ask(e, who, Q1)).toBe(429);
    const before = mockModelCalls.mock.calls.length;
    expect(await ask(e, who, Q1)).toBe(429);
    expect(mockModelCalls.mock.calls.length).toBe(before);
  });

  it("QUESTION.6 another user's question id doesn't give free turns", async () => {
    const e = env();
    const a = `pro${++users}`;
    const b = `pro${++users}`;
    await ask(e, a, Q1);
    await ask(e, b, Q1);
    await ask(e, b, Q1);
    expect(await used(e, a)).toBe(1);
    expect(await used(e, b)).toBe(1);
  });

  it("QUESTION.7 a Free caller gets TIER_LIMITS.Free questions of several turns each", async () => {
    const e = env();
    const who = await verifiedFree(e);
    for (let q = 0; q < TIER_LIMITS.Free; q++) {
      const id = `question-${String(q).padStart(4, "0")}-abcdefgh`;
      for (let t = 0; t < 3; t++) expect(await ask(e, who, id)).toBe(200);
    }
    expect(await used(e, who, "Free")).toBe(TIER_LIMITS.Free);
    expect(await ask(e, who, "question-next-0000-abcdefgh")).toBe(429);
  });
});
