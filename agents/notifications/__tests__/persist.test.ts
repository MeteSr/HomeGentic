/**
 * @jest-environment node
 */
// Registrations and cursors survive a restart when NOTIFICATIONS_DATA_FILE is set.
import fs   from "fs";
import os   from "os";
import path from "path";
import { ANDROID_TOKEN, IOS_TOKEN, browserSub } from "./helpers/pushFixtures";

let dir: string;
const saved = { ...process.env };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hg-notify-"));
  process.env.NOTIFICATIONS_DATA_FILE = path.join(dir, "state", "notifications.json");
  jest.resetModules();
});
afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Simulates a process restart: drops every module, including persist's cache. */
function restart() {
  jest.resetModules();
  return {
    store: require("../store") as typeof import("../store"),
    vapid: require("../vapidStore") as typeof import("../vapidStore"),
  };
}

describe("persistence", () => {
  it("keeps device tokens and browser subscriptions across a restart", () => {
    const a = restart();
    a.store.registerToken("p1", IOS_TOKEN, "ios");
    a.vapid.registerSubscription("p1", browserSub(1));

    const b = restart();
    expect(b.store.getTokensForPrincipal("p1").map((r) => r.token)).toEqual([IOS_TOKEN]);
    expect(b.vapid.getSubscriptionsForPrincipal("p1").map((s) => s.endpoint)).toEqual([browserSub(1).endpoint]);
  });

  it("keeps removals across a restart", () => {
    const a = restart();
    a.store.registerToken("p1", ANDROID_TOKEN, "android");
    a.store.removeToken(ANDROID_TOKEN);
    expect(restart().store.getTokensForPrincipal("p1")).toEqual([]);
  });

  it("writes the file owner-only", () => {
    restart().store.registerToken("p1", IOS_TOKEN, "ios");
    const mode = fs.statSync(process.env.NOTIFICATIONS_DATA_FILE!).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("moves an unreadable file aside instead of overwriting it", () => {
    const file = process.env.NOTIFICATIONS_DATA_FILE!;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json");
    jest.spyOn(console, "error").mockImplementation(() => {});
    const { store } = restart();
    expect(store.getTokensForPrincipal("p1")).toEqual([]);
    expect(fs.readdirSync(path.dirname(file)).some((f) => f.includes(".corrupt-"))).toBe(true);
  });
});

describe("registrations saved before the 2026-12-23 audit (SA-1, SA-4)", () => {
  it("drops the ones it wouldn't accept today, and keeps the rest", () => {
    const file = process.env.NOTIFICATIONS_DATA_FILE!;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      subscriptions: {
        good: [browserSub(1), { ...browserSub(2), note: "x".repeat(100) }],
        bad:  [browserSub(3, "https://push.example/1")],
        odd:  "not a list",
      },
      tokens: {
        good: [{ token: IOS_TOKEN, platform: "ios", updatedAt: 1 }, { token: "a".repeat(5000), platform: "ios", updatedAt: 1 }],
        bad:  [{ token: "../x", platform: "ios", updatedAt: 1 }],
      },
    }));
    const { store, vapid } = restart();
    expect(vapid.getSubscriptionsForPrincipal("good")).toEqual([browserSub(1), browserSub(2)]);
    expect(vapid.getSubscriptionsForPrincipal("bad")).toEqual([]);
    expect(vapid.getSubscriptionsForPrincipal("odd")).toEqual([]);
    expect(store.getTokensForPrincipal("good").map((r) => r.token)).toEqual([IOS_TOKEN]);
    expect(store.getTokensForPrincipal("bad")).toEqual([]);
    expect(store.getAllPrincipals()).toEqual(["good"]);
  });

  it("doesn't rewrite the file when the same device registers again", () => {
    const { store, vapid } = restart();
    store.registerToken("p1", IOS_TOKEN, "ios");
    vapid.registerSubscription("p1", browserSub(1));
    const file = process.env.NOTIFICATIONS_DATA_FILE!;
    fs.rmSync(file);
    store.registerToken("p1", IOS_TOKEN, "ios");
    vapid.registerSubscription("p1", browserSub(1));
    expect(fs.existsSync(file)).toBe(false);
    vapid.registerSubscription("p1", browserSub(2));
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe("one device, one user", () => {
  it("moves a device token to the principal that registers it last", () => {
    const { store } = restart();
    store.registerToken("alice", "shared-phone", "ios");
    store.registerToken("bob",   "shared-phone", "ios");
    expect(store.getTokensForPrincipal("alice")).toEqual([]);
    expect(store.getTokensForPrincipal("bob").map((r) => r.token)).toEqual(["shared-phone"]);
  });

  it("moves a browser subscription the same way", () => {
    const { vapid } = restart();
    const sub = browserSub(7);
    vapid.registerSubscription("alice", sub);
    vapid.registerSubscription("bob",   sub);
    expect(vapid.getSubscriptionsForPrincipal("alice")).toEqual([]);
    expect(vapid.getSubscriptionsForPrincipal("bob")).toHaveLength(1);
  });
});
