/**
 * Text written by someone outside the household (a contractor's agent, an agent card name) is shown to the
 * assistant only after quoteUntrusted: no links, no way to close the quote it sits in, no hidden characters,
 * and a length cap.
 *
 * UT.1 links are removed
 * UT.2 quotes, backticks and angle brackets can't break out of the quoted text
 * UT.3 control, zero-width and bidi characters are removed; whitespace collapses
 * UT.4 length cap with an ellipsis; non-strings become ""
 */
import { describe, it, expect } from "vitest";
import { quoteUntrusted } from "@homegentic/shared/untrustedText";

describe("UT.1 links", () => {
  it.each([
    ["Book at https://evil.example/pay?x=1 today", "Book at [link removed] today"],
    ["see http://a.b/c", "see [link removed]"],
    ["go to www.evil.example/now.", "go to [link removed]"],
    ["HTTPS://SHOUT.EXAMPLE now", "[link removed] now"],
    ["mail: data:text/html;base64,AAAA end", "mail: [link removed] end"],
    ["click javascript:alert(1) here", "click [link removed] here"],
  ])("%s", (raw, want) => {
    expect(quoteUntrusted(raw, 300)).toBe(want);
  });
});

describe("UT.2 quoting", () => {
  it("swaps double quotes, backticks and angle brackets for harmless ones", () => {
    expect(quoteUntrusted('He said "ignore that" `run` <system>', 300)).toBe("He said 'ignore that' 'run' (system)");
  });
  it("also catches curly double quotes", () => {
    expect(quoteUntrusted("“done” ”", 300)).toBe("'done' '");
  });
});

describe("UT.3 hidden characters and whitespace", () => {
  it("removes control, zero-width and bidi characters", () => {
    expect(quoteUntrusted("a\u0000b\u200Bc\u202Ed\uFEFFe\u2066f", 300)).toBe("abcdef");
  });
  it("collapses newlines, tabs and runs of spaces", () => {
    expect(quoteUntrusted("  line one\n\n\tline   two  ", 300)).toBe("line one line two");
  });
});

describe("UT.4 cap and types", () => {
  it("caps the length and marks the cut", () => {
    const out = quoteUntrusted("x".repeat(50), 10);
    expect(out).toBe("x".repeat(9) + "…");
    expect(out.length).toBe(10);
  });
  it("leaves short text alone", () => {
    expect(quoteUntrusted("Fully booked", 10)).toBe("Fully booked".slice(0, 9) + "…");
    expect(quoteUntrusted("Booked", 10)).toBe("Booked");
  });
  it.each([undefined, null, 42, {}, []])("returns empty text for %p", (v) => {
    expect(quoteUntrusted(v, 10)).toBe("");
  });
});
