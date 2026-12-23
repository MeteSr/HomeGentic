/**
 * @jest-environment node
 */
// POST /api/push/register — the caller comes from the x-agent-session token.
jest.mock("../store", () => ({
  registerToken: jest.fn(),
  removeToken: jest.fn(),
  getTokensForPrincipal: jest.fn(() => []),
}));
jest.mock("../session", () => ({ requestPrincipal: jest.fn() }));
jest.mock("web-push", () => ({
  setVapidDetails:   jest.fn(),
  sendNotification:  jest.fn(),
  generateVAPIDKeys: jest.fn(() => ({ publicKey: "BPub", privateKey: "Priv" })), // gitleaks:allow
}));

import request from "supertest";
import { IOS_TOKEN } from "./helpers/pushFixtures";
import { REGISTRATION_LIMIT } from "../registrations";
import { buildApp, safeEqual, unsubscribeTokenFor } from "../server";
import { getTokensForPrincipal, registerToken, removeToken } from "../store";
import { requestPrincipal } from "../session";

const mockRegister  = registerToken    as jest.MockedFunction<typeof registerToken>;
const mockPrincipal = requestPrincipal as jest.MockedFunction<typeof requestPrincipal>;

const app = buildApp();
beforeEach(() => jest.clearAllMocks());

describe("POST /api/push/register", () => {
  it("registers the token for the session's principal, not the body's", async () => {
    mockPrincipal.mockResolvedValue("session-user");
    const res = await request(app)
      .post("/api/push/register")
      .set("x-agent-session", "hgs_" + "b".repeat(64))
      .send({ principal: "someone-else", token: IOS_TOKEN, platform: "ios" });
    expect(res.status).toBe(200);
    expect(mockRegister).toHaveBeenCalledWith("session-user", IOS_TOKEN, "ios");
  });

  it("returns 401 without a valid session", async () => {
    mockPrincipal.mockResolvedValue(null);
    const res = await request(app).post("/api/push/register").send({ token: "t", platform: "ios" });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "session_required" });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("validates token and platform", async () => {
    mockPrincipal.mockResolvedValue("session-user");
    expect((await request(app).post("/api/push/register").send({ platform: "ios" })).status).toBe(400);
    expect((await request(app).post("/api/push/register").send({ token: IOS_TOKEN, platform: "web" })).status).toBe(400);
  });

  it("refuses a token that isn't a device token (SA-4)", async () => {
    mockPrincipal.mockResolvedValue("session-user-2");
    for (const token of ["../3/device/x", "a".repeat(5000), { a: 1 }]) {
      expect((await request(app).post("/api/push/register").send({ token, platform: "ios" })).status).toBe(400);
    }
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it("limits how often one user can register (SA-4)", async () => {
    mockPrincipal.mockResolvedValue("busy-user");
    const register = () => request(app).post("/api/push/register").send({ token: IOS_TOKEN, platform: "ios" });
    for (let i = 0; i < REGISTRATION_LIMIT; i++) expect((await register()).status).toBe(200);
    expect((await register()).status).toBe(429);
  });
});

describe("POST /api/push/unregister", () => {
  const mockRemove = removeToken as jest.MockedFunction<typeof removeToken>;
  const mockTokens = getTokensForPrincipal as jest.MockedFunction<typeof getTokensForPrincipal>;

  it("returns the unsubscribe token on register", async () => {
    mockPrincipal.mockResolvedValue("session-user");
    const res = await request(app)
      .post("/api/push/register")
      .send({ token: IOS_TOKEN, platform: "ios" });
    expect(res.body.unsubscribeToken).toBe(unsubscribeTokenFor("device", IOS_TOKEN));
  });

  it("removes the token with a valid unsubscribe token and no session", async () => {
    mockPrincipal.mockResolvedValue(null);
    const res = await request(app)
      .post("/api/push/unregister")
      .send({ token: IOS_TOKEN, unsubscribeToken: unsubscribeTokenFor("device", IOS_TOKEN) });
    expect(res.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith(IOS_TOKEN);
  });

  it("requires a session when no valid unsubscribe token is given", async () => {
    mockPrincipal.mockResolvedValue(null);
    const res = await request(app)
      .post("/api/push/unregister")
      .send({ token: IOS_TOKEN, unsubscribeToken: "forged" });
    expect(res.status).toBe(401);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("does not remove another user's token", async () => {
    mockPrincipal.mockResolvedValue("attacker");
    mockTokens.mockReturnValue([]);
    const res = await request(app).post("/api/push/unregister").send({ token: "victim-token" });
    expect(res.status).toBe(200);
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("removes the caller's own token", async () => {
    mockPrincipal.mockResolvedValue("owner");
    mockTokens.mockReturnValue([{ token: "mine", platform: "ios", updatedAt: 1 }]);
    await request(app).post("/api/push/unregister").send({ token: "mine" });
    expect(mockRemove).toHaveBeenCalledWith("mine");
  });
});

describe("safeEqual", () => {
  it("compares strings in constant time semantics", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
