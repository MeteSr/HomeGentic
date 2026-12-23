/**
 * @jest-environment node
 *
 * What the relay agrees to store and send to (security audit 2026-12-23, SA-1 and SA-4).
 *
 * REG.1 browser subscriptions: https on a known push service only, valid keys,
 *       and only the three fields a push needs
 * REG.2 device tokens: the platform's own format and a length limit
 * REG.3 registrations per user per hour
 */
import { ANDROID_TOKEN, IOS_TOKEN, authKey, browserSub, p256dh } from "./helpers/pushFixtures";
import { REGISTRATION_LIMIT, allowRegistration, isDeviceToken, normalizeSubscription } from "../registrations";

describe("normalizeSubscription", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc:123",
    "https://fcm.googleapis.com/wp/abc",
    "https://android.googleapis.com/gcm/send/abc",
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-by3p.notify.windows.com/w/?token=abc",
    "https://web.push.apple.com/QGuQyavXutnMH",
  ])("REG.1 accepts %s", (endpoint) => {
    expect(normalizeSubscription(browserSub(1, endpoint))).toEqual(browserSub(1, endpoint));
  });

  it.each([
    ["another host", "https://push.example.com/sub"],
    ["plain http", "http://fcm.googleapis.com/fcm/send/abc"],
    ["an IP address", "https://10.0.0.5/fcm/send/abc"],
    ["a look-alike suffix", "https://fcm.googleapis.com.example.com/send/abc"],
    ["a look-alike prefix", "https://evilpush.apple.com/abc"],
    ["another port", "https://fcm.googleapis.com:8443/fcm/send/abc"],
    ["a user name in the URL", "https://fcm.googleapis.com@example.com/abc"],
    ["credentials on a real host", "https://user:pw@fcm.googleapis.com/fcm/send/abc"],
    ["something that isn't a URL", "not a url"],
    ["an oversized URL", `https://fcm.googleapis.com/${"a".repeat(2000)}`],
  ])("REG.1 refuses %s", (_name, endpoint) => {
    expect(normalizeSubscription(browserSub(1, endpoint))).toBeNull();
  });

  it("REG.1 refuses keys that aren't a P-256 point and a 16-byte secret", () => {
    const { endpoint } = browserSub();
    for (const keys of [
      undefined,
      {},
      { p256dh: p256dh() },
      { auth: authKey() },
      { p256dh: "k", auth: authKey() },
      { p256dh: p256dh(), auth: "a" },
      { p256dh: p256dh() + "A".repeat(5000), auth: authKey() },
      { p256dh: authKey(), auth: authKey() },
      { p256dh: 7, auth: authKey() },
    ]) {
      expect(normalizeSubscription({ endpoint, keys })).toBeNull();
    }
    for (const input of [null, undefined, "x", 3, []]) expect(normalizeSubscription(input)).toBeNull();
  });

  it("REG.1 accepts padded keys, and keeps nothing but the endpoint and keys", () => {
    const sub = browserSub(2);
    const extra = {
      ...sub,
      expirationTime: null,
      note: "x".repeat(5000),
      keys: { ...sub.keys, auth: `${sub.keys.auth}==`, more: "y" },
    };
    expect(normalizeSubscription(extra)).toEqual({
      endpoint: sub.endpoint,
      keys: { p256dh: sub.keys.p256dh, auth: `${sub.keys.auth}==` },
    });
  });
});

describe("isDeviceToken", () => {
  it("REG.2 accepts each platform's own tokens", () => {
    expect(isDeviceToken(IOS_TOKEN, "ios")).toBe(true);
    expect(isDeviceToken(ANDROID_TOKEN, "android")).toBe(true);
  });

  it("REG.2 refuses other characters, other types and oversized tokens", () => {
    for (const t of ["", "short", "../../3/device/x", `${IOS_TOKEN}\r\nx: y`, "a".repeat(5000), 12, null, {}]) {
      expect(isDeviceToken(t, "ios")).toBe(false);
    }
    for (const t of ["", "has space", `${ANDROID_TOKEN}\n`, "a".repeat(5000), ["a"]]) {
      expect(isDeviceToken(t, "android")).toBe(false);
    }
  });
});

describe("allowRegistration", () => {
  it("REG.3 allows a user's normal use, then refuses until the hour passes", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < REGISTRATION_LIMIT; i++) expect(allowRegistration("p-1", t0 + i)).toBe(true);
    expect(allowRegistration("p-1", t0 + 1000)).toBe(false);
    expect(allowRegistration("p-2", t0 + 1000)).toBe(true);
    expect(allowRegistration("p-1", t0 + 61 * 60_000)).toBe(true);
  });
});
