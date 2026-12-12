/**
 * The one line every HomeGentic email and the Support page carry about fake
 * refund, recovery and payment messages (ICPSwap audit 2026-12-11, F7).
 */
import { describe, it, expect } from "vitest";
import { SCAM_WARNING, withScamWarning } from "@homegentic/shared/scamWarning";

describe("SCAM_WARNING", () => {
  it("says what HomeGentic never does and where payment links go", () => {
    expect(SCAM_WARNING).toMatch(/never ask for your recovery phrase/i);
    expect(SCAM_WARNING).toMatch(/refund/i);
    expect(SCAM_WARNING).toContain("checkout.stripe.com");
  });
});

describe("withScamWarning", () => {
  it("adds the line to the text and inside the HTML body, once", () => {
    const once = withScamWarning({ text: "Hi", html: "<html><body><p>Hi</p></body></html>" });
    expect(once.text).toBe(`Hi\n\n${SCAM_WARNING}`);
    expect(once.html).toMatch(
      new RegExp(`<p[^>]*>${SCAM_WARNING.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</p></body></html>$`),
    );
    expect(withScamWarning(once)).toEqual(once);
  });

  it("appends to HTML with no body tag", () => {
    expect(withScamWarning({ text: "", html: "<p>x</p>" }).html).toContain(SCAM_WARNING);
  });
});
