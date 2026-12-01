import { describe, it, expect } from "vitest";
import { V2_COLORS, V2_RADIUS } from "@/theme";

describe("theme tokens", () => {
  it("keeps the cobalt app palette and pill radius", () => {
    expect(V2_COLORS).toBeDefined();
    expect(JSON.stringify(V2_COLORS)).toContain("#2B34FF");
    expect(V2_RADIUS.pill).toBe(100);
  });
});
