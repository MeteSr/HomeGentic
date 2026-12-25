/**
 * Pilot free-trial invite codes (packages/shared/src/trialInvite.ts).
 *
 * The owner makes one code per invited person (scripts/ops/trial-invites.mjs)
 * with the voice Worker's TRIAL_INVITE_SECRET; the Worker checks it before it
 * starts a 90-day Stripe trial. The web app only reads the plan out of it.
 */
import { describe, it, expect } from "vitest";
import {
  TRIAL_DAYS,
  makeTrialInvite,
  parseTrialInvite,
  verifyTrialInvite,
  trialInviteLink,
} from "@homegentic/shared/trialInvite";

const SECRET = "test-secret-at-least-32-characters-long";

describe("trial invite codes", () => {
  it("the trial is 90 days", () => {
    expect(TRIAL_DAYS).toBe(90);
  });

  it("a code made with the secret verifies, and names its plan", async () => {
    const pro = await makeTrialInvite("Pro", "k3x9q2ab", SECRET);
    const con = await makeTrialInvite("ContractorPro", "zz11yy22", SECRET);
    expect(pro).toMatch(/^hgt1-p-k3x9q2ab-[0-9a-f]{32}$/);
    expect(await verifyTrialInvite(pro, SECRET)).toEqual({ tier: "Pro", id: "k3x9q2ab" });
    expect(await verifyTrialInvite(con, SECRET)).toEqual({ tier: "ContractorPro", id: "zz11yy22" });
  });

  it("refuses a changed plan, id or signature, another secret, and junk", async () => {
    const code = await makeTrialInvite("Pro", "k3x9q2ab", SECRET);
    const [, , id, sig] = code.split("-");
    expect(await verifyTrialInvite(`hgt1-c-${id}-${sig}`, SECRET)).toBeNull();
    expect(await verifyTrialInvite(`hgt1-p-k3x9q2ac-${sig}`, SECRET)).toBeNull();
    expect(await verifyTrialInvite(code.slice(0, -1) + (code.endsWith("0") ? "1" : "0"), SECRET)).toBeNull();
    expect(await verifyTrialInvite(code, "another-secret-at-least-32-characters")).toBeNull();
    for (const junk of ["", "hgt1", "hgt1-p--" + sig, "x".repeat(500), 42 as unknown as string]) {
      expect(await verifyTrialInvite(junk, SECRET)).toBeNull();
    }
  });

  it("never verifies with a missing or short secret", async () => {
    const code = await makeTrialInvite("Pro", "k3x9q2ab", SECRET);
    expect(await verifyTrialInvite(code, "")).toBeNull();
    expect(await verifyTrialInvite(code, "short")).toBeNull();
    await expect(makeTrialInvite("Pro", "k3x9q2ab", "short")).rejects.toThrow();
  });

  it("refuses ids that aren't 6 to 24 lowercase letters and digits", async () => {
    await expect(makeTrialInvite("Pro", "abc", SECRET)).rejects.toThrow();
    await expect(makeTrialInvite("Pro", "Has-Dash", SECRET)).rejects.toThrow();
  });

  it("parseTrialInvite reads the plan without the secret, and ignores case and spaces", () => {
    expect(parseTrialInvite(" HGT1-C-ZZ11YY22-" + "a".repeat(32) + " ")).toEqual({
      tier: "ContractorPro",
      id: "zz11yy22",
    });
    expect(parseTrialInvite("hgt1-x-zz11yy22-" + "a".repeat(32))).toBeNull();
    expect(parseTrialInvite(null)).toBeNull();
  });

  it("trialInviteLink puts the code on the app's /trial page", () => {
    expect(trialInviteLink("https://homegentic.app/", "hgt1-p-abcdef-" + "0".repeat(32))).toBe(
      "https://homegentic.app/trial?code=hgt1-p-abcdef-" + "0".repeat(32),
    );
  });
});
