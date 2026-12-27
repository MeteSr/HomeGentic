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
  INVITE_DAYS,
  makeTrialInvite,
  parseTrialInvite,
  trialInviteExpired,
  verifyTrialInvite,
  trialInviteLink,
} from "@homegentic/shared/trialInvite";

const SECRET = "test-secret-at-least-32-characters-long";

describe("trial invite codes", () => {
  it("the trial is 90 days", () => {
    expect(TRIAL_DAYS).toBe(90);
  });

  it("a code made with the secret verifies, and names its plan", async () => {
    const pro = await makeTrialInvite("Pro", "k3x9q2ab", SECRET, "2027-02-28");
    const con = await makeTrialInvite("ContractorPro", "zz11yy22", SECRET, "2027-03-01");
    expect(pro).toMatch(/^hgt2-p-k3x9q2ab-20270228-[0-9a-f]{32}$/);
    expect(await verifyTrialInvite(pro, SECRET)).toEqual({ tier: "Pro", id: "k3x9q2ab", expiresOn: "2027-02-28" });
    expect(await verifyTrialInvite(con, SECRET)).toEqual({
      tier: "ContractorPro",
      id: "zz11yy22",
      expiresOn: "2027-03-01",
    });
  });

  it("refuses a changed plan, id or signature, another secret, and junk", async () => {
    const code = await makeTrialInvite("Pro", "k3x9q2ab", SECRET, "2027-02-28");
    const [, , id, day, sig] = code.split("-");
    expect(await verifyTrialInvite(`hgt2-c-${id}-${day}-${sig}`, SECRET)).toBeNull();
    expect(await verifyTrialInvite(`hgt2-p-k3x9q2ac-${day}-${sig}`, SECRET)).toBeNull();
    // A later expiry date breaks the signature too.
    expect(await verifyTrialInvite(`hgt2-p-${id}-20271231-${sig}`, SECRET)).toBeNull();
    expect(await verifyTrialInvite(code.slice(0, -1) + (code.endsWith("0") ? "1" : "0"), SECRET)).toBeNull();
    expect(await verifyTrialInvite(code, "another-secret-at-least-32-characters")).toBeNull();
    for (const junk of ["", "hgt2", "hgt2-p--" + sig, "hgt2-p-k3x9q2ab-20271340-" + sig, "x".repeat(500), 42 as unknown as string]) {
      expect(await verifyTrialInvite(junk, SECRET)).toBeNull();
    }
  });

  it("codes from before expiry dates (hgt1) are no longer accepted", async () => {
    expect(parseTrialInvite("hgt1-p-k3x9q2ab-" + "a".repeat(32))).toBeNull();
  });

  it("a code lasts 30 days by default, and is usable through its last day (UTC)", async () => {
    expect(INVITE_DAYS).toBe(30);
    const now = Date.UTC(2027, 0, 10, 15);
    const code = await makeTrialInvite("Pro", "k3x9q2ab", SECRET, undefined, now);
    const invite = (await verifyTrialInvite(code, SECRET))!;
    expect(invite.expiresOn).toBe("2027-02-09");
    expect(trialInviteExpired(invite, Date.UTC(2027, 1, 9, 23, 59))).toBe(false);
    expect(trialInviteExpired(invite, Date.UTC(2027, 1, 10, 0, 0))).toBe(true);
  });

  it("refuses an expiry that isn't a real date or is already past", async () => {
    await expect(makeTrialInvite("Pro", "k3x9q2ab", SECRET, "2027-02-30")).rejects.toThrow();
    await expect(makeTrialInvite("Pro", "k3x9q2ab", SECRET, "2020-01-01")).rejects.toThrow();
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
    expect(parseTrialInvite(" HGT2-C-ZZ11YY22-20270301-" + "a".repeat(32) + " ")).toEqual({
      tier: "ContractorPro",
      id: "zz11yy22",
      expiresOn: "2027-03-01",
    });
    expect(parseTrialInvite("hgt2-x-zz11yy22-20270301-" + "a".repeat(32))).toBeNull();
    expect(parseTrialInvite(null)).toBeNull();
  });

  it("trialInviteLink puts the code on the app's /trial page", () => {
    expect(trialInviteLink("https://homegentic.app/", "hgt2-p-abcdef-20270301-" + "0".repeat(32))).toBe(
      "https://homegentic.app/trial?code=hgt2-p-abcdef-20270301-" + "0".repeat(32),
    );
  });
});
