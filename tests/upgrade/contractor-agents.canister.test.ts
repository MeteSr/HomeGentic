/**
 * Contractor agent keys: a verified contractor registers an AI agent's key
 * (a self-authenticating principal) with limited scopes, and the agent then
 * works in the quote canister for that contractor through the agent* methods.
 * Every agent action is stamped so the homeowner can see an assistant sent it.
 *
 *  CA.1  linkAgent refuses unverified contractors, non-contractors and bad input
 *  CA.2  an admin-verified contractor links an agent; the registry shows it;
 *        nobody else can claim the key; relinking renews; at most 5 agents
 *  CA.3  a licence-verified contractor (DBPR active + name match) may link;
 *        the registration stops resolving when the licence check no longer holds
 *  CA.4  revoke (owner or admin) and expiry end the registration
 *  CA.5  agentGetOpenRequests / agentSubmitQuote act as the contractor, within
 *        scope and the quote cap, and the quote is stamped
 *  CA.6  agentOfferVisitTimes stamps the offer; the contractor's own offer clears it
 *  CA.7  a homeowner can turn agent offers off and back on
 *  CA.8  a revoked agent is refused by quote at once
 *  CA.9  agentGetMyQuotes lists the contractor's quotes with their visits
 *  CA.10 links and stamps survive upgrades of both canisters
 *  CA.11 the contractor's deleteMyData drops their agents
 *  CA.12 the relay records an agent's web address (Agent Card) after the
 *        Worker's domain check; one business per domain; public lookup;
 *        removed by the contractor, the relay, revoke and deleteMyData
 *  CA.14 S-3 (security audit 2026-11-30): a link is live only once the agent
 *        key itself accepts it; an unaccepted link can be replaced by
 *        another business, an accepted one can't, and a revoked key relinked
 *        elsewhere stays dead until the agent accepts again
 *  CA.15 S-5: agentGetMyQuotes leaves out the visit of a homeowner who
 *        turned agent offers off
 *  (CA.2 also: anyone may check a key, but only the contractor, the agent,
 *  admins and quote see its quote limit)
 *
 * Run: cd tests/upgrade && npx vitest run contractor-agents.canister.test.ts
 * (needs .dfx/local/canisters/{contractor,quote}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import { Principal } from "@icp-sdk/core/principal";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { serviceFromWasm } from "./__helpers__/candid";

type R<T> = { ok: T } | { err: Record<string, unknown> };
function ok<T>(r: R<T>): T {
  if ("err" in r)
    throw new Error(
      `Expected ok, got err: ${JSON.stringify(r.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`,
    );
  return r.ok;
}
const errKey = (r: R<unknown>) => ("err" in r ? Object.keys(r.err)[0] : "ok");

const CANISTERS = ["contractor", "quote"] as const;
type Name = (typeof CANISTERS)[number];
const HOUR_NS = 3_600_000_000_000n;
const DAY_NS = 24n * HOUR_NS;
const DAY_MS = 24 * 60 * 60 * 1000;

const ALL_SCOPES = [{ ReadLeads: null }, { OfferVisitTimes: null }, { SubmitQuote: null }];

describe("contractor agent keys", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, Principal>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;

  const admin = createIdentity("ca-admin");
  const owner = createIdentity("ca-owner");
  const owner2 = createIdentity("ca-owner2");
  const pro = createIdentity("ca-pro"); // admin-verified
  const licensed = createIdentity("ca-licensed"); // DBPR-verified
  const unverified = createIdentity("ca-unverified");
  const stranger = createIdentity("ca-stranger");
  const agent = createIdentity("ca-agent");
  const readOnlyAgent = createIdentity("ca-agent-ro");
  const licensedAgent = createIdentity("ca-agent-lic");
  const relay = createIdentity("ca-relay");
  const otherAgent = createIdentity("ca-agent-other");

  let requestId = "";
  let quoteId = "";

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const nowNs = async () => BigInt(await pic.getTime()) * 1_000_000n;
  const link = (agentP: Principal, over: Record<string, unknown> = {}) => ({
    agent: agentP,
    name: "Front desk",
    scopes: ALL_SCOPES,
    maxQuoteCents: [500_000n],
    days: 30n,
    ...over,
  });
  /** Link `agentId` for `who` and have the agent accept it (S-3). */
  const linkLive = async (who: Identity, agentId: Identity, over: Record<string, unknown> = {}) => {
    const l = ok<any>(await as("contractor", who).linkAgent(link(agentId.getPrincipal(), over)));
    ok(await as("contractor", agentId).acceptAgentLink(who.getPrincipal()));
    return l;
  };
  const register = async (who: Identity, name: string) =>
    ok(
      await as("contractor", who).register({
        name,
        specialties: [{ HVAC: null }],
        email: `${name.replace(/\W/g, "").toLowerCase()}@example.com`,
        phone: "+13055550100",
      }),
    );
  const openRequest = async (who: Identity, propertyId: string) =>
    ok<any>(
      await as("quote", who).createQuoteRequest(
        propertyId,
        { HVAC: null },
        "AC out",
        { High: null },
        ["32801"],
        [],
        [],
        [],
        [],
      ),
    ).id as string;

  beforeAll(async () => {
    pic = await createPic();
    for (const name of CANISTERS) {
      const { idlFactory } = serviceFromWasm(wasmPath(name));
      svcs[name] = idlFactory({ IDL });
      ids[name] = (await pic.setupCanister({ idlFactory: (() => svcs[name]) as any, wasm: wasmPath(name) })).canisterId;
      await as(name, CONTROLLER).setBootstrapNonce("n");
      ok(await as(name, admin).addAdmin(admin.getPrincipal(), "n"));
    }
    ok(await as("quote", admin).setContractorCanisterId(ids.contractor));
    ok(await as("contractor", admin).setQuoteCanisterId(ids.quote.toText()));

    await register(pro, "Acme Plumbing");
    await register(licensed, "Sunshine Air");
    await register(unverified, "Nobody Yet");
    ok(await as("contractor", admin).verifyContractor(pro.getPrincipal()));
    ok(await as("contractor", admin).addLicenseRelay(relay.getPrincipal()));

    requestId = await openRequest(owner, "PROP-CA");
  });

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("CA.1 linkAgent refuses unverified contractors, non-contractors and bad input", async () => {
    const a = agent.getPrincipal();
    expect(errKey(await as("contractor", unverified).linkAgent(link(a)))).toBe("NotAuthorized");
    expect(errKey(await as("contractor", stranger).linkAgent(link(a)))).toBe("NotFound");

    const bad = async (over: Record<string, unknown>) => errKey(await as("contractor", pro).linkAgent(link(a, over)));
    expect(await bad({ agent: Principal.anonymous() })).toBe("InvalidInput");
    expect(await bad({ agent: ids.quote })).toBe("InvalidInput"); // a canister, not a key
    expect(await bad({ agent: pro.getPrincipal() })).toBe("InvalidInput"); // itself
    expect(await bad({ agent: unverified.getPrincipal() })).toBe("InvalidInput"); // another contractor's account
    expect(await bad({ scopes: [] })).toBe("InvalidInput");
    expect(await bad({ name: "" })).toBe("InvalidInput");
    expect(await bad({ name: "x".repeat(61) })).toBe("InvalidInput");
    expect(await bad({ days: 0n })).toBe("InvalidInput");
    expect(await bad({ days: 91n })).toBe("InvalidInput");
    expect(await bad({ maxQuoteCents: [] })).toBe("InvalidInput"); // SubmitQuote needs a cap
    expect(await bad({ maxQuoteCents: [0n] })).toBe("InvalidInput");
    expect(await as("contractor", pro).getMyAgents()).toEqual([]);
  });

  it("CA.2 a verified contractor links an agent, and nobody else can claim it", async () => {
    const l = await linkLive(pro, agent);
    expect(l.agent.toText()).toBe(agent.getPrincipal().toText());
    expect(l.contractor.toText()).toBe(pro.getPrincipal().toText());
    expect(l.name).toBe("Front desk");
    expect(l.expiresAt - l.createdAt).toBe(30n * DAY_NS);

    const mine = await as("contractor", pro).getMyAgents();
    expect(mine.map((x: any) => x.agent.toText())).toEqual([agent.getPrincipal().toText()]);

    const reg = (await as("contractor", stranger).getAgentRegistration(agent.getPrincipal()))[0];
    expect(reg.contractor.toText()).toBe(pro.getPrincipal().toText());
    expect(reg.businessName).toBe("Acme Plumbing");
    expect(reg.scopes).toEqual(ALL_SCOPES);
    expect(reg.verifiedBy).toEqual({ Admin: null });
    // Anyone can check a key, but the quote limit is only for the contractor,
    // the agent itself, admins and the quote canister (CA.5 enforces it).
    expect(reg.maxQuoteCents).toEqual([]);
    for (const who of [pro, agent, admin]) {
      const r = (await as("contractor", who).getAgentRegistration(agent.getPrincipal()))[0];
      expect(r.maxQuoteCents).toEqual([500_000n]);
    }

    // Someone else's key is taken.
    ok(await as("contractor", admin).verifyContractor(unverified.getPrincipal()));
    expect(errKey(await as("contractor", unverified).linkAgent(link(agent.getPrincipal())))).toBe("AlreadyExists");

    // Relinking renews and replaces scopes.
    const renewed = ok<any>(
      await as("contractor", pro).linkAgent(link(agent.getPrincipal(), { days: 60n, name: "Front desk v2" })),
    );
    expect(renewed.name).toBe("Front desk v2");
    expect(renewed.expiresAt - renewed.createdAt).toBe(60n * DAY_NS);
    expect((await as("contractor", pro).getMyAgents()).length).toBe(1);

    // Read-only agent (no quoting, so no cap needed).
    await linkLive(pro, readOnlyAgent, { scopes: [{ ReadLeads: null }], maxQuoteCents: [] });

    // At most 5 agents per contractor.
    for (let i = 0; i < 3; i++)
      ok(await as("contractor", pro).linkAgent(link(createIdentity(`ca-extra-${i}`).getPrincipal())));
    expect((await as("contractor", pro).getMyAgents()).length).toBe(5);
    expect(errKey(await as("contractor", pro).linkAgent(link(createIdentity("ca-extra-9").getPrincipal())))).toBe(
      "InvalidInput",
    );
    for (let i = 0; i < 3; i++)
      ok(await as("contractor", pro).revokeAgent(createIdentity(`ca-extra-${i}`).getPrincipal()));
  });

  it("CA.3 a licence-verified contractor may link, until the licence check stops holding", async () => {
    const profile = ok<any>(await as("contractor", licensed).getMyProfile());
    ok(
      await as("contractor", licensed).updateProfile({
        name: profile.name,
        specialties: profile.specialties,
        email: profile.email,
        phone: profile.phone,
        bio: [],
        licenseNumber: ["CAC1817000"],
        serviceArea: [],
        serviceZips: [],
      }),
    );
    expect(errKey(await as("contractor", licensed).linkAgent(link(licensedAgent.getPrincipal())))).toBe(
      "NotAuthorized",
    );
    ok(
      await as("contractor", admin).relayRecordLicenseCheck(licensed.getPrincipal(), {
        licenseNumber: "CAC1817000",
        found: true,
        licenseeName: "SUNSHINE AIR LLC",
        dbaName: "",
        licenseType: "Certified Air Conditioning Contractor",
        status: "Current, Active",
        active: true,
        expiresOn: "2028-08-31",
        nameMatches: true,
        sourceDate: "2026-11-24",
      }),
    );
    await linkLive(licensed, licensedAgent);
    const reg = (await as("contractor", stranger).getAgentRegistration(licensedAgent.getPrincipal()))[0];
    expect(reg.verifiedBy).toEqual({ License: "CAC1817000" });

    // Dropping the licence number from the profile ends the verification.
    ok(
      await as("contractor", licensed).updateProfile({
        name: profile.name,
        specialties: profile.specialties,
        email: profile.email,
        phone: profile.phone,
        bio: [],
        licenseNumber: [],
        serviceArea: [],
        serviceZips: [],
      }),
    );
    expect(await as("contractor", stranger).getAgentRegistration(licensedAgent.getPrincipal())).toEqual([]);
  });

  it("CA.4 revoke and expiry end a registration", async () => {
    const temp = createIdentity("ca-temp");
    await linkLive(pro, temp, { days: 1n });
    expect(errKey(await as("contractor", stranger).revokeAgent(temp.getPrincipal()))).toBe("NotAuthorized");
    expect(errKey(await as("contractor", unverified).revokeAgent(temp.getPrincipal()))).toBe("NotAuthorized");
    expect((await as("contractor", stranger).getAgentRegistration(temp.getPrincipal())).length).toBe(1);

    await pic.advanceTime(2 * DAY_MS);
    await pic.tick();
    expect(await as("contractor", stranger).getAgentRegistration(temp.getPrincipal())).toEqual([]);
    // Expired links still show to the owner (to renew) until revoked.
    expect(
      (await as("contractor", pro).getMyAgents()).some((x: any) => x.agent.toText() === temp.getPrincipal().toText()),
    ).toBe(true);
    ok(await as("contractor", admin).revokeAgent(temp.getPrincipal()));
    expect(errKey(await as("contractor", pro).revokeAgent(temp.getPrincipal()))).toBe("NotFound");
  });

  it("CA.5 an agent reads leads and sends a quote as its contractor, within scope and cap", async () => {
    const leads = await as("quote", agent).agentGetOpenRequests();
    expect(errKey(leads)).toBe("ok");
    expect(ok<any[]>(leads).map((r) => r.id)).toContain(requestId);
    // Homeowner details stay redacted, as for the contractor.
    expect(ok<any[]>(leads).find((r) => r.id === requestId).propertyId).toBe("");

    expect(errKey(await as("quote", stranger).agentGetOpenRequests())).toBe("NotAuthorized");

    const validUntil = (await nowNs()) + 30n * DAY_NS;
    expect(errKey(await as("quote", readOnlyAgent).agentSubmitQuote(requestId, 90_000n, 2n, validUntil))).toBe(
      "NotAuthorized",
    );
    expect(errKey(await as("quote", agent).agentSubmitQuote(requestId, 600_000n, 2n, validUntil))).toBe("InvalidInput");

    const q = ok<any>(await as("quote", agent).agentSubmitQuote(requestId, 90_000n, 2n, validUntil));
    quoteId = q.id;
    expect(q.contractor.toText()).toBe(pro.getPrincipal().toText());
    // The contractor sees it as their own quote.
    expect((await as("quote", pro).getMyQuotes()).map((x: any) => x.id)).toContain(quoteId);
    // One pending quote per contractor still holds, agent or not.
    expect(errKey(await as("quote", pro).submitQuote(requestId, 80_000n, 2n, validUntil))).toBe("InvalidInput");

    const act = await as("quote", owner).getAgentActivity([quoteId]);
    expect(act).toHaveLength(1);
    expect(act[0].quoteId).toBe(quoteId);
    expect(act[0].quoteSentBy[0].agent.toText()).toBe(agent.getPrincipal().toText());
    expect(act[0].quoteSentBy[0].name).toBe("Front desk v2");
    expect(act[0].visitOfferedBy).toEqual([]);
    expect((await as("quote", pro).getAgentActivity([quoteId])).length).toBe(1);
    expect(await as("quote", stranger).getAgentActivity([quoteId])).toEqual([]);
  });

  it("CA.6 an agent offers visit times, and the contractor's own offer clears the stamp", async () => {
    ok(await as("quote", owner).acceptQuote(quoteId));
    const now = await nowNs();
    const slots = [{ startsAt: now + 2n * DAY_NS, endsAt: now + 2n * DAY_NS + 2n * HOUR_NS }];
    expect(errKey(await as("quote", readOnlyAgent).agentOfferVisitTimes(quoteId, slots, ""))).toBe("NotAuthorized");
    const b = ok<any>(await as("quote", agent).agentOfferVisitTimes(quoteId, slots, "Booked by our assistant"));
    expect(Object.keys(b.status)[0]).toBe("TimesOffered");
    let act = await as("quote", owner).getAgentActivity([quoteId]);
    expect(act[0].visitOfferedBy[0].agent.toText()).toBe(agent.getPrincipal().toText());

    ok(await as("quote", pro).offerVisitTimes(quoteId, slots, ""));
    act = await as("quote", owner).getAgentActivity([quoteId]);
    expect(act[0].visitOfferedBy).toEqual([]);
    expect(act[0].quoteSentBy).toHaveLength(1);
  });

  it("CA.7 a homeowner can turn agent offers off and back on", async () => {
    const other = await openRequest(owner2, "PROP-CA2");
    expect(await as("quote", owner2).getAgentOffersAllowed()).toBe(true);
    ok(await as("quote", owner2).setAgentOffersAllowed(false));
    expect(await as("quote", owner2).getAgentOffersAllowed()).toBe(false);

    expect(ok<any[]>(await as("quote", agent).agentGetOpenRequests()).map((r) => r.id)).not.toContain(other);
    const validUntil = (await nowNs()) + 30n * DAY_NS;
    expect(errKey(await as("quote", agent).agentSubmitQuote(other, 90_000n, 2n, validUntil))).toBe("InvalidInput");
    // The contractor can still quote directly.
    ok(await as("quote", pro).submitQuote(other, 90_000n, 2n, validUntil));

    ok(await as("quote", owner2).setAgentOffersAllowed(true));
    expect(ok<any[]>(await as("quote", agent).agentGetOpenRequests()).map((r) => r.id)).toContain(other);
  });

  it("CA.9 agentGetMyQuotes lists the contractor's quotes with their visits", async () => {
    const rows = ok<any[]>(await as("quote", readOnlyAgent).agentGetMyQuotes());
    const row = rows.find((r) => r.quote.id === quoteId);
    expect(row.quote.contractor.toText()).toBe(pro.getPrincipal().toText());
    expect(row.visit).toHaveLength(1);
    expect(errKey(await as("quote", stranger).agentGetMyQuotes())).toBe("NotAuthorized");
  });

  const endpoint = (agentP: Principal, over: Record<string, unknown> = {}) => ({
    agent: agentP,
    cardUrl: "https://acme.example/.well-known/agent-card.json",
    serviceUrl: "https://a2a.acme.example/v1",
    domain: "acme.example",
    cardName: "Acme front desk",
    ...over,
  });

  it("CA.12 the relay records an agent's web address, one business per domain", async () => {
    const a = agent.getPrincipal();
    const record = (who: Identity, contractor: Identity, over: Record<string, unknown> = {}, agentP = a) =>
      as("contractor", who).relayRecordAgentEndpoint(contractor.getPrincipal(), endpoint(agentP, over));

    expect(errKey(await record(stranger, pro))).toBe("NotAuthorized");
    expect(errKey(await record(pro, pro))).toBe("NotAuthorized"); // the contractor can't vouch for themselves
    // The agent must be linked to that contractor.
    expect(errKey(await record(relay, unverified))).toBe("InvalidInput");
    // HTTPS only, and the card and service must sit on the checked domain.
    expect(errKey(await record(relay, pro, { cardUrl: "http://acme.example/card.json" }))).toBe("InvalidInput");
    expect(errKey(await record(relay, pro, { cardUrl: "https://evil.example/card.json" }))).toBe("InvalidInput");
    expect(errKey(await record(relay, pro, { serviceUrl: "https://evil.example/a2a" }))).toBe("InvalidInput");
    expect(errKey(await record(relay, pro, { serviceUrl: "https://notacme.example/a2a" }))).toBe("InvalidInput");
    expect(errKey(await record(relay, pro, { cardName: "x".repeat(201) }))).toBe("InvalidInput");

    const e = ok<any>(await record(relay, pro));
    expect(e.domain).toBe("acme.example");
    expect(e.contractor.toText()).toBe(pro.getPrincipal().toText());
    expect(e.checkedAt).toBeGreaterThan(0n);
    const pub = (await as("contractor", stranger).getAgentEndpoint(a))[0];
    expect(pub.serviceUrl).toBe("https://a2a.acme.example/v1");
    expect(pub.cardName).toBe("Acme front desk");

    // Another business can't claim the same domain.
    await linkLive(unverified, otherAgent);
    expect(errKey(await record(relay, unverified, {}, otherAgent.getPrincipal()))).toBe("AlreadyExists");

    // The relay lists endpoints for its weekly re-check; nobody else can.
    const listed = ok<any[]>(await as("contractor", relay).relayListAgentEndpoints(0n));
    expect(listed.map((x) => x.agent.toText())).toContain(a.toText());
    expect(errKey(await as("contractor", stranger).relayListAgentEndpoints(0n))).toBe("NotAuthorized");
    // C-9: the same list paged by the last agent seen, so a drop mid-run doesn't skip one.
    const first = ok<any[]>(await as("contractor", relay).relayListAgentEndpointsAfter([]));
    expect(first.map((x) => x.agent.toText())).toEqual(listed.map((x) => x.agent.toText()));
    const last = first[first.length - 1].agent;
    expect(ok<any[]>(await as("contractor", relay).relayListAgentEndpointsAfter([last]))).toEqual([]);
    expect(errKey(await as("contractor", stranger).relayListAgentEndpointsAfter([]))).toBe("NotAuthorized");

    // A failed re-check drops it; the contractor can remove it too. Either frees the domain.
    expect(errKey(await as("contractor", stranger).relayDropAgentEndpoint(a))).toBe("NotAuthorized");
    ok(await as("contractor", relay).relayDropAgentEndpoint(a));
    expect(await as("contractor", stranger).getAgentEndpoint(a)).toEqual([]);
    ok(await record(relay, unverified, {}, otherAgent.getPrincipal()));
    expect(errKey(await as("contractor", stranger).removeAgentEndpoint(otherAgent.getPrincipal()))).toBe(
      "NotAuthorized",
    );
    ok(await as("contractor", unverified).removeAgentEndpoint(otherAgent.getPrincipal()));
    ok(await as("contractor", unverified).revokeAgent(otherAgent.getPrincipal()));

    // Back on for the upgrade, revoke and deletion checks below.
    ok(await record(relay, pro));
    ok(
      await record(
        relay,
        pro,
        {
          cardUrl: "https://bot.acme-ro.example/card.json",
          serviceUrl: "https://bot.acme-ro.example/",
          domain: "bot.acme-ro.example",
        },
        readOnlyAgent.getPrincipal(),
      ),
    );
  });

  it("CA.13 anyone can find a contractor's agents that have a checked web address", async () => {
    const domains = async (c: Identity) =>
      ((await as("contractor", stranger).getContractorAgentEndpoints(c.getPrincipal())) as any[])
        .map((e) => e.domain)
        .sort();
    expect(await domains(pro)).toEqual(["acme.example", "bot.acme-ro.example"]);
    expect(await domains(stranger)).toEqual([]);
  });

  it("CA.14 a link is live only once the agent accepts it", async () => {
    const key = createIdentity("ca-pending-key");
    const k = key.getPrincipal();
    ok(await as("contractor", pro).linkAgent(link(k)));
    // Not live yet: nobody, quote included, treats the key as Acme's.
    expect(await as("contractor", stranger).getAgentRegistration(k)).toEqual([]);
    expect(errKey(await as("quote", key).agentGetOpenRequests())).toBe("NotAuthorized");
    expect((await as("contractor", pro).getMyPendingAgents()).map((p: Principal) => p.toText())).toEqual([k.toText()]);
    // Only the key itself accepts, and only for the business that linked it.
    expect(errKey(await as("contractor", stranger).acceptAgentLink(pro.getPrincipal()))).toBe("NotFound");
    expect(errKey(await as("contractor", key).acceptAgentLink(unverified.getPrincipal()))).toBe("NotFound");
    // An unaccepted link can't hold the key against the business that runs it.
    ok(await as("contractor", unverified).linkAgent(link(k)));
    expect(await as("contractor", pro).getMyPendingAgents()).toEqual([]);
    ok(await as("contractor", key).acceptAgentLink(unverified.getPrincipal()));
    expect((await as("contractor", stranger).getAgentRegistration(k))[0].contractor.toText()).toBe(
      unverified.getPrincipal().toText(),
    );
    expect(await as("contractor", unverified).getMyPendingAgents()).toEqual([]);
    // Accepted: held. Renewing by the same business keeps it live.
    expect(errKey(await as("contractor", pro).linkAgent(link(k)))).toBe("AlreadyExists");
    ok(await as("contractor", unverified).linkAgent(link(k, { days: 10n })));
    expect((await as("contractor", stranger).getAgentRegistration(k)).length).toBe(1);
    // Revoked, then linked by another business: dead until the key accepts that one.
    ok(await as("contractor", unverified).revokeAgent(k));
    ok(await as("contractor", pro).linkAgent(link(k)));
    expect(await as("contractor", stranger).getAgentRegistration(k)).toEqual([]);
    expect(errKey(await as("quote", key).agentGetOpenRequests())).toBe("NotAuthorized");
    ok(await as("contractor", pro).revokeAgent(k));
  });

  it("CA.15 agentGetMyQuotes hides the visit of a homeowner who turned agent offers off", async () => {
    ok(await as("quote", owner).setAgentOffersAllowed(false));
    const rows = ok<any[]>(await as("quote", readOnlyAgent).agentGetMyQuotes());
    expect(rows.find((r) => r.quote.id === quoteId).visit).toEqual([]);
    // The contractor still sees it.
    expect((await as("quote", pro).getVisitBookings([quoteId])).length).toBe(1);
    ok(await as("quote", owner).setAgentOffersAllowed(true));
    expect(ok<any[]>(await as("quote", readOnlyAgent).agentGetMyQuotes()).find((r) => r.quote.id === quoteId).visit).toHaveLength(1);
  });

  it("CA.10 links and stamps survive upgrades of both canisters", async () => {
    for (const name of CANISTERS) {
      await pic.upgradeCanister({ canisterId: ids[name], wasm: readFileSync(wasmPath(name)) });
    }
    expect((await as("contractor", stranger).getAgentRegistration(agent.getPrincipal())).length).toBe(1);
    expect((await as("quote", owner).getAgentActivity([quoteId]))[0].quoteSentBy).toHaveLength(1);
    expect(await as("quote", owner2).getAgentOffersAllowed()).toBe(true);
    expect((await as("contractor", stranger).getAgentEndpoint(agent.getPrincipal())).length).toBe(1);
  });

  it("CA.8 a revoked agent is refused by quote at once", async () => {
    ok(await as("contractor", pro).revokeAgent(readOnlyAgent.getPrincipal()));
    expect(errKey(await as("quote", readOnlyAgent).agentGetOpenRequests())).toBe("NotAuthorized");
    expect(errKey(await as("quote", readOnlyAgent).agentGetMyQuotes())).toBe("NotAuthorized");
    expect(await as("contractor", stranger).getAgentEndpoint(readOnlyAgent.getPrincipal())).toEqual([]);
    const left = (await as("contractor", stranger).getContractorAgentEndpoints(pro.getPrincipal())) as any[];
    expect(left.map((e) => e.domain)).toEqual(["acme.example"]);
  });

  it("CA.11 the contractor's deleteMyData drops their agents", async () => {
    ok(await as("contractor", pro).deleteMyData());
    expect(await as("contractor", stranger).getAgentRegistration(agent.getPrincipal())).toEqual([]);
    expect(await as("contractor", pro).getMyAgents()).toEqual([]);
    expect(await as("contractor", stranger).getAgentEndpoint(agent.getPrincipal())).toEqual([]);
    expect(await as("contractor", stranger).getContractorAgentEndpoints(pro.getPrincipal())).toEqual([]);
    // The key is free again for its real owner to use elsewhere.
    expect(errKey(await as("contractor", unverified).linkAgent(link(agent.getPrincipal())))).toBe("ok");
  });
});
