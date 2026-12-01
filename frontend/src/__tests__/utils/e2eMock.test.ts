/**
 * e2eMock (utils/e2eMock.ts): the one way app code reads the test data
 * Playwright injects as window.__e2e_<key>. Only dev builds read it, so a
 * production page ignores anything set on window (clean-code audit
 * 2026-11-30: 190 hand-written reads, most of them ungated).
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative } from "node:path";
import { e2eMock, hasE2eMock, setE2eMock, e2eStore } from "@/utils/e2eMock";

const w = window as unknown as Record<string, unknown>;

afterEach(() => {
  delete w.__e2e_widgets;
  vi.unstubAllEnvs();
});

describe("e2eMock", () => {
  it("returns what the test injected", () => {
    w.__e2e_widgets = [1, 2];
    expect(e2eMock<number[]>("widgets")).toEqual([1, 2]);
  });

  it("is undefined when nothing was injected", () => {
    expect(e2eMock("widgets")).toBeUndefined();
  });

  it("ignores injected data outside dev builds", () => {
    w.__e2e_widgets = [1, 2];
    vi.stubEnv("DEV", false);
    expect(e2eMock("widgets")).toBeUndefined();
  });
});

describe("hasE2eMock", () => {
  it("is true for injected data, null included, and false otherwise", () => {
    expect(hasE2eMock("widgets")).toBe(false);
    w.__e2e_widgets = null;
    expect(hasE2eMock("widgets")).toBe(true);
    vi.stubEnv("DEV", false);
    expect(hasE2eMock("widgets")).toBe(false);
  });
});

describe("setE2eMock / e2eStore", () => {
  it("setE2eMock writes what e2eMock reads", () => {
    setE2eMock("widgets", { a: 1 });
    expect(e2eMock("widgets")).toEqual({ a: 1 });
  });

  it("e2eStore creates the store once and returns the same object", () => {
    const s = e2eStore<Record<string, number>>("widgets", () => ({}));
    s.x = 1;
    expect(e2eStore<Record<string, number>>("widgets", () => ({}))).toEqual({ x: 1 });
  });
});

describe("app code", () => {
  const SRC = resolve(__dirname, "../..");
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = resolve(dir, f);
      if (f === "__tests__") return [];
      if (statSync(p).isDirectory()) return files(p);
      return /\.(ts|tsx)$/.test(f) && !/\.(test\.tsx?|d\.ts)$/.test(f) ? [p] : [];
    });
  }

  it("reads window.__e2e_* only through utils/e2eMock.ts", () => {
    const hits = files(SRC)
      .filter((f) => !f.endsWith("utils/e2eMock.ts"))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          .flatMap((line, i) => {
            const code = line.replace(/\/\/.*$/, "").trim();
            if (code.startsWith("*") || code.startsWith("/*")) return [];
            return /__e2e_/.test(code) ? [`${relative(SRC, f)}:${i + 1}`] : [];
          }),
      );
    expect(hits).toEqual([]);
  });
});
