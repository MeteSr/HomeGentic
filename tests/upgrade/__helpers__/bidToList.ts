/**
 * Bid to List set-up shared by the PocketIC suites: it is closed until
 * HomeGentic's brokerage licence is set and an admin opens it, and an agent
 * may bid only from a verified brokerage whose broker approved them.
 */

import type { Identity } from "@icp-sdk/core/agent";

type R = { ok: unknown } | { err: Record<string, unknown> };
function ok(r: R): void {
  if ("err" in r) throw new Error(`Expected ok, got err: ${JSON.stringify(r.err)}`);
}

/**
 * Verifies an agent the way an admin must (PT-2, security review 2026-12-27):
 * the admin starts a licence check, which gives a one-time code to send to
 * the contact DBPR lists for the agent's licence; the agent enters it; only
 * then does verifyAgent pass. `agentAs(who)` returns the agent canister's
 * actor as `who`. Builds from before the check (an upgrade suite's base) have
 * no startLicenceCheck, and there verifyAgent alone does it.
 */
export async function verifyAgentChecked(agentAs: (who: Identity) => any, admin: Identity, agent: Identity): Promise<void> {
  const adminActor = agentAs(admin);
  if (typeof adminActor.startLicenceCheck === "function") {
    const code = await adminActor.startLicenceCheck(agent.getPrincipal());
    if ("err" in code) throw new Error(`startLicenceCheck: ${JSON.stringify(code.err)}`);
    ok(await agentAs(agent).confirmLicenceCheck(code.ok));
  }
  ok(await adminActor.verifyAgent(agent.getPrincipal()));
}

/** Sets HomeGentic's brokerage licence and opens Bid to List (`listing` acts as an admin). */
export async function openBidToList(listing: any): Promise<void> {
  ok(await listing.setHomeGenticBrokerage("HomeGentic, Inc.", "CQ1234567", "Broker of Record"));
  ok(await listing.setBidToListOpen(true));
}

/**
 * Signs `broker` up a brokerage, has each agent (who must already have an
 * agent profile) join it, approves them, and verifies the brokerage. The
 * broker first gets a verified agent profile of their own under the broker
 * licence they sign the brokerage up with (PT-6), unless they have one.
 * `agentAs(who)` returns the agent canister's actor as `who`; `admin` is the
 * agent canister's admin.
 */
export async function enrolInBrokerage(
  agentAs: (who: Identity) => any,
  admin: Identity,
  broker: Identity,
  agents: Identity[],
  licenseNumber = "CQ9000001",
  name = "Sunshine Realty",
): Promise<void> {
  const agreementVersion = await agentAs(broker).getReferralAgreementVersion();
  const brokerLicenseNumber = `BK-${licenseNumber}`;
  if ((await agentAs(broker).getMyProfile()).length === 0) {
    ok(
      await agentAs(broker).register({
        name: "Pat Broker",
        brokerage: name,
        licenseNumber: brokerLicenseNumber,
        licenseState: "FL",
        county: "Orange",
        serviceCities: ["orlando"],
        bio: "",
        phone: "",
        email: "pat@brokerage.test",
      }),
    );
    await verifyAgentChecked(agentAs, admin, broker);
  }
  ok(
    await agentAs(broker).registerBrokerage({
      licenseNumber,
      name,
      brokerName: "Pat Broker",
      brokerLicenseNumber,
      billingEmail: "billing@brokerage.test",
      agreementVersion,
    }),
  );
  for (const a of agents) {
    ok(await agentAs(a).joinBrokerage(licenseNumber));
    ok(await agentAs(broker).approveAgent(a.getPrincipal()));
  }
  ok(await agentAs(admin).verifyBrokerage(licenseNumber));
}
