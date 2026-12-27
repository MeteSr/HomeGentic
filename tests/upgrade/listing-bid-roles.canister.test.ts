/**
 * Bid to List roles on real listing, property, agent and fee canisters.
 *
 * Bid terms are for the seller (once revealed) and for the agent who wrote
 * them. An admin account is no different from any other account here: it
 * sees no bid but its own, and it can't bid at all, so the people who run
 * HomeGentic bid only from a separate agent account. The Bid to List email
 * Worker reads bid ids, bidders and statuses through its own reader role,
 * never the terms. liveAuctionCount() lets the deploy script see when bids
 * are still open.
 *
 * Run: cd tests/upgrade && npx vitest run listing-bid-roles.canister.test.ts
 * (needs .dfx/local/canisters/{listing,property,agent,fee}/*.wasm)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PocketIc, createIdentity } from "@dfinity/pic";
import { IDL } from "@icp-sdk/core/candid";
import type { Identity } from "@icp-sdk/core/agent";
import { createPic, wasmPath, CONTROLLER } from "./__helpers__/setup";
import { openBidToList, enrolInBrokerage, verifyAgentChecked } from "./__helpers__/bidToList";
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
const errText = (r: R<unknown>) => ("err" in r ? JSON.stringify(r.err) : "ok");

const CANISTERS = ["listing", "property", "agent", "fee"] as const;
type Name = (typeof CANISTERS)[number];
const DAY_MS = 24 * 60 * 60 * 1000;

describe("Bid to List roles", () => {
  let pic: PocketIc;
  const ids = {} as Record<Name, any>;
  const svcs = {} as Record<Name, IDL.ServiceClass>;
  let requestId = "";

  const admin = createIdentity("br-admin");
  const seller = createIdentity("br-seller");
  const agentA = createIdentity("br-agent-a");
  const agentB = createIdentity("br-agent-b");
  const agentC = createIdentity("br-agent-c");
  const reader = createIdentity("br-email-worker");
  const broker = createIdentity("br-broker");

  const as = (name: Name, who: Identity) => {
    const a = pic.createActor<any>((() => svcs[name]) as any, ids[name]);
    a.setIdentity(who);
    return a;
  };
  const register = (who: Identity, name: string) =>
    as("agent", who).register({
      name,
      brokerage: "Sunshine Realty",
      licenseNumber: `BK${name.length}456`,
      licenseState: "FL",
      county: "Orange",
      serviceCities: ["orlando"],
      bio: "",
      phone: "+14075550100",
      email: `${name.split(" ")[0].toLowerCase()}@example.com`,
    });
  const bid = (who: Identity, commissionBps: bigint) =>
    as("listing", who).submitProposal(
      requestId,
      commissionBps,
      450_000_00n,
      "Comps",
      "Open houses",
      ["Pro photos"],
      30n,
      [],
      0n,
      "Cover",
    );

  beforeAll(async () => {
    pic = await createPic();
    for (const name of CANISTERS) {
      const { idlFactory, initArgs } = serviceFromWasm(wasmPath(name));
      svcs[name] = idlFactory({ IDL });
      const arg = new Uint8Array(
        IDL.encode(
          initArgs,
          initArgs.map(() => admin.getPrincipal()),
        ),
      );
      ids[name] = (
        await pic.setupCanister({ idlFactory: (() => svcs[name]) as any, wasm: wasmPath(name), arg })
      ).canisterId;
      const methods = new Map(svcs[name]._fields);
      if (methods.has("setBootstrapNonce")) await as(name, CONTROLLER).setBootstrapNonce("n");
      if (methods.has("initAdmins")) ok(await as(name, admin).initAdmins([admin.getPrincipal()], "n"));
      else ok(await as(name, admin).addAdmin(admin.getPrincipal(), "n"));
    }
    for (const [setter, callee] of [
      ["setPropertyCanisterId", "property"],
      ["setAgentCanisterId", "agent"],
      ["setFeeCanisterId", "fee"],
    ] as const) {
      ok(await as("listing", admin)[setter](ids[callee].toText()));
    }
    ok(await as("fee", admin).setListingCanisterId(ids.listing.toText()));
    ok(await as("agent", admin).setListingCanisterId(ids.listing.toText()));
    ok(await as("property", admin).setListingCanisterId(ids.listing));
    await openBidToList(as("listing", admin));

    const home = ok<any>(
      await as("property", seller).registerProperty({
        address: "9 Lake Street",
        city: "Orlando",
        state: "FL",
        zipCode: "32801",
        propertyType: { SingleFamily: null },
        yearBuilt: 2000n,
        squareFeet: 1800n,
        tier: { Free: null },
      }),
    ).id as string;
    requestId = ok<any>(
      await as("listing", seller).createBidRequest(
        home,
        "9 Lake Street",
        "Orlando",
        "Orange",
        "32801",
        "seller@example.com",
        [3n],
        [2n],
        [1800n],
        BigInt(Date.now() + 30 * DAY_MS) * 1_000_000n,
        [],
        "",
        { Seven: null },
      ),
    ).id;
    for (const [who, name] of [
      [agentA, "Ann Agent"],
      [agentB, "Bea Broker"],
      [agentC, "Cal Closer"],
      [admin, "Ada Admin"],
    ] as const) {
      ok(await register(who, name));
      await verifyAgentChecked((w) => as("agent", w), admin, who);
    }
    await enrolInBrokerage((who) => as("agent", who), admin, broker, [agentA, agentB, agentC]);
  }, 180_000);

  afterAll(async () => {
    await pic?.tearDown();
  });

  it("counts no live auction before the first bid", async () => {
    expect(await as("listing", seller).liveAuctionCount()).toBe(0n);
  });

  it("won't take a bid from an admin account", async () => {
    expect(errText(await bid(admin, 200n))).toMatch(/admin/i);
    expect(await as("listing", admin).getMyProposals()).toEqual([]);
  });

  it("shows an admin no bid before the seller sees them", async () => {
    ok(await bid(agentA, 250n));
    expect(await as("listing", seller).liveAuctionCount()).toBe(1n);
    expect(await as("listing", admin).getProposalsForRequest(requestId)).toEqual([]);
    expect(await as("listing", seller).getProposalsForRequest(requestId)).toEqual([]);
    expect((await as("listing", agentA).getProposalsForRequest(requestId)).map((p: any) => p.isMine)).toEqual([true]);
  });

  it("shows an admin no bid after the seller sees them either", async () => {
    ok(await bid(agentB, 275n));
    ok(await bid(agentC, 300n));
    expect((await as("listing", seller).getProposalsForRequest(requestId)).length).toBe(3);
    expect(await as("listing", admin).getProposalsForRequest(requestId)).toEqual([]);
    // Bid progress (a count, no terms) stays open to admins for support.
    expect(ok<any>(await as("listing", admin).getBidProgress(requestId)).count).toBe(3n);
  });

  it("won't make an agent with a bid in an admin", async () => {
    expect(errText(await as("listing", admin).addAdmin(agentA.getPrincipal(), ""))).toMatch(/bid/i);
    expect(errKey(await as("listing", agentA).setPlatformFeeCents(1n))).toBe("NotAuthorized");
  });

  it("gives the email Worker bid statuses without terms, through its own role", async () => {
    expect(errKey(await as("listing", agentA).addBidStatusReader(reader.getPrincipal()))).toBe("NotAuthorized");
    expect(errKey(await as("listing", reader).relayGetProposalStatuses(requestId))).toBe("NotAuthorized");
    ok(await as("listing", admin).addBidStatusReader(reader.getPrincipal()));

    const statuses = ok<any[]>(await as("listing", reader).relayGetProposalStatuses(requestId));
    expect(statuses.map((s) => [s.letter, s.agentId.toText(), Object.keys(s.status)[0]])).toEqual([
      ["A", agentA.getPrincipal().toText(), "Pending"],
      ["B", agentB.getPrincipal().toText(), "Pending"],
      ["C", agentC.getPrincipal().toText(), "Pending"],
    ]);
    expect(Object.keys(statuses[0]).sort()).toEqual(["agentId", "createdAt", "id", "letter", "requestId", "status"]);
    // Admins and agents don't get this view.
    expect(errKey(await as("listing", admin).relayGetProposalStatuses(requestId))).toBe("NotAuthorized");
    expect(errKey(await as("listing", agentA).relayGetProposalStatuses(requestId))).toBe("NotAuthorized");
    expect(errKey(await as("listing", reader).relayGetProposalStatuses("BID_404"))).toBe("NotFound");

    // The Worker mails the seller, so it reads the request unredacted, but no bid terms.
    expect(ok<any>(await as("listing", reader).getBidRequest(requestId)).homeownerEmail).toBe("seller@example.com");
    expect(await as("listing", reader).getProposalsForRequest(requestId)).toEqual([]);

    expect(errKey(await as("listing", agentA).removeBidStatusReader(reader.getPrincipal()))).toBe("NotAuthorized");
    ok(await as("listing", admin).removeBidStatusReader(reader.getPrincipal()));
    expect(errKey(await as("listing", reader).relayGetProposalStatuses(requestId))).toBe("NotAuthorized");
    expect(ok<any>(await as("listing", reader).getBidRequest(requestId)).homeownerEmail).toBe("");
  });

  // PT-1 (security review 2026-12-27): threads are between the seller and one
  // agent, and talk turns to commission, so an admin neither reads nor posts.
  it("keeps admins out of the seller's message threads with agents", async () => {
    const [mine] = await as("listing", agentA).getMyProposals();
    ok(await as("listing", seller).postMessage(mine.id, "What would you charge?", { seller: null }));
    ok(await as("listing", agentA).postMessage(mine.id, "2.5%, or 2% with a 60-day term.", { agent: null }));

    expect(ok<any[]>(await as("listing", seller).getThread(mine.id)).length).toBe(2);
    expect(ok<any[]>(await as("listing", agentA).getThread(mine.id)).length).toBe(2);
    expect(errKey(await as("listing", agentB).getThread(mine.id))).toBe("NotAuthorized");
    expect(errKey(await as("listing", admin).getThread(mine.id))).toBe("NotAuthorized");
    expect(errKey(await as("listing", admin).postMessage(mine.id, "Seller here: what's your floor?", { seller: null }))).toBe(
      "NotAuthorized",
    );
    expect(errKey(await as("listing", admin).postMessage(mine.id, "hi", { agent: null }))).toBe("NotAuthorized");
    expect(ok<any[]>(await as("listing", seller).getThread(mine.id)).length).toBe(2);
  });

  it("stops counting the auction once it is cancelled", async () => {
    ok(await as("listing", seller).cancelBidRequest(requestId));
    expect(await as("listing", seller).liveAuctionCount()).toBe(0n);
  });

  it("lets an agent with no live bid become an admin", async () => {
    ok(await as("listing", admin).addAdmin(agentA.getPrincipal(), ""));
    expect(errText(await bid(agentA, 250n))).not.toBe("ok");
  });
});
