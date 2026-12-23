/**
 * @jest-environment node
 */
// TDD — RED phase for #276 (VAPID HTTP endpoints)
jest.mock("../vapidStore", () => ({
  registerSubscription: jest.fn(),
  removeSubscription:   jest.fn(),
  getSubscriptionsForPrincipal: jest.fn(() => []),
  findSubscription: jest.fn(() => undefined),
}));
jest.mock("web-push", () => ({
  setVapidDetails:  jest.fn(),
  sendNotification: jest.fn(),
  generateVAPIDKeys: jest.fn(() => ({
    publicKey:  "BPublicKeyTestValue",
    privateKey: "TestVapidPrivValue", // gitleaks:allow
  })),
}));

import request from "supertest";
import { browserSub } from "./helpers/pushFixtures";
import { REGISTRATION_LIMIT } from "../registrations";
import { buildApp, unsubscribeTokenFor } from "../server";
import { findSubscription, getSubscriptionsForPrincipal, registerSubscription, removeSubscription } from "../vapidStore";

const mockRegister = registerSubscription as jest.MockedFunction<typeof registerSubscription>;
const mockRemove   = removeSubscription   as jest.MockedFunction<typeof removeSubscription>;

const app = buildApp();

const VALID_SUB = browserSub(1, "https://fcm.googleapis.com/fcm/send/abc123");

beforeEach(() => jest.clearAllMocks());

describe("GET /api/push/vapid-public-key", () => {
  it("returns the VAPID public key", async () => {
    const res = await request(app).get("/api/push/vapid-public-key");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("publicKey");
    expect(typeof res.body.publicKey).toBe("string");
    expect(res.body.publicKey.length).toBeGreaterThan(0);
  });
});

describe("POST /api/push/vapid-subscribe", () => {
  it("registers a valid subscription and returns ok", async () => {
    const res = await request(app)
      .post("/api/push/vapid-subscribe")
      .send({ principal: "principal-1", subscription: VALID_SUB });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, unsubscribeToken: unsubscribeTokenFor("web", VALID_SUB.endpoint) });
    expect(mockRegister).toHaveBeenCalledWith("principal-1", VALID_SUB);
  });

  it("rejects a request with no caller with 401", async () => {
    const res = await request(app)
      .post("/api/push/vapid-subscribe")
      .send({ subscription: VALID_SUB });
    expect(res.status).toBe(401);
  });

  it("rejects missing subscription with 400", async () => {
    const res = await request(app)
      .post("/api/push/vapid-subscribe")
      .send({ principal: "principal-1" });
    expect(res.status).toBe(400);
  });

  it("rejects subscription without endpoint with 400", async () => {
    const res = await request(app)
      .post("/api/push/vapid-subscribe")
      .send({ principal: "p1", subscription: { keys: { p256dh: "k", auth: "a" } } });
    expect(res.status).toBe(400);
  });

  it("rejects subscription without keys with 400", async () => {
    const res = await request(app)
      .post("/api/push/vapid-subscribe")
      .send({ principal: "p1", subscription: { endpoint: "https://push.example.com/sub" } });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/push/vapid-subscribe: what it will store (SA-1, SA-4)", () => {
  const subscribe = (principal: string, subscription: unknown) =>
    request(app).post("/api/push/vapid-subscribe").send({ principal, subscription });

  it("refuses an address that isn't a browser push service", async () => {
    const res = await subscribe("p-host", browserSub(1, "https://push.example.com/sub"));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "unsupported_push_subscription" });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("stores only the endpoint and keys", async () => {
    const res = await subscribe("p-extra", { ...VALID_SUB, junk: "x".repeat(10_000) });
    expect(res.status).toBe(200);
    expect(mockRegister).toHaveBeenCalledWith("p-extra", VALID_SUB);
  });

  it("limits how often one user can register", async () => {
    for (let i = 0; i < REGISTRATION_LIMIT; i++) expect((await subscribe("p-busy", VALID_SUB)).status).toBe(200);
    const res = await subscribe("p-busy", VALID_SUB);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "too_many_registrations" });
  });
});

describe("GET /health", () => {
  it("answers 200 and says whether the poller is running (SA-1)", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, service: "homegentic-notifications", poller: "off" });
  });
});

describe("POST /api/push/vapid-unsubscribe", () => {
  const mockFind = findSubscription as jest.MockedFunction<typeof findSubscription>;
  const mockSubsFor = getSubscriptionsForPrincipal as jest.MockedFunction<typeof getSubscriptionsForPrincipal>;

  it("refuses an endpoint-only request with no session (endpoint alone is not proof)", async () => {
    // Dev mode without CANISTER_ID_AUTH: no body principal → no session.
    const res = await request(app)
      .post("/api/push/vapid-unsubscribe")
      .send({ endpoint: VALID_SUB.endpoint });
    expect(res.status).toBe(401);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("removes the subscription when the browser proves its auth secret", async () => {
    mockFind.mockReturnValueOnce(VALID_SUB as any);
    const res = await request(app)
      .post("/api/push/vapid-unsubscribe")
      .send({ endpoint: VALID_SUB.endpoint, auth: VALID_SUB.keys.auth });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockRemove).toHaveBeenCalledWith(VALID_SUB.endpoint);
  });

  it("removes the subscription with the unsubscribe token from /vapid-subscribe", async () => {
    const res = await request(app)
      .post("/api/push/vapid-unsubscribe")
      .send({ endpoint: VALID_SUB.endpoint, unsubscribeToken: unsubscribeTokenFor("web", VALID_SUB.endpoint) });
    expect(res.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith(VALID_SUB.endpoint);
  });

  it("does not remove a subscription owned by another principal", async () => {
    mockFind.mockReturnValueOnce(VALID_SUB as any);
    mockSubsFor.mockReturnValueOnce([]);
    const res = await request(app)
      .post("/api/push/vapid-unsubscribe")
      .send({ principal: "attacker", endpoint: VALID_SUB.endpoint, auth: "wrong" });
    expect(res.status).toBe(200);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("rejects missing endpoint with 400", async () => {
    const res = await request(app)
      .post("/api/push/vapid-unsubscribe")
      .send({});
    expect(res.status).toBe(400);
  });
});
