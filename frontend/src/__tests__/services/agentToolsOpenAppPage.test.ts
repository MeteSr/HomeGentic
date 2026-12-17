/**
 * open_app_page: the assistant can't do what only the user can (transfer a
 * home, pay a contractor, change the subscription…), so it hands them a
 * button to the right page instead (ease-of-use audit 2026-12-16).
 *
 * OP.1 a home's page uses the home the user named, or their first home
 * OP.2 a home that isn't the user's fails plainly
 * OP.3 a quote's page uses the quote id, or the jobs list without one
 * OP.4 a page that needs a home fails plainly when the user has none
 * OP.5 an action that isn't on the list fails; it's a read with a label
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockGetMyProperties } = vi.hoisted(() => ({ mockGetMyProperties: vi.fn() }));
vi.mock("@/services/property", () => ({ propertyService: { getMyProperties: mockGetMyProperties } }));

import { executeTool, toolActionLabel } from "@/services/agentTools";
import { toolNeedsConfirmation } from "@/hooks/useVoiceAgent";

const home = (id: string) => ({ id: BigInt(id), address: `${id} Oak St` });

beforeEach(() => {
  mockGetMyProperties.mockReset().mockResolvedValue([home("4"), home("9")]);
});

describe("open_app_page", () => {
  it("OP.1 links to the named home's page", async () => {
    const r = await executeTool("open_app_page", { action: "Transfer a home to a buyer", property_id: "9" });
    expect(r.success).toBe(true);
    expect(r.data?.link).toEqual({ href: "/properties/9?tab=settings", label: "Transfer a home to a buyer" });
  });

  it("OP.1 uses the first home when none is named", async () => {
    const r = await executeTool("open_app_page", { action: "Edit the house guide, or see its Wi-Fi and alarm codes" });
    expect(r.data?.link).toEqual({ href: "/properties/4?tab=guide", label: "Edit the house guide, or see its Wi-Fi and alarm codes" });
  });

  it("OP.2 a home that isn't the user's fails plainly", async () => {
    const r = await executeTool("open_app_page", { action: "Verify ownership of a home", property_id: "77" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/couldn't find that home/i);
  });

  it("OP.3 a quote's page uses its id, or the jobs list without one", async () => {
    const withQuote = await executeTool("open_app_page", { action: "Pay a contractor", quote_id: "Q-12" });
    expect(withQuote.data?.link).toEqual({ href: "/quotes/Q-12", label: "Pay a contractor" });
    const without = await executeTool("open_app_page", { action: "Pay a contractor" });
    expect(without.data?.link).toEqual({ href: "/jobs", label: "Pay a contractor" });
  });

  it("OP.3 pages that need no id don't look up homes", async () => {
    const r = await executeTool("open_app_page", { action: "Change or cancel the subscription" });
    expect(r.data?.link).toEqual({ href: "/settings?tab=subscription", label: "Change or cancel the subscription" });
    expect(mockGetMyProperties).not.toHaveBeenCalled();
  });

  it("OP.4 a home page with no homes fails plainly", async () => {
    mockGetMyProperties.mockResolvedValue([]);
    const r = await executeTool("open_app_page", { action: "Upload a bill photo or PDF" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/add a home first/i);
  });

  it("OP.5 an action that isn't on the list fails; the tool is a read with a label", async () => {
    const r = await executeTool("open_app_page", { action: "Wire money to the agent" });
    expect(r.success).toBe(false);
    expect(toolNeedsConfirmation("open_app_page")).toBe(false);
    expect(toolActionLabel("open_app_page")).toBe("finding the right page");
  });
});
