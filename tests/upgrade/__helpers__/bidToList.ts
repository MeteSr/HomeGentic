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

/** Sets HomeGentic's brokerage licence and opens Bid to List (`listing` acts as an admin). */
export async function openBidToList(listing: any): Promise<void> {
  ok(await listing.setHomeGenticBrokerage("HomeGentic, Inc.", "CQ1234567", "Broker of Record"));
  ok(await listing.setBidToListOpen(true));
}

/**
 * Signs `broker` up a brokerage, has each agent (who must already have an
 * agent profile) join it, approves them, and verifies the brokerage.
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
  ok(
    await agentAs(broker).registerBrokerage({
      licenseNumber,
      name,
      brokerName: "Pat Broker",
      brokerLicenseNumber: `BK-${licenseNumber}`,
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
