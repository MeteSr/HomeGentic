import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative } from "node:path";
import { formatCents, formatCentsExact, formatDollars, formatIsoDate, relativeTime } from "@/utils/format";

describe("format", () => {
  it("formats whole dollars", () => {
    expect(formatDollars(1234.4)).toBe("$1,234");
    expect(formatDollars(0)).toBe("$0");
  });

  it("formats integer cents as whole dollars", () => {
    expect(formatCents(38_800_000)).toBe("$388,000");
    expect(formatCents(123_450)).toBe("$1,235");
  });

  it("formats integer cents with the cents shown", () => {
    expect(formatCentsExact(123_456)).toBe("$1,234.56");
    expect(formatCentsExact(2_000)).toBe("$20.00");
    expect(formatCentsExact(0)).toBe("$0.00");
  });

  it("formats YYYY-MM-DD without a timezone shift", () => {
    expect(formatIsoDate("2024-06-01")).toBe("Jun 1, 2024");
    expect(formatIsoDate("2026-12-31")).toBe("Dec 31, 2026");
    expect(formatIsoDate("")).toBe("");
  });
});

describe("relativeTime", () => {
  const now = Date.UTC(2026, 0, 31);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  it("counts minutes, hours, days, then months", () => {
    expect(relativeTime(now - 30_000, now)).toBe("Just now");
    expect(relativeTime(now - 5 * MIN, now)).toBe("5m ago");
    expect(relativeTime(now - 3 * HOUR, now)).toBe("3h ago");
    expect(relativeTime(now - 2 * DAY, now)).toBe("2d ago");
    expect(relativeTime(now - 65 * DAY, now)).toBe("2mo ago");
  });

  it("treats a time in the future as now", () => {
    expect(relativeTime(now + HOUR, now)).toBe("Just now");
  });
});

// Clean-code audit 2026-11-30: about 25 local money formatters grew back
// after utils/format.ts, with different rounding and locales.
describe("app code formats money with utils/format.ts", () => {
  const SRC = resolve(__dirname, "../..");
  const HAND_ROLLED = /("\$"\s*\+|`\$\$\{)\s*(Math\.round\()?\(?[\w.?]+(\s*\/\s*100)?\)?\)?\.(toLocaleString|toFixed)\(/;
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = resolve(dir, f);
      if (f === "__tests__") return [];
      if (statSync(p).isDirectory()) return files(p);
      return /\.(ts|tsx)$/.test(f) && !/\.(test\.tsx?|d\.ts)$/.test(f) ? [p] : [];
    });
  }

  it("has no hand-rolled dollar formatting", () => {
    const hits = files(SRC)
      .filter((f) => !f.endsWith("utils/format.ts"))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          .flatMap((line, i) => (HAND_ROLLED.test(line) ? [`${relative(SRC, f)}:${i + 1}`] : [])),
      );
    expect(hits, "use formatDollars / formatCents / formatCentsExact").toEqual([]);
  });
});
