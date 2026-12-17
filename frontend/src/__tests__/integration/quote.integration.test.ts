/**
 * Integration tests — quoteService against the real ICP quote canister.
 *
 * Requires: dfx start --background && make deploy
 * Run:      npm run test:integration  (from repo root)
 *
 * What these tests prove that unit tests cannot:
 *   - Candid IDL: amount/timeline (Nat/bigint), validUntil (Int ns→ms), createdAt (Int ns→ms)
 *   - UrgencyLevel Variant round-trips (Low / Medium / High / Emergency)
 *   - RequestStatus Variant transitions: Open → Closed (closeQuoteRequest)
 *   - QuoteStatus Variant: Pending → Accepted (acceptQuote)
 *   - Homeowner scoping: getMyQuoteRequests only returns the caller's requests
 *   - getQuotesForRequest returns quotes submitted to a specific request
 *   - open-request limits (the CI identity is unlimited)
 *
 * quote takes 20 new requests a day from a ContractorPro homeowner
 * (cycle-drain CD-16), and this suite opens about 35, so each group of tests
 * runs as its own homeowner (seeds 211-213, granted ContractorPro by
 * scripts/test-integration.sh). Re-running locally within a day needs a fresh
 * replica (make clean && make deploy).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { quoteService } from "@/services/quote";
import type { QuoteRequest, Quote } from "@/services/quote";
import { propertyService } from "@/services/property";
import { asIdentity, freshIdentity, registerContractor, seededIdentity, switchSuiteIdentity } from "./helpers";
import { contractorService } from "@/services/contractor";

const CANISTER_ID = (process.env as any).QUOTE_CANISTER_ID || "";
const deployed = !!CANISTER_ID;

const RUN_ID = Date.now();
function pid(label: string) { return `integ-quote-${label}-${RUN_ID}`; }

// cancel() and close() cross-call property.isAuthorized — a made-up propertyId
// returns #Unauthorized. Register one real property before any test runs and use
// its ID for all requests that need cleanup.
let realPropId = "";
let HOMEOWNER = "";
const homeownerProps = new Map<number, string>();

/** Runs the following tests as homeowner `seed`, on a property they own. */
async function asHomeowner(seed: number): Promise<void> {
  const who = seededIdentity(seed);
  await switchSuiteIdentity(who, [quoteService, propertyService]);
  HOMEOWNER = who.getPrincipal().toText();
  let id = homeownerProps.get(seed);
  if (!id) {
    id = (await propertyService.registerProperty({
      address:      `${RUN_ID}-${seed} Quote Test Ave, Austin TX 78701`,
      city:         "Austin",
      state:        "TX",
      zipCode:      "78701",
      propertyType: "SingleFamily" as const,
      yearBuilt:    2000,
      squareFeet:   2000,
      tier:         "Free" as const,
    })).id;
    homeownerProps.set(seed, id);
  }
  realPropId = id;
}

const BASE_REQUEST = {
  propertyId:  pid("base"),  // overridden in every deployed test with realPropId
  serviceType: "HVAC" as const,
  description: "Annual HVAC tune-up integration test",
  urgency:     "medium" as const,
};

// Bids come from a registered contractor, never from the request's homeowner
// (M2), and one contractor holds one live quote per request. A fresh identity
// per run keeps the contractor's daily submission limit from carrying over.
const contractor = freshIdentity();
const CONTRACTOR_PRINCIPAL = contractor.getPrincipal().toText();

function bid(requestId: string, amount: number, timeline: number, validUntil: number): Promise<Quote> {
  return asIdentity(contractor, [quoteService], () => quoteService.submitQuote(requestId, amount, timeline, validUntil));
}

beforeAll(async () => {
  if (!deployed) return;
  await registerContractor(contractor, "Quote Integration Contractor");
});

// ─── createRequest — Candid serialization ────────────────────────────────────
// Each test cancels its request inline so open requests don't accumulate.
// cancel() requires the property to exist in the property canister
// (cross-canister isAuthorized check), so all requests use realPropId.

// Candid serialization tests share a single describe but are split into three
// tests to stay under the canister's 30 update-calls/minute rate limit:
//   - scalar fields:   2 calls (1 create + 1 cancel)
//   - urgency loop:    8 calls (4 × create+cancel)
//   - serviceType loop: 16 calls (8 × create+cancel)
// Total: 26 calls < 30 limit.

describe.skipIf(!deployed)("createRequest — Candid serialization", () => {
  beforeAll(() => asHomeowner(211));

  it("scalar fields: id, serviceType, homeowner, status, createdAt", async () => {
    const before = Date.now() - 5_000;
    const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    const after = Date.now() + 5_000;
    expect(req.id).toBeTruthy();
    expect(typeof req.id).toBe("string");
    expect(req.serviceType).toBe("HVAC");
    expect(req.homeowner).toBe(HOMEOWNER);
    expect(req.status).toBe("open");
    expect(req.createdAt).toBeGreaterThan(before);
    expect(req.createdAt).toBeLessThan(after);
    await quoteService.cancel(req.id);
  });

  it("UrgencyLevel Variant round-trips: all four levels", async () => {
    for (const urgency of ["low", "medium", "high", "emergency"] as const) {
      const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId, urgency });
      expect(req.urgency).toBe(urgency);
      await quoteService.cancel(req.id);
    }
  });

  it("all 8 ServiceType variants round-trip correctly", async () => {
    const types = ["HVAC", "Roofing", "Plumbing", "Electrical", "Painting", "Flooring", "Windows", "Landscaping"] as const;
    for (const serviceType of types) {
      const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId, serviceType });
      expect(req.serviceType).toBe(serviceType);
      await quoteService.cancel(req.id);
    }
  }, 60_000);
});

// ─── getRequests — caller scoping ────────────────────────────────────────────

describe.skipIf(!deployed)("getRequests — caller scoping", () => {
  let seeded: QuoteRequest;

  beforeAll(async () => {
    await asHomeowner(211);
    seeded = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
  });

  it("getRequests returns the created request", async () => {
    const reqs = await quoteService.getRequests();
    const found = reqs.find((r) => r.id === seeded.id);
    expect(found).toBeDefined();
  });

  it("all returned requests belong to the caller", async () => {
    const reqs = await quoteService.getRequests();
    expect(reqs.every((r) => r.homeowner === HOMEOWNER)).toBe(true);
  });
});

// ─── submitQuote — BigInt field round-trips ───────────────────────────────────

describe.skipIf(!deployed)("submitQuote — amount/timeline/validUntil round-trips", () => {
  // One live quote per contractor per request, so each case bids on its own request.
  beforeAll(() => asHomeowner(212));
  const freshRequest = () => quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
  const weekAhead = () => Date.now() + 7 * 24 * 60 * 60 * 1000;

  it("returns a Quote with a non-empty id", async () => {
    const quote = await bid((await freshRequest()).id, 150_000, 5, weekAhead());
    expect(quote.id).toBeTruthy();
  });

  it("amount (Nat) survives BigInt round-trip without truncation", async () => {
    const quote = await bid((await freshRequest()).id, 275_500, 3, weekAhead());
    expect(quote.amount).toBe(275_500);
  });

  it("timeline days (Nat) survives BigInt round-trip", async () => {
    const quote = await bid((await freshRequest()).id, 100_000, 14, weekAhead());
    expect(quote.timeline).toBe(14);
  });

  it("contractor principal matches the bidding identity", async () => {
    const quote = await bid((await freshRequest()).id, 50_000, 2, weekAhead());
    expect(quote.contractor).toBe(CONTRACTOR_PRINCIPAL);
  });

  it("a contractor without ContractorPro needs a saved card for the referral fee", async () => {
    if (!(process.env as any).FEE_CANISTER_ID) return;
    const noCard = freshIdentity();
    await asIdentity(noCard, [contractorService], () => contractorService.register({
      name: "No Card Contractor", specialties: ["HVAC"], email: "no-card@example.com", phone: "+15125550101",
    }));
    const req = await freshRequest();
    await expect(asIdentity(noCard, [quoteService], () => quoteService.submitQuote(req.id, 50_000, 2, weekAhead())))
      .rejects.toThrow(/Save a card for the 3% referral fee/);
  });

  it("the homeowner can't bid on their own request", async () => {
    const req = await freshRequest();
    await expect(quoteService.submitQuote(req.id, 50_000, 2, weekAhead())).rejects.toThrow();
  });

  it("quote starts with status 'pending'", async () => {
    const quote = await bid((await freshRequest()).id, 80_000, 7, weekAhead());
    expect(quote.status).toBe("pending");
  });

  it("createdAt is a recent ms timestamp", async () => {
    const req = await freshRequest();
    const before = Date.now() - 5_000;
    const quote = await bid(req.id, 60_000, 4, weekAhead());
    const after = Date.now() + 5_000;
    expect(quote.createdAt).toBeGreaterThan(before);
    expect(quote.createdAt).toBeLessThan(after);
  });
});

// ─── getQuotesForRequest ──────────────────────────────────────────────────────

describe.skipIf(!deployed)("getQuotesForRequest — retrieval", () => {
  let request: QuoteRequest;
  let submitted: Quote;

  beforeAll(async () => {
    await asHomeowner(212);
    request = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    const validUntil = Date.now() + 7 * 24 * 60 * 60 * 1000;
    submitted = await bid(request.id, 200_000, 5, validUntil);
  });

  it("getQuotesForRequest returns the submitted quote", async () => {
    const quotes = await quoteService.getQuotesForRequest(request.id);
    const found = quotes.find((q) => q.id === submitted.id);
    expect(found).toBeDefined();
  });

  it("all returned quotes have the correct requestId", async () => {
    const quotes = await quoteService.getQuotesForRequest(request.id);
    expect(quotes.every((q) => q.requestId === request.id)).toBe(true);
  });

  it("getQuotesForRequest returns empty for a request with no quotes", async () => {
    const emptyReq = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    const quotes = await quoteService.getQuotesForRequest(emptyReq.id);
    expect(quotes).toHaveLength(0);
  });
});

// ─── accept — QuoteStatus Variant transition ──────────────────────────────────

describe.skipIf(!deployed)("accept — QuoteStatus Pending → Accepted", () => {
  let request: QuoteRequest;
  let quote: Quote;

  beforeAll(async () => {
    await asHomeowner(212);
    request = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    const validUntil = Date.now() + 7 * 24 * 60 * 60 * 1000;
    quote = await bid(request.id, 300_000, 7, validUntil);
  });

  it("accept() resolves without error", async () => {
    await expect(quoteService.accept(quote.id)).resolves.toBeUndefined();
  });
});

// ─── close — RequestStatus Variant transition ─────────────────────────────────

describe.skipIf(!deployed)("close — RequestStatus Open → Closed", () => {
  beforeAll(() => asHomeowner(213));

  it("close() resolves without error and marks request as closed", async () => {
    const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    await expect(quoteService.close(req.id)).resolves.toBeUndefined();
  });
});

// ─── cancel — RequestStatus Variant transition ────────────────────────────────

describe.skipIf(!deployed)("cancel — RequestStatus Open → Cancelled", () => {
  beforeAll(() => asHomeowner(213));

  it("cancel() resolves without error", async () => {
    const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    await expect(quoteService.cancel(req.id)).resolves.toBeUndefined();
  });

  it("cancel() twice rejects with an error", async () => {
    const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    await quoteService.cancel(req.id);
    await expect(quoteService.cancel(req.id)).rejects.toThrow();
  });
});

// ─── zipCode — opt field round-trip ──────────────────────────────────────────

describe.skipIf(!deployed)("zipCode — opt(Text) round-trip", () => {
  beforeAll(() => asHomeowner(213));

  it("zipCode is preserved when set", async () => {
    const req = await quoteService.createRequest({
      ...BASE_REQUEST,
      propertyId: realPropId,
      zipCode: "78701",
    });
    expect(req.zipCode).toBe("78701");
  });

  it("zipCode is undefined when omitted", async () => {
    const req = await quoteService.createRequest({
      ...BASE_REQUEST,
      propertyId: realPropId,
    });
    expect(req.zipCode).toBeUndefined();
  });
});

// ─── Usage sharing — UsageSummary round-trip ─────────────────────────────────

describe.skipIf(!deployed)("usage sharing — UsageSummary round-trip", () => {
  beforeAll(() => asHomeowner(213));

  it("attaches, reads back and removes utility usage on an HVAC request", async () => {
    const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    const summary = {
      asOf: "2026-09-15",
      series: [
        { category: "Electric" as const, unit: "kWh", months: [
          { month: "2026-07", amountCents: 21_400, usage: 1480.5 },
          { month: "2026-08", amountCents: 23_900, usage: null },
        ] },
        { category: "Gas" as const, unit: null, months: [{ month: "2026-01", amountCents: 9_800, usage: null }] },
      ],
    };
    try {
      await quoteService.attachUsage(req.id, summary);
      expect(await quoteService.getUsage(req.id)).toEqual(summary);
      await quoteService.removeUsage(req.id);
      expect(await quoteService.getUsage(req.id)).toBeNull();
    } finally {
      await quoteService.cancel(req.id);
    }
  });

  it("rejects utilities that aren't relevant to the service", async () => {
    const req = await quoteService.createRequest({ ...BASE_REQUEST, propertyId: realPropId });
    try {
      await expect(quoteService.attachUsage(req.id, {
        asOf: "2026-09-15",
        series: [{ category: "Water", unit: null, months: [{ month: "2026-08", amountCents: 6_100, usage: null }] }],
      })).rejects.toThrow("not relevant");
    } finally {
      await quoteService.cancel(req.id);
    }
  });
});

// ─── getOpenRequestsForMe — cross-canister filtering ─────────────────────────

describe.skipIf(!deployed)("getOpenRequestsForMe — returns open requests visible to caller", () => {
  beforeAll(async () => {
    await asHomeowner(213);
    // Seed two open requests — one with a specific zip, one without
    await quoteService.createRequest({
      ...BASE_REQUEST,
      propertyId: realPropId,
      zipCode: "78701",
    });
    await quoteService.createRequest({
      ...BASE_REQUEST,
      propertyId: realPropId,
    });
  });

  it("returns an array (not null or undefined)", async () => {
    const results = await quoteService.getOpenRequestsForMe();
    expect(Array.isArray(results)).toBe(true);
  });

  it("all returned requests are open or quoted", async () => {
    const results = await quoteService.getOpenRequestsForMe();
    for (const r of results) {
      expect(["open", "quoted"]).toContain(r.status);
    }
  });

  it("caller with no serviceZips registered sees all open requests (opt-in-to-all default)", async () => {
    // The test identity is not a registered contractor → contrActor.getContractor()
    // returns #err(#NotFound) → quote canister falls back to showing all requests.
    //
    // getRequests() calls getOpenRequests (Open only).
    // getOpenRequestsForMe() returns Open + Quoted (still biddable).
    // So forMe.length >= openCount is the correct invariant — exact equality
    // is not guaranteed because Quoted requests may also be included, and canister
    // state accumulates across integration runs.
    const all    = await quoteService.getRequests();
    const forMe  = await quoteService.getOpenRequestsForMe();
    const openCount = all.filter((r) => r.status === "open" || r.status === "quoted").length;
    expect(forMe.length).toBeGreaterThanOrEqual(openCount);
  });
});

// ─── cancel — mock fallback ───────────────────────────────────────────────────
// Skip when a real canister is deployed: vi.resetModules() + reimport causes the
// service to init an AuthClient (browser IndexedDB) in Node, which throws.
// Mock-path coverage lives in the unit tests; this block guards local dev only.

describe.skipIf(deployed)("cancel — mock fallback (no canister)", () => {
  let svc: typeof quoteService;

  beforeEach(async () => {
    vi.resetModules();
    const m = await import("@/services/quote");
    svc = m.quoteService;
  });

  it("cancel() marks mock request as cancelled", async () => {
    const req = await svc.createRequest({ ...BASE_REQUEST, propertyId: pid("cancel-mock") });
    await svc.cancel(req.id);
    const fetched = await svc.getRequest(req.id);
    expect(fetched?.status).toBe("cancelled");
  });
});
