import { describe, it, expect } from "vitest";
import { DelegationChain, Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import {
  MAX_MOBILE_TTL_NS,
  MOBILE_RETURN_LINK,
  mobileRedirectUrl,
  mobileReturnUri,
  parseMobileAuthRequest,
} from "@/services/mobileAuth";

const MOBILE_RETURN_SCHEME = "homegentic://auth";
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

describe("parseMobileAuthRequest", () => {
  const key = Ed25519KeyIdentity.generate();
  const hex = toHex(new Uint8Array(key.getPublicKey().toDer()));

  it("accepts an Ed25519 DER public key", () => {
    const r = parseMobileAuthRequest(`?pubkey=${hex}&maxTimeToLive=3600000000000`);
    expect(r).not.toBeNull();
    expect(toHex(r!.publicKeyDer)).toBe(hex);
    expect(r!.maxTimeToLive).toBe(BigInt(3600000000000));
  });

  it("rejects missing, malformed or non-Ed25519 keys", () => {
    expect(parseMobileAuthRequest("")).toBeNull();
    expect(parseMobileAuthRequest("?pubkey=zz")).toBeNull();
    expect(parseMobileAuthRequest(`?pubkey=${"00".repeat(44)}`)).toBeNull();
  });

  it("defaults to 8 hours and caps the lifetime at 30 days", () => {
    expect(parseMobileAuthRequest(`?pubkey=${hex}`)!.maxTimeToLive).toBe(BigInt(8 * 3600) * BigInt(1e9));
    expect(parseMobileAuthRequest(`?pubkey=${hex}&maxTimeToLive=${"9".repeat(30)}`)!.maxTimeToLive).toBe(MAX_MOBILE_TTL_NS);
  });
});

// SA-14: any app can claim homegentic://, only ours can claim the https link.
describe("mobileReturnUri", () => {
  const HOME = "https://homegentic.app";
  const safari = (version: string) =>
    `Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Mobile/15E148 Safari/604.1`;
  const chrome = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36";
  const webView = "Mozilla/5.0 (Linux; Android 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/70.0.0.0 Mobile Safari/537.36";

  it.each([chrome, webView, safari("17.4"), safari("18.1.1"), safari("26.0"), ""])(
    "real accounts go back through the link only our app can open (%s)",
    (ua) => expect(mobileReturnUri(HOME, ua)).toBe(MOBILE_RETURN_LINK),
  );

  it("iPhones older than iOS 17.4 can't return to a link, so they keep the app's scheme", () => {
    expect(mobileReturnUri(HOME, safari("17.3.1"))).toBe(MOBILE_RETURN_SCHEME);
    expect(mobileReturnUri(HOME, safari("16.6"))).toBe(MOBILE_RETURN_SCHEME);
  });

  it("test deployments, which the app has no verified link to, keep the scheme", () => {
    expect(mobileReturnUri("https://abcde-cai.icp0.io", chrome)).toBe(MOBILE_RETURN_SCHEME);
    expect(mobileReturnUri("http://localhost:3000", chrome)).toBe(MOBILE_RETURN_SCHEME);
  });
});

describe("mobileRedirectUrl", () => {
  it.each([
    [MOBILE_RETURN_LINK, "#"],   // a fragment never reaches a server
    [MOBILE_RETURN_SCHEME, "?"],
  ])("returns the chain to %s, decodable by the app", async (returnUri, separator) => {
    const user = Ed25519KeyIdentity.generate();
    const session = Ed25519KeyIdentity.generate();
    const chain = await DelegationChain.create(user, session.getPublicKey(), new Date(Date.now() + 3_600_000));
    const url = mobileRedirectUrl(chain, returnUri);
    expect(url.startsWith(`${returnUri}${separator}`)).toBe(true);

    const params = new URLSearchParams(url.slice(returnUri.length + 1));
    const json = JSON.parse(atob(params.get("delegation")!));
    const restored = DelegationChain.fromJSON(json);
    expect(toHex(new Uint8Array(restored.publicKey))).toBe(params.get("pubkey"));
    // The chain's last delegation targets the app's session key.
    expect(json.delegations.at(-1).delegation.pubkey).toBe(toHex(new Uint8Array(session.getPublicKey().toDer())));
  });
});
