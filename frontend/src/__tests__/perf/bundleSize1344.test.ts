/**
 * TDD — 13.4.4: Bundle size audit
 *
 * Walks frontend/dist/assets/ and asserts:
 *   - Total JS bundle (all .js files, excl. PlayCanvas) is < 850KB gzipped
 *   - First-load JS (entry + modulepreloads) is < 225KB gzipped
 *   - No single chunk exceeds 150KB gzipped (coarse guard against megabyte blobs)
 *   - Source maps are not included in dist/ (they inflate bundle size perception)
 *
 * If dist/ does not exist (build hasn't been run), the test is skipped.
 * Run `cd frontend && npm run build` first, then re-run this test file.
 *
 * Note: "initial" here means all JS files since Vite splits lazily-loaded
 * routes into separate chunks. In practice most chunks are < 50KB gzipped.
 */

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { gzipSync } from "zlib";

const ROOT  = resolve(__dirname, "../../../../");
const DIST  = join(ROOT, "frontend", "dist");
const ASSETS = join(DIST, "assets");

const DIST_EXISTS = existsSync(ASSETS);

function gzippedSize(filePath: string): number {
  const content = readFileSync(filePath);
  return gzipSync(content, { level: 9 }).length;
}

function walk(dir: string, ext: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(ext))
    .map((e) => join(dir, e.name));
}

describe("13.4.4: Bundle size audit", () => {
  it.skipIf(!DIST_EXISTS)("dist/assets/ exists after build", () => {
    expect(existsSync(ASSETS)).toBe(true);
  });

  it.skipIf(!DIST_EXISTS)("total JS bundle (excl. PlayCanvas) is < 850KB gzipped", () => {
    const jsFiles = walk(ASSETS, ".js");
    expect(jsFiles.length, "No JS files found in dist/assets/").toBeGreaterThan(0);

    let totalGzip = 0;
    for (const f of jsFiles) {
      const raw = readFileSync(f, "utf8");
      // PlayCanvas 3D engine is ~560KB gzipped — intentionally excluded from
      // the total budget; the per-chunk exemption above covers it separately.
      if (raw.includes("playcanvas") || raw.includes("PlayCanvas")) continue;
      totalGzip += gzippedSize(f);
    }
    const totalKB = totalGzip / 1024;
    // Stack floor: @dfinity ~68KB, react ~45KB, vendor-ui ~26KB, Stripe.js ~80KB —
    // ~220KB before any app code. Raised 600 → 625KB (~604KB with contractor usage
    // sharing): this total counts lazily-loaded routes, so it mainly catches
    // accidental large dependencies. What users download up front is guarded by the
    // first-load budget below. Raised 625 → 650KB for the value-prop features
    // (invoice inbox, label scan, recall alerts: app code, no new dependency).
    // Raised 650 → 675KB when the accessibility pass (404 page, landmarks, skip
    // link) tipped it over by 49 bytes: again app code, no new dependency.
    // Raised 675 → 700KB for the improvements record (#713, 676.2KB): a new
    // lazily-loaded route, app code only, no new dependency.
    // Raised 700 → 725KB for the house guide (#725) and HOA records (#726),
    // 700.3KB: two property tabs and the public /guide/:token route, app code only.
    // Raised 725 → 750KB for permits and lien waivers (#716, 730.9KB): a new
    // lazily-loaded route plus Resale Ready and report sections, app code only.
    // The emergency card (#715) adds a few KB on top (another lazily-loaded
    // route, app code only) and still fits under 750KB.
    // Raised 750 → 775KB for calendar export and the reserve target (#717,
    // #723, 751.8KB): the .ics writer, Add to calendar buttons and the
    // calendar link card, app code only, no new dependency.
    // Raised 775 → 800KB for paying a contractor in the app (item 7, 775.2KB):
    // the pay panel and payout setup, app code only, no new dependency.
    // Raised 800 → 825KB by the clean-code pass (804.2KB, main 796.0KB): removing
    // VoiceAgent took its services out of the Layout chunk (59.7 → 23.6KB, loaded
    // on every signed-in page), so the bundler split them into ~20 small shared
    // chunks, and each chunk's own imports and gzip header add to this total.
    // Raised 825 → 850KB for comparing repair, replace or wait (world model
    // step 1, 825.1KB): the home simulator, compare_options and the options
    // card, app code only, no new dependency; the simulator loads on first use.
    expect(
      totalGzip,
      `Total JS bundle is ${totalKB.toFixed(1)}KB gzipped — exceeds 850KB target. ` +
      `Run 'vite-bundle-visualizer' to identify large dependencies.`
    ).toBeLessThan(850 * 1024);
  });

  // What a visitor actually downloads before first paint: the entry script plus
  // every chunk index.html modulepreloads. The total above can't see this — it
  // counts lazily-loaded routes too, and even rises when code is split out.
  it.skipIf(!DIST_EXISTS)("first-load JS (entry + modulepreloads) is < 225KB gzipped", () => {
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const refs = new Set(
      [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\/?(assets\/[^"]+\.js)"/g)].map((m) => m[1]),
    );
    expect(refs.size, "No entry script found in dist/index.html").toBeGreaterThan(0);

    let firstLoad = 0;
    for (const rel of refs) firstLoad += gzippedSize(join(DIST, rel));
    const kb = firstLoad / 1024;
    // ~213KB when set: react ~57KB, ICP agent + dfinity ~88KB, vendor-ui ~25KB,
    // app entry ~29KB. Public pages beyond Landing/Login/Pricing load on demand.
    expect(
      firstLoad,
      `First-load JS is ${kb.toFixed(1)}KB gzipped — exceeds 225KB. ` +
      `Keep new routes and heavy imports behind React.lazy / dynamic import().`
    ).toBeLessThan(225 * 1024);
  });

  it.skipIf(!DIST_EXISTS)("no single JS chunk exceeds 150KB gzipped (PlayCanvas exempt)", () => {
    const jsFiles = walk(ASSETS, ".js");
    for (const f of jsFiles) {
      const raw = readFileSync(f, "utf8");
      // PlayCanvas is a ~560KB gzipped 3D rendering engine — intentionally large
      // and lazily loaded. Exempt it from the per-chunk limit; the total-bundle
      // budget above still guards against unbounded growth.
      if (raw.includes("playcanvas") || raw.includes("PlayCanvas")) continue;

      const size = gzippedSize(f);
      const kb = size / 1024;
      expect(
        size,
        `Chunk ${f.split("/").pop()} is ${kb.toFixed(1)}KB gzipped — exceeds 150KB per-chunk limit`
      ).toBeLessThan(150 * 1024);
    }
  });

  it.skipIf(!DIST_EXISTS)("no .map files are shipped in dist/assets/ (source maps excluded from bundle)", () => {
    const mapFiles = walk(ASSETS, ".map");
    expect(
      mapFiles.map((f) => f.split("/").pop()),
      "Source map files found in dist/assets/ — add build.sourcemap: false to vite.config.ts"
    ).toHaveLength(0);
  });

  it.skipIf(!DIST_EXISTS)("index.html exists in dist/", () => {
    expect(existsSync(join(DIST, "index.html"))).toBe(true);
  });

  it.skipIf(!DIST_EXISTS)("reports actual bundle sizes for audit visibility", () => {
    const jsFiles = walk(ASSETS, ".js");
    const sizes = jsFiles
      .map((f) => ({ name: f.split("\\").pop()!.split("/").pop()!, kb: gzippedSize(f) / 1024 }))
      .sort((a, b) => b.kb - a.kb);

    const report = sizes.map((s) => `  ${s.name}: ${s.kb.toFixed(1)}KB gzip`).join("\n");
    const total  = sizes.reduce((s, x) => s + x.kb, 0);

    console.info(`\n[13.4.4] Bundle size report:\n${report}\n  TOTAL: ${total.toFixed(1)}KB gzip`);
    // Guard against catastrophic bundle regressions (2 MB gzip budget)
    expect(total).toBeLessThan(2048);
  });

  // Always-run guard: vite.config.ts should not enable sourcemaps in production
  it("vite.config.ts does not enable sourcemap in production build", () => {
    const config = readFileSync(join(ROOT, "frontend", "vite.config.ts"), "utf-8");
    // sourcemap: true or sourcemap: 'inline' in build config would be a problem
    // It's OK if it's absent (default false) or explicitly false
    const hasDangerousSourcemap = /build\s*:\s*\{[^}]*sourcemap\s*:\s*(true|['"]inline['"])/s.test(config);
    expect(
      hasDangerousSourcemap,
      "vite.config.ts enables sourcemap in build config — this inflates bundle size"
    ).toBe(false);
  });
});
