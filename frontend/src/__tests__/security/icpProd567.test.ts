/**
 * TDD — PROD.5 / PROD.6 / PROD.7
 *
 * PROD.5  deploy.sh builds frontend and deploys the frontend canister
 * PROD.6  all backend canisters are plain moc 2 actors (every field persists) with no upgrade hooks
 * PROD.7  deploy.sh wires addAdmin for every canister that has the method
 *         (auth is excluded — its deployer is set atomically via --argument at install time)
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";

const ROOT = resolve(__dirname, "../../../../");

function read(rel: string): string {
  return readFileSync(resolve(ROOT, rel), "utf-8");
}

// ── PROD.5 — deploy.sh builds and deploys frontend canister ──────────────────

describe("PROD.5 — deploy.sh includes frontend build and deploy", () => {
  const deploy = () => read("scripts/deploy.sh");

  it("deploy.sh runs npm run build for the frontend", () => {
    // Must trigger a frontend build so dist/ + _headers exist before upload
    expect(deploy()).toMatch(/npm.*run.*build|npm.*build/);
  });

  it("deploy.sh deploys the frontend canister", () => {
    expect(deploy()).toMatch(/icp deploy frontend/);
  });

  it("frontend build step appears after the Motoko canisters loop", () => {
    const src = deploy();
    // The Motoko canister loop deploys from the CANISTERS array
    const canistersLoopIdx = src.indexOf('CANISTERS=(auth');
    const frontendBuildIdx = src.search(/npm.*run.*build|npm.*build/);
    expect(canistersLoopIdx).toBeGreaterThan(-1);
    expect(frontendBuildIdx).toBeGreaterThan(canistersLoopIdx);
  });

  it("frontend canister deploy step appears after the build step", () => {
    const src = deploy();
    const buildIdx   = src.search(/npm.*run.*build|npm.*build/);
    const deployIdx  = src.indexOf("icp deploy frontend");
    expect(buildIdx).toBeGreaterThan(-1);
    expect(deployIdx).toBeGreaterThan(buildIdx);
  });

  it("DEPLOYMENT.md documents the build-before-deploy ordering", () => {
    const docs = read("docs/DEPLOYMENT.md");
    // Must explain that npm run build must precede icp deploy frontend
    expect(docs).toMatch(/npm run build/);
    expect(docs).toMatch(/icp deploy frontend/);
  });
});

// ── PROD.6 — all canisters are moc 2 actors with no upgrade hooks ─────────────

describe("PROD.6 — all backend canisters are moc 2 actors with no upgrade hooks", () => {
  // On moc 2 every actor field is stable unless `transient` (the `persistent`
  // keyword is redundant, motoko-commandments 2), and stable state comes from
  // the migration chain, so no `preupgrade`/`postupgrade` hook is needed.

  const backendDirs = readdirSync(resolve(ROOT, "backend")).filter((d) => {
    try {
      readFileSync(resolve(ROOT, "backend", d, "main.mo"), "utf-8");
      return true;
    } catch {
      return false;
    }
  });

  it("has at least 15 canisters to check", () => {
    expect(backendDirs.length).toBeGreaterThanOrEqual(15);
  });

  for (const dir of backendDirs) {
    it(`backend/${dir}/main.mo is a plain actor with no upgrade hooks`, () => {
      const src = readFileSync(resolve(ROOT, "backend", dir, "main.mo"), "utf-8");
      expect(src).toMatch(/^actor/m);
      expect(src).not.toMatch(/system\s+func\s+(pre|post)upgrade/);
    });
  }

  it("no canister imports mo:base/HashMap (heap-allocated, would need preupgrade)", () => {
    for (const dir of backendDirs) {
      const src = readFileSync(resolve(ROOT, "backend", dir, "main.mo"), "utf-8");
      // mo:base/HashMap is the old heap-allocated HashMap that loses state on upgrade
      // mo:core/Map is a stable B-tree — safe without preupgrade
      expect(
        src,
        `backend/${dir}/main.mo must not import mo:base/HashMap`
      ).not.toMatch(/import.*HashMap.*mo:base\/HashMap|mo:base\/HashMap/);
    }
  });
});

// ── PROD.7 — deploy.sh wires addAdmin for all canisters that have it ──────────

describe("PROD.7 — deploy.sh calls addAdmin for each non-payment canister", () => {
  // payment intentionally has no admin list (comment: "protect at the deployment layer").
  // ai_proxy is already wired in the existing AI Proxy section.
  // All others must have addAdmin called so the deployer owns them from the first block.

  // auth is intentionally excluded: its deployer principal is set atomically via
  // `dfx canister install auth --argument "(principal \"...\")"`  at install time,
  // so no post-deploy addAdmin call is needed or safe (#144).
  const CANISTERS_WITH_ADMIN = [
    "property", "job", "contractor", "quote",
    "photo", "report", "maintenance", "market", "sensor",
    "listing", "recurring", "monitoring",
  ];

  const deploy = () => read("scripts/deploy.sh");

  for (const canister of CANISTERS_WITH_ADMIN) {
    it(`deploy.sh calls addAdmin for ${canister}`, () => {
      // Accept any of three wiring patterns:
      //   1. Literal call: dfx canister call <canister> addAdmin ...
      //   2. ADMIN_CANISTERS array loop: ADMIN_CANISTERS=( ... canister ... )
      //   3. Nonce-bootstrap loop (H-20): `for canister in property job photo` +
      //      setBootstrapNonce — used for canisters with nonce-gated addAdmin signature.
      const src = deploy();
      const hasDirectCall = src.includes(`${canister} addAdmin`) ||
                            src.includes(`"${canister}" addAdmin`);
      const hasInArray    = src.match(
        new RegExp(`ADMIN_CANISTERS=\\([^)]*\\b${canister}\\b`)
      ) !== null;
      // H-20 bootstrap loop: `for canister in property job photo; do ... setBootstrapNonce`
      const hasNonceLoop  = src.includes("setBootstrapNonce") &&
                            src.match(
                              new RegExp(`for canister in[^\\n]*\\b${canister}\\b`)
                            ) !== null;
      expect(
        hasDirectCall || hasInArray || hasNonceLoop,
        `deploy.sh must call addAdmin for ${canister}`
      ).toBe(true);
    });
  }

  it("deploy.sh does NOT call addAdmin for auth (auth uses --argument constructor bootstrap instead)", () => {
    // auth gets its deployer via `dfx canister install auth --argument "(principal \"...\")"`.
    // Calling addAdmin after the fact would re-open the bootstrap race we closed in #144.
    expect(deploy()).not.toMatch(/canister call auth addAdmin/);
  });

  it("deploy.sh installs auth with --argument passing the deployer principal", () => {
    const src = deploy();
    // Must pass the deployer principal as a Candid argument so the actor class
    // constructor receives it atomically — closing the bootstrap race (#144).
    // auth shares the guarded install loop, so its argument is set per-canister.
    expect(src).toMatch(/if \[ "\$canister" = "auth" \]; then\s+INSTALL_ARGS=\(--args "\(principal/);
    expect(src).toMatch(/icp canister install "\$canister" \$\{INSTALL_ARGS/);
  });

  it("deploy.sh does NOT call addAdmin for payment (payment uses initAdmins instead)", () => {
    // payment uses a one-time initAdmins bootstrap, not the addAdmin pattern
    const src = deploy();
    // Should not appear as "payment addAdmin" — the method doesn't exist on payment
    expect(src).not.toMatch(/canister call payment addAdmin/);
  });

  it("deploy.sh calls initAdmins for payment canister", () => {
    // payment.initAdmins must be called so grantSubscription (and other admin-only
    // methods) work during tests — job / quote / photo tests all call grantSubscription.
    // H-20: payment/agent/fee are now nonce-gated and wired via a
    // `for canister in payment agent fee; do ... initAdmins` loop rather than a
    // literal "payment initAdmins" call, so accept either form.
    const src = deploy();
    const hasDirectCall = /canister call payment initAdmins/.test(src);
    const hasNonceLoop  = src.includes("setBootstrapNonce") &&
                          /for canister in[^\n]*\bpayment\b[^\n]*(\n[^\n]*)*?initAdmins/.test(src);
    expect(hasDirectCall || hasNonceLoop).toBe(true);
  });
});

// ── PROD.8 — Tiers are read live from payment (#139) ────────────────────────

describe("PROD.8 — property/quote/photo/bills read the caller's tier live from payment", () => {
  // payment is the single source of truth for subscription tiers. Each canister
  // that enforces a tier limit cross-calls payment.getTierForPrincipal() — there
  // is no local tier cache to drift out of step (#139).

  const deploy = () => read("scripts/deploy.sh");

  for (const canister of ["property", "quote", "photo", "bills"]) {
    it(`${canister}/main.mo reads the tier via getTierForPrincipal and keeps no local tier cache`, () => {
      const src = read(`backend/${canister}/main.mo`);
      expect(src).toContain("getTierForPrincipal(");
      expect(src).not.toMatch(/tierGrants/);
      expect(src).not.toMatch(/func setTier\(/);
    });

    it(`deploy.sh wires the payment canister ID into ${canister}`, () => {
      expect(deploy()).toMatch(new RegExp(`${canister}\\s+setPaymentCanisterId`));
    });
  }

  it("payment/main.mo no longer pushes tiers to other canisters", () => {
    const src = read("backend/payment/main.mo");
    expect(src).not.toContain("propagateTier");
    expect(src).not.toContain("setTierCanisterIds");
    expect(deploy()).not.toContain("setTierCanisterIds");
  });
});

// ── SEC.2 — updateCallLimits is stable (survives upgrades, prevents reset-to-bypass attack) ──

describe("SEC.2 — updateCallLimits declared as stable let in every canister", () => {
  // In a `persistent actor`, all `let`/`var` declarations are implicitly stable.
  // updateCallLimits must NOT be `transient` so that a forced canister upgrade
  // cannot be used to reset rate-limit windows and bypass cycle-drain protection.
  // The map is keyed by Principal+method and bounded by active callers — unbounded
  // growth is not a concern in practice.
  // `private let` (stable) is the correct declaration; `transient let` is forbidden.

  const backendDirs = readdirSync(resolve(ROOT, "backend")).filter((d) => {
    try {
      readFileSync(resolve(ROOT, "backend", d, "main.mo"), "utf-8");
      return true;
    } catch {
      return false;
    }
  });

  it("every canister that declares updateCallLimits uses stable 'private let' (not transient)", () => {
    for (const dir of backendDirs) {
      const src = readFileSync(resolve(ROOT, "backend", dir, "main.mo"), "utf-8");
      if (!src.includes("updateCallLimits")) continue;
      expect(
        src,
        `backend/${dir}/main.mo: updateCallLimits must be stable 'private let' — not transient`
      ).not.toMatch(/transient\s+(?:let|var)\s+updateCallLimits/);
    }
  });

  it("every canister that declares updateCallLimits uses 'let' not 'var' (Map is mutated in-place)", () => {
    for (const dir of backendDirs) {
      const src = readFileSync(resolve(ROOT, "backend", dir, "main.mo"), "utf-8");
      if (!src.includes("updateCallLimits")) continue;
      expect(
        src,
        `backend/${dir}/main.mo: updateCallLimits must be declared with 'let', not 'var'`
      ).toMatch(/private\s+let\s+updateCallLimits/);
    }
  });
});

// ── SEC.1 — anonymous principal rejected in all canisters with update functions ─

describe("SEC.1 — Principal.isAnonymous guard in every update-capable canister", () => {
  // The anonymous principal (2vxsx-fae) is not authenticated.
  // Every canister that accepts update calls must reject it before doing any work.
  // The guard lives in requireActive(caller) so it covers all update entry points.
  // payment.subscribe() is the only canister that guards inline (no requireActive);
  // it must also have the check.
  //
  // Per canister-security skill: isAnonymous rejection is mandatory, not advisory.

  const backendDirs = readdirSync(resolve(ROOT, "backend")).filter((d) => {
    try {
      readFileSync(resolve(ROOT, "backend", d, "main.mo"), "utf-8");
      return true;
    } catch {
      return false;
    }
  });

  // Canisters that have public shared update functions and must guard against anonymous.
  // ai_proxy is excluded — it only accepts calls from other canisters (principal-checked
  // via trusted-canister list, not open to end-user principals).
  const CANISTERS_WITH_UPDATE_FUNCS = [
    "auth", "property", "job", "contractor", "quote", "payment",
    "photo", "report", "market", "maintenance", "sensor",
    "monitoring", "listing", "recurring", "bills",
  ];

  for (const canister of CANISTERS_WITH_UPDATE_FUNCS) {
    it(`backend/${canister}/main.mo rejects the anonymous principal`, () => {
      const src = readFileSync(resolve(ROOT, "backend", canister, "main.mo"), "utf-8");
      expect(
        src,
        `backend/${canister}/main.mo must call Principal.isAnonymous`
      ).toMatch(/Principal\.isAnonymous\(|\.isAnonymous\(\)/);
    });
  }

  it("every canister that has a requireActive(caller) guard includes isAnonymous check", () => {
    for (const dir of backendDirs) {
      const src = readFileSync(resolve(ROOT, "backend", dir, "main.mo"), "utf-8");
      // If a canister has requireActive(caller : Principal), the isAnonymous guard
      // must appear inside that function (not just at individual call sites).
      if (/requireActive\(caller\s*:\s*Principal\)/.test(src)) {
        expect(
          src,
          `backend/${dir}/main.mo: requireActive has caller param but no isAnonymous check`
        ).toMatch(/Principal\.isAnonymous\(|\.isAnonymous\(\)/);
      }
    }
  });
});

// ── H-20 — bootstrap-nonce guard on every admin-bearing canister ──────────────

describe("H-20 — every canister with an admin bootstrap requires a nonce", () => {
  // Without a nonce, the FIRST call to addAdmin()/initAdmins() always wins
  // regardless of caller — anyone racing the deploy (before this script's own
  // bootstrap call lands) can self-appoint as admin and lock out the real
  // deployer. property/job/photo were fixed first; this list is every other
  // canister that has its own admin list and was fixed alongside them.
  // auth is excluded — its admin is seeded atomically via a constructor
  // argument at install time, so there's no bootstrap window to guard.
  const NONCE_GATED_CANISTERS = [
    "property", "job", "photo",
    "contractor", "quote", "report", "maintenance", "market", "sensor",
    "listing", "recurring", "bills", "monitoring", "audit", "referrals",
    "ai_proxy", "payment", "agent", "fee",
  ];

  for (const canister of NONCE_GATED_CANISTERS) {
    it(`backend/${canister}/main.mo declares a bootstrapNonce guard`, () => {
      const src = read(`backend/${canister}/main.mo`);
      expect(
        src,
        `backend/${canister}/main.mo must declare a bootstrapNonce state var`
      ).toMatch(/bootstrapNonce\s*:\s*\?Text/);
      expect(
        src,
        `backend/${canister}/main.mo must expose setBootstrapNonce()`
      ).toMatch(/func\s+setBootstrapNonce\s*\(/);
    });

    it(`backend/${canister}/main.mo's addAdmin/initAdmins consumes the nonce before the first grant`, () => {
      const src = read(`backend/${canister}/main.mo`);
      // The bootstrap branch must check the nonce and consume it (set to null)
      // rather than granting admin on an unconditioned first call.
      expect(
        src,
        `backend/${canister}/main.mo must compare the caller-supplied nonce against bootstrapNonce`
      ).toMatch(/if\s*\(nonce\s*!=\s*n\)|nonce\s*==\s*n|Admin\.(?:authorizeAdd|nonceMatches)\([^;]{0,80}?bootstrapNonce,\s*nonce\)/);
      expect(
        src,
        `backend/${canister}/main.mo must consume the nonce (set bootstrapNonce := null) after use`
      ).toMatch(/bootstrapNonce\s*:=\s*null/);
    });
  }
});

// ── SEC.3 — inspect_message cycle-drain mitigation (advisory) ─────────────────

describe("SEC.3 — inspect_message cycle-drain mitigation (advisory)", () => {
  // `system func inspect_message()` lets a canister reject ingress messages
  // before execution, saving cycles on obviously-invalid calls.
  // Per canister-security skill: this is a cycle-saving optimisation, NOT a
  // security boundary (it can be bypassed via inter-canister calls).
  // High-value targets: auth (public registration), photo (large payloads),
  // sensor (high-frequency IoT ingestion).
  //
  const backendDirs = readdirSync(resolve(ROOT, "backend")).filter((d) => {
    try {
      readFileSync(resolve(ROOT, "backend", d, "main.mo"), "utf-8");
      return true;
    } catch {
      return false;
    }
  });

  const readCanister = (name: string) =>
    readFileSync(resolve(ROOT, "backend", name, "main.mo"), "utf-8");

  it("backend/auth/main.mo implements inspect to reject anonymous/empty-payload calls", () => {
    const src = readCanister("auth");
    expect(src).toMatch(/system\s+func\s+inspect/);
    expect(src).toMatch(/Inspect\.accept\(caller, arg,/);
  });

  it("backend/photo/main.mo implements inspect to reject anonymous/empty-payload calls", () => {
    const src = readCanister("photo");
    expect(src).toMatch(/system\s+func\s+inspect/);
    expect(src).toMatch(/Inspect\.accept\(caller, arg,/);
  });

  it("backend/sensor/main.mo implements inspect to reject anonymous/empty-payload calls", () => {
    const src = readCanister("sensor");
    expect(src).toMatch(/system\s+func\s+inspect/);
    expect(src).toMatch(/Inspect\.accept\(caller, arg,/);
  });

  it("the shared Inspect.accept refuses anonymous, empty and oversized calls (CD-5)", () => {
    const src = readFileSync(resolve(ROOT, "backend", "shared", "Inspect.mo"), "utf-8");
    expect(src).toMatch(/not caller\.isAnonymous\(\) and arg\.size\(\) > 0 and arg\.size\(\) <= maxBytes/);
  });

  it("advisory — count of canisters with inspect (track adoption progress)", () => {
    const withInspect = backendDirs.filter((d) => {
      const src = readFileSync(resolve(ROOT, "backend", d, "main.mo"), "utf-8");
      return /system\s+func\s+inspect/.test(src);
    });
    // Every canister has one since CD-5 (2026-11-01).
    expect(withInspect.length).toBe(backendDirs.length);
  });
});
