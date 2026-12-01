/**
 * The real actor module (most tests mock it): network settings come from
 * process.env, and the local sign-in seed can be injected by the live tests.
 */
import { describe, it, expect, afterEach } from "vitest";
import { iiDerivationOrigin, networkRootKey, II_URL, loginWithLocalIdentity, resetAgent } from "@/services/actor";
import { setE2eMock } from "@/utils/e2eMock";

describe("actor network settings", () => {
  afterEach(() => {
    delete process.env.LOCAL_IC_ROOT_KEY;
    setE2eMock("local_seed", undefined);
    resetAgent();
  });

  it("targets the local II when DFX_NETWORK is unset", () => {
    expect(II_URL).toBe("http://id.ai.localhost:4943/authorize");
  });

  it("sends no derivationOrigin when II_DERIVATION_ORIGIN is unset", () => {
    expect(iiDerivationOrigin("https://homegentic.app")).toBeUndefined();
  });

  it("decodes the local root key from hex", () => {
    process.env.LOCAL_IC_ROOT_KEY = "0a0bff";
    expect(Array.from(networkRootKey() ?? [])).toEqual([10, 11, 255]);
  });

  it("has no root key when the local key is missing or malformed", () => {
    expect(networkRootKey()).toBeUndefined();
    process.env.LOCAL_IC_ROOT_KEY = "abc";
    expect(networkRootKey()).toBeUndefined();
  });

  it("signs a second local person in from an injected seed", async () => {
    const first = await loginWithLocalIdentity();
    resetAgent();
    setE2eMock("local_seed", 7);
    const second = await loginWithLocalIdentity();
    expect(second).not.toBe(first);
  });
});
