import { describe, it, expect } from "vitest";
import { canisterSource } from "./canisterSource";

describe("canisterSource", () => {
  it("includes main.mo, Types.mo and the mixins of a split canister", () => {
    const src = canisterSource("property");
    expect(src).toMatch(/^actor Property \{/m);
    expect(src).toMatch(/^module \{/m);
    expect(src).toMatch(/^mixin \(/m);
    expect(src).toMatch(/public shared \(msg\) func createRoom\(/);
  });

  it("is just main.mo for a canister that isn't split", () => {
    const src = canisterSource("audit");
    expect(src).toMatch(/^actor/m);
    expect(src).not.toMatch(/^mixin \(/m);
  });
});
