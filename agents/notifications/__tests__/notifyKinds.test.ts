/**
 * @jest-environment node
 */
// C-4 (security audit 2026-11-30): the quote canister names its outbox kinds
// once, in backend/shared/NotifyKinds.mo. Every kind there must be one this
// relay sends, so a typo on either side can't silently drop a notification.
import { readFileSync } from "fs";
import { join } from "path";
import { EMAIL_GROUPS, PUSH_KINDS } from "../channels";

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const kinds = [...read("backend/shared/NotifyKinds.mo").matchAll(/public let \w+\s*=\s*"([a-z_]+)";/g)].map(
  (m) => m[1],
);
const sent = new Set<string>([...PUSH_KINDS, ...Object.values(EMAIL_GROUPS).flat()]);

describe("NK.1 quote's notification kinds", () => {
  it("are read from NotifyKinds.mo", () => {
    expect(kinds.length).toBeGreaterThanOrEqual(10);
  });

  it.each(kinds)("%s is pushed or emailed by the relay", (kind) => {
    expect(sent.has(kind)).toBe(true);
  });

  it("quote/main.mo names kinds only through NotifyKinds", () => {
    expect(read("backend/quote/main.mo")).not.toMatch(/notify\w*\(\s*"/);
  });
});
