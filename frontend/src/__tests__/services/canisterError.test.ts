import { describe, expect, it } from "vitest";
import {
  CanisterError,
  canisterError,
  canisterErrorMessage,
  errorMessage,
  hasErrorCode,
  isRetryable,
  unwrap,
} from "@homegentic/shared/canisterError";

describe("canisterError", () => {
  it("uses the text payload as the message, since canisters write it for people", () => {
    const e = canisterError({ InvalidInput: "Title is too long" });
    expect(e).toBeInstanceOf(CanisterError);
    expect(e.code).toBe("InvalidInput");
    expect(e.message).toBe("Title is too long");
    expect(e.retry).toBe("never");
  });

  it("maps payload-less tags to plain copy, never the tag itself", () => {
    for (const tag of ["NotAuthorized", "NotFound", "Paused", "RateLimited", "AlreadyExists", "DuplicateReview"]) {
      const msg = canisterErrorMessage({ [tag]: null });
      expect(msg).not.toBe(tag);
      expect(msg).toMatch(/\s/);
    }
  });

  it("gives each shared case its retry policy", () => {
    expect(canisterError({ Paused: null }).retry).toBe("later");
    expect(canisterError({ RateLimited: null }).retry).toBe("afterAMinute");
    expect(canisterError({ Unavailable: "Fees are down" }).retry).toBe("later");
    expect(canisterError({ NotAuthorized: null }).retry).toBe("never");
    expect(isRetryable(canisterError({ Paused: null }))).toBe(true);
    expect(isRetryable(canisterError({ NotFound: null }))).toBe(false);
    expect(isRetryable(new Error("x"))).toBe(false);
  });

  it("doesn't show a payload that is data (a duplicate photo's id)", () => {
    const e = canisterError({ Duplicate: "PHOTO_42" });
    expect(e.detail).toBe("PHOTO_42");
    expect(e.message).not.toContain("PHOTO_42");
    expect(hasErrorCode(e, "Duplicate")).toBe(true);
    expect(hasErrorCode(new Error("Duplicate"), "Duplicate")).toBe(false);
  });

  it("gives an unknown tag a generic message", () => {
    expect(canisterErrorMessage({ SomethingNew: null })).toBe("Something went wrong. Please try again.");
  });
});

describe("errorMessage", () => {
  it("returns a CanisterError's copy", () => {
    expect(errorMessage(canisterError({ RateLimited: null }))).toMatch(/wait a minute/i);
  });

  it("keeps a plain message a service wrote for people", () => {
    expect(errorMessage(new Error("Verify your home's ownership before issuing a certificate."))).toBe(
      "Verify your home's ownership before issuing a certificate.",
    );
  });

  it("hides agent reject text, traps and bare tags behind the fallback", () => {
    expect(errorMessage(new Error("Call failed: Reject code: 5"), "Upload failed")).toBe("Upload failed");
    expect(errorMessage(new Error("IC0503: Canister trapped"), "Upload failed")).toBe("Upload failed");
    expect(errorMessage(new Error("NotAuthorized"), "Upload failed")).toBe("Upload failed");
    expect(errorMessage("nope", "Upload failed")).toBe("Upload failed");
  });
});

describe("unwrap", () => {
  it("returns ok", () => {
    expect(unwrap({ ok: 7 })).toBe(7);
  });

  it("throws a CanisterError for err, keeping the tag", () => {
    expect(() => unwrap({ err: { RateLimited: null } })).toThrow(CanisterError);
    try {
      unwrap({ err: { RateLimited: null } });
    } catch (e) {
      expect(hasErrorCode(e, "RateLimited")).toBe(true);
      expect(isRetryable(e)).toBe(true);
    }
  });

  it("takes the caller's copy for a tag without a text payload", () => {
    const copy = { NotFound: "This listing no longer exists." };
    expect(() => unwrap({ err: { NotFound: null } }, copy)).toThrow("This listing no longer exists.");
    // A text payload is still written for people, so it still wins.
    expect(() => unwrap({ err: { InvalidInput: "Offer closed" } }, copy)).toThrow("Offer closed");
    // Tags the caller doesn't name keep the shared copy, never the bare tag.
    expect(() => unwrap({ err: { Paused: null } }, copy)).toThrow(/down for maintenance/);
  });
});

// A canister's inspect refuses a caller that has used its per-minute update
// allowance before the method runs, so the client sees an agent reject, not
// #RateLimited. For our own clients that is the only inspect refusal they can
// hit, so it reads and retries like #RateLimited.
describe("inspect refusals", () => {
  const refusals = [
    new Error("Canister called `ic0.trap` with message: 'canister_inspect_message explicitly refused message'."),
    new Error("Call failed: Reject code: 5, IC0516: Canister rejected the message"),
  ];

  it("reads as rate limited", () => {
    for (const e of refusals) expect(errorMessage(e)).toMatch(/too quickly/);
  });

  it("is retryable", () => {
    for (const e of refusals) expect(isRetryable(e)).toBe(true);
  });

  it("leaves other agent rejects alone", () => {
    const other = new Error("Call failed: Reject code: 5, IC0503: Canister trapped");
    expect(errorMessage(other)).toBe("Something went wrong. Please try again.");
    expect(isRetryable(other)).toBe(false);
  });
});
