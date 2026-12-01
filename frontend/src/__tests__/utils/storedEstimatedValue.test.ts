import { describe, it, expect, beforeEach, vi } from "vitest";
import { getStoredEstimatedValue } from "@/utils/storedEstimatedValue";

describe("getStoredEstimatedValue", () => {
  beforeEach(() => localStorage.clear());

  it("returns the persisted numeric value", () => {
    localStorage.setItem("hf_est_val_prop-1", "425000");
    expect(getStoredEstimatedValue("prop-1")).toBe(425000);
  });

  it("returns null when nothing is stored", () => {
    expect(getStoredEstimatedValue("prop-unset")).toBeNull();
  });

  it("returns null for a corrupt (non-numeric) stored value", () => {
    localStorage.setItem("hf_est_val_prop-1", "not-a-number");
    expect(getStoredEstimatedValue("prop-1")).toBeNull();
  });
});

describe("getStoredEstimatedValue when storage is blocked", () => {
  it("returns null instead of throwing (private mode, blocked site data)", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    try {
      expect(getStoredEstimatedValue("prop-1")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});
