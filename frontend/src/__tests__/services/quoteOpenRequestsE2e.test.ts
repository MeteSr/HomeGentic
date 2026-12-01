/**
 * Without a quote canister, getOpenRequests returns the open requests a
 * Playwright spec injected (window.__e2e_quote_requests), so the contractor
 * dashboard's quote form can be tested end to end (EP.6).
 */
import { describe, it, expect, afterEach } from "vitest";
import { quoteService } from "@/services/quote";

const w = window as unknown as Record<string, unknown>;
afterEach(() => {
  delete w.__e2e_quote_requests;
});

describe("quoteService.getOpenRequests with injected requests", () => {
  it("returns only the open ones", async () => {
    w.__e2e_quote_requests = [
      { id: "a", status: "open" },
      { id: "b", status: "closed" },
    ];
    expect((await quoteService.getOpenRequests()).map((r) => r.id)).toEqual(["a"]);
  });

  it("is empty when nothing was injected", async () => {
    expect(await quoteService.getOpenRequests()).toEqual([]);
  });
});
