/**
 * Bid to List through licensed brokerages.
 *
 * Bid to List is run by HomeGentic's own licensed brokerage and stays closed
 * until its licence is set (listing.getBidToListInfo). The referral fee for a
 * chosen bid is owed broker to broker: a brokerage signs up through its broker,
 * who accepts the current referral agreement; its agents join and the broker
 * approves them (agent canister); the broker sees and pays the fees it owes
 * (fee.getBrokerageFees, then listingService.startFeeCheckout).
 *
 * Without a canister (local mock mode, E2E) Bid to List reads as open with no
 * brokerage, unless a test injects window.__e2e_bidtolist_info,
 * __e2e_brokerage_membership, __e2e_my_brokerage, __e2e_brokerage_agents,
 * __e2e_brokerage_fees or __e2e_affiliate_bid.
 */
import { lazyActor } from "./lazyActor";
import { idlFactory as agentIdl } from "@homegentic/shared/declarations/agent";
import { idlFactory as feeIdl } from "@homegentic/shared/declarations/fee";
import { idlFactory as listingIdl } from "@homegentic/shared/declarations/listing";
import type { _SERVICE as AgentCanister } from "@homegentic/shared/types/agent";
import type * as AgentTypes from "@homegentic/shared/types/agent";
import type { _SERVICE as FeeCanister } from "@homegentic/shared/types/fee";
import type { _SERVICE as ListingCanister } from "@homegentic/shared/types/listing";
import { canisterError } from "./candid";
import { fromRawFee, type FeeRecord } from "./fee";
import { e2eMock } from "@/utils/e2eMock";

const LISTING_CANISTER_ID = process.env.LISTING_CANISTER_ID || "";
const AGENT_CANISTER_ID = process.env.AGENT_CANISTER_ID || "";
const FEE_CANISTER_ID = process.env.FEE_CANISTER_ID || "";

interface AffiliatedBrokerage {
  licenseNumber: string;
  name: string;
}

export interface BidToListInfo {
  open: boolean;
  brokerageName: string;
  brokerageLicense: string;
  brokerOfRecord: string;
  /** Brokerages HomeGentic's broker of record also owns or runs. */
  affiliatedBrokerages: AffiliatedBrokerage[];
}

export interface Brokerage {
  licenseNumber: string;
  name: string;
  brokerName: string;
  brokerLicenseNumber: string;
  billingEmail: string;
  broker: string;
  agreementVersion: string;
  agreementAcceptedAt: number;
  verified: boolean;
}

export interface BrokerageInput {
  licenseNumber: string;
  name: string;
  brokerName: string;
  brokerLicenseNumber: string;
  billingEmail: string;
}

export interface Membership {
  brokerage: string;
  approved: boolean;
  requestedAt: number;
}

export interface BrokerageAgent {
  agentId: string;
  name: string;
  licenseNumber: string;
  approved: boolean;
  requestedAt: number;
}

const MOCK_INFO: BidToListInfo = {
  open: true,
  brokerageName: "",
  brokerageLicense: "",
  brokerOfRecord: "",
  affiliatedBrokerages: [],
};

const ms = (ns: bigint) => Number(ns) / 1_000_000;

function fromRawBrokerage(b: AgentTypes.Brokerage): Brokerage {
  return {
    licenseNumber: b.licenseNumber,
    name: b.name,
    brokerName: b.brokerName,
    brokerLicenseNumber: b.brokerLicenseNumber,
    billingEmail: b.billingEmail,
    broker: b.broker.toText(),
    agreementVersion: b.agreementVersion,
    agreementAcceptedAt: ms(b.agreementAcceptedAt),
    verified: b.verified,
  };
}

function fromRawMembership(m: AgentTypes.Membership): Membership {
  return { brokerage: m.brokerage, approved: m.approved, requestedAt: ms(m.requestedAt) };
}

async function principal(text: string) {
  const { Principal } = await import("@icp-sdk/core/principal");
  return Principal.fromText(text);
}

function createBrokerageService() {
  const listing = lazyActor<ListingCanister>(listingIdl, LISTING_CANISTER_ID);
  const agent = lazyActor<AgentCanister>(agentIdl, AGENT_CANISTER_ID);
  const fee = lazyActor<FeeCanister>(feeIdl, FEE_CANISTER_ID);

  const unit = (r: { ok: null } | { err: unknown }) => {
    if ("err" in r) throw canisterError(r.err as any);
  };

  return {
    reset() {
      listing.reset();
      agent.reset();
      fee.reset();
    },

    async getBidToListInfo(): Promise<BidToListInfo> {
      const injected = e2eMock<Partial<BidToListInfo>>("bidtolist_info");
      if (injected) return { ...MOCK_INFO, ...injected };
      if (!LISTING_CANISTER_ID) return MOCK_INFO;
      const i = await (await listing()).getBidToListInfo();
      return {
        open: i.open,
        brokerageName: i.brokerageName,
        brokerageLicense: i.brokerageLicense,
        brokerOfRecord: i.brokerOfRecord,
        affiliatedBrokerages: i.affiliatedBrokerages.map((a) => ({ licenseNumber: a.licenseNumber, name: a.name })),
      };
    },

    /** Whether a brokerage affiliated with HomeGentic's broker bid on this listing (never which bid). */
    async affiliateHasBid(requestId: string): Promise<boolean> {
      const injected = e2eMock<boolean>("affiliate_bid");
      if (injected !== undefined) return injected;
      if (!LISTING_CANISTER_ID) return false;
      return (await listing()).affiliateHasBid(requestId);
    },

    /** Signs a brokerage up as its broker, accepting the current referral agreement. */
    async registerBrokerage(input: BrokerageInput): Promise<Brokerage> {
      const a = await agent();
      const agreementVersion = await a.getReferralAgreementVersion();
      const r = await a.registerBrokerage({ ...input, agreementVersion });
      if ("err" in r) throw canisterError(r.err);
      return fromRawBrokerage(r.ok);
    },

    /** The brokerage the caller is the broker of. */
    async getMyBrokerage(): Promise<Brokerage | null> {
      if (!AGENT_CANISTER_ID) return e2eMock<Brokerage>("my_brokerage") ?? null;
      const [b] = await (await agent()).getMyBrokerage();
      return b ? fromRawBrokerage(b) : null;
    },

    async getBrokerage(
      licenseNumber: string,
    ): Promise<{ licenseNumber: string; name: string; verified: boolean } | null> {
      if (!AGENT_CANISTER_ID) return null;
      const [b] = await (await agent()).getBrokerage(licenseNumber);
      return b ? { licenseNumber: b.licenseNumber, name: b.name, verified: b.verified } : null;
    },

    async joinBrokerage(licenseNumber: string): Promise<Membership> {
      const r = await (await agent()).joinBrokerage(licenseNumber);
      if ("err" in r) throw canisterError(r.err);
      return fromRawMembership(r.ok);
    },

    async leaveBrokerage(): Promise<void> {
      unit(await (await agent()).leaveBrokerage());
    },

    /** The caller's link to their brokerage, approved or waiting. */
    async getMyMembership(): Promise<Membership | null> {
      if (!AGENT_CANISTER_ID) return e2eMock<Membership>("brokerage_membership") ?? null;
      const [m] = await (await agent()).getMyMembership();
      return m ? fromRawMembership(m) : null;
    },

    async getBrokerageAgents(): Promise<BrokerageAgent[]> {
      if (!AGENT_CANISTER_ID) return e2eMock<BrokerageAgent[]>("brokerage_agents") ?? [];
      return (await (await agent()).getBrokerageAgents()).map((x) => ({
        agentId: x.agentId.toText(),
        name: x.name,
        licenseNumber: x.licenseNumber,
        approved: x.approved,
        requestedAt: ms(x.requestedAt),
      }));
    },

    async approveAgent(agentId: string): Promise<void> {
      unit(await (await agent()).approveAgent(await principal(agentId)));
    },

    async removeBrokerageAgent(agentId: string): Promise<void> {
      unit(await (await agent()).removeBrokerageAgent(await principal(agentId)));
    },

    /** The referral fees the caller's brokerage owes or paid. */
    async getBrokerageFees(): Promise<FeeRecord[]> {
      if (!FEE_CANISTER_ID) return e2eMock<FeeRecord[]>("brokerage_fees") ?? [];
      return (await (await fee()).getBrokerageFees()).map(fromRawFee);
    },
  };
}

export const brokerageService = createBrokerageService();
