/**
 * The homeowner context the browser sends with /api/chat and /api/agent, clamped before it reaches the
 * system prompt. Shared by the Worker and the assistant evals (evals/), so the evals test the same text the
 * model really sees.
 */
import { quoteUntrusted } from "../../../packages/shared/src/untrustedText";

export function sanitiseContext(ctx: any, principal: string): any {
  if (!ctx || typeof ctx !== "object") {
    return {
      properties: [],
      recentJobs: [],
      expiringWarranties: [],
      pendingSignatureJobIds: [],
      openQuoteCount: 0,
      principal,
    };
  }

  const clampStr = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
  const clampNum = (v: unknown, max = 1e9) => (typeof v === "number" ? Math.min(Math.abs(v), max) : 0);
  const clampArr = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);

  const properties = clampArr(ctx.properties, 20).map((p: any) => ({
    id: clampStr(p.id, 64),
    address: clampStr(p.address),
    city: clampStr(p.city, 100),
    state: clampStr(p.state, 50),
    zipCode: clampStr(p.zipCode, 20),
    propertyType: clampStr(p.propertyType, 50),
    yearBuilt: clampNum(p.yearBuilt, 2100),
    squareFeet: clampNum(p.squareFeet, 100_000),
    verificationLevel: clampStr(p.verificationLevel, 50),
  }));

  const recentJobs = clampArr(ctx.recentJobs, 50).map((j: any) => ({
    id: clampStr(j.id, 64),
    serviceType: clampStr(j.serviceType, 100),
    description: quoteUntrusted(j.description, 500),
    contractorName: quoteUntrusted(j.contractorName, 100) || undefined,
    amount: clampNum(j.amount, 100_000_00),
    status: clampStr(j.status, 50),
    date: clampStr(j.date, 20),
    warrantyMonths: typeof j.warrantyMonths === "number" ? clampNum(j.warrantyMonths, 600) : undefined,
  }));

  // A contractor's assistant reads these as leads: other people's words.
  const openQuoteRequests = Array.isArray(ctx.openQuoteRequests)
    ? ctx.openQuoteRequests.slice(0, 50).map((q: any) => ({
        id: clampStr(q?.id, 64),
        serviceType: clampStr(q?.serviceType, 100),
        description: quoteUntrusted(q?.description, 200),
        urgency: clampStr(q?.urgency, 20),
        status: clampStr(q?.status, 20),
        bidCount: clampNum(q?.bidCount, 10_000),
        lowestBidDollars:
          typeof q?.lowestBidDollars === "number" ? clampNum(q.lowestBidDollars, 10_000_000) : undefined,
      }))
    : undefined;

  // The page the user asked from: an in-app path only, and the home only when it's one of theirs.
  const page = (() => {
    const raw = ctx.page;
    if (!raw || typeof raw !== "object") return undefined;
    const path = clampStr(raw.path, 120);
    if (!/^\/(?!\/)[A-Za-z0-9/_\-?=&.%]*$/.test(path)) return undefined;
    const homeId = clampStr(raw.homeId, 64);
    return {
      path,
      label: quoteUntrusted(raw.label, 60),
      ...(homeId && properties.some((p: { id: string }) => p.id === homeId) ? { homeId } : {}),
    };
  })();

  // buildSystemPrompt reads these unguarded, so a client that omits one must
  // not crash the stream.
  return {
    ...ctx,
    properties,
    recentJobs,
    openQuoteRequests,
    page,
    surface: ctx.surface === "mobile" ? ("mobile" as const) : undefined,
    expiringWarranties: clampArr(ctx.expiringWarranties, 50),
    pendingSignatureJobIds: clampArr(ctx.pendingSignatureJobIds, 100),
    openQuoteCount: clampNum(ctx.openQuoteCount, 10_000),
    principal,
  };
}
