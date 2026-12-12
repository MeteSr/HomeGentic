/**
 * Bid limits shared by the web app, mobile and the Worker (ICPSwap audit
 * 2026-12-11, F1): the same $1,000,000 maximum the quote and fee canisters
 * enforce (backend/shared/Money.mo).
 */
import { describe, it, expect } from "vitest";
import { MAX_BID_CENTS, validBidCents } from "@homegentic/shared/money";

describe("validBidCents", () => {
  it("matches the canisters' maximum", () => {
    expect(MAX_BID_CENTS).toBe(100_000_000);
  });

  it("takes whole cents from 1 to the maximum", () => {
    expect(validBidCents(1)).toBe(true);
    expect(validBidCents(MAX_BID_CENTS)).toBe(true);
  });

  it.each([0, -1, 0.5, 1.5, MAX_BID_CENTS + 1, 2 ** 32, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s", (n) => {
    expect(validBidCents(n)).toBe(false);
  });
});
