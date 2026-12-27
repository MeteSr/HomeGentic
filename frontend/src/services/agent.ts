import { lazyActor } from "./lazyActor";
import { idlFactory } from "@homegentic/shared/declarations/agent";
import type { _SERVICE as AgentCanister } from "@homegentic/shared/types/agent";
import type * as AgentTypes from "@homegentic/shared/types/agent";
import { canisterError } from "./candid";
import { e2eMock } from "@/utils/e2eMock";
export { idlFactory };

const AGENT_CANISTER_ID = process.env.AGENT_CANISTER_ID || "";

export interface AgentProfile {
  id:                   string;
  name:                 string;
  brokerage:            string;
  licenseNumber:        string;
  licenseState:         string;
  county:               string;
  serviceCities:        string[];
  bio:                  string;
  phone:                string;
  email:                string;
  avgDaysOnMarket:      number;
  listingsLast12Months: number;
  isVerified:           boolean;
  lastVerifiedAt:       number; // ms epoch, 0 = never
  cardOnFile:           boolean;
  createdAt:            number;
  updatedAt:            number;
}

/** An agent's licence check (PT-2): expiresAt in ms. */
export interface LicenceCheck {
  licenseNumber: string;
  expiresAt: number;
  confirmed: boolean;
}

export interface RegisterAgentInput {
  name:          string;
  brokerage:     string;
  licenseNumber: string;
  licenseState:  string;
  county:        string;
  serviceCities: string[];
  bio:           string;
  phone:         string;
  email:         string;
}

export interface AgentReview {
  id:                string;
  agentId:           string;
  reviewerPrincipal: string;
  rating:            number;
  comment:           string;
  transactionId:     string;
  createdAt:         number;
}

function fromRawProfile(raw: AgentTypes.AgentProfile): AgentProfile {
  return {
    id:                   raw.id.toText(),
    name:                 raw.name,
    brokerage:            raw.brokerage,
    licenseNumber:        raw.licenseNumber,
    licenseState:         raw.licenseState,
    county:               raw.county,
    serviceCities:        raw.serviceCities,
    bio:                  raw.bio,
    phone:                raw.phone,
    email:                raw.email,
    avgDaysOnMarket:      Number(raw.avgDaysOnMarket),
    listingsLast12Months: Number(raw.listingsLast12Months),
    isVerified:           raw.isVerified,
    lastVerifiedAt:       Number(raw.lastVerifiedAt) / 1_000_000,
    cardOnFile:           raw.cardOnFile,
    createdAt:            Number(raw.createdAt) / 1_000_000,
    updatedAt:            Number(raw.updatedAt) / 1_000_000,
  };
}

function fromRawReview(raw: AgentTypes.AgentReview): AgentReview {
  return {
    id:                raw.id,
    agentId:           raw.agentId.toText(),
    reviewerPrincipal: raw.reviewerPrincipal.toText(),
    rating:            Number(raw.rating),
    comment:           raw.comment,
    transactionId:     raw.transactionId,
    createdAt:         Number(raw.createdAt) / 1_000_000,
  };
}

function createAgentService() {

  const getActor = lazyActor<AgentCanister>(idlFactory, AGENT_CANISTER_ID);

  return {
    reset() { getActor.reset(); },

    async register(input: RegisterAgentInput): Promise<AgentProfile> {
      const actor = await getActor();
      const result = await actor.register(input);
      if ("err" in result) throw canisterError(result.err);
      return fromRawProfile(result.ok);
    },

    async getMyProfile(): Promise<AgentProfile | null> {
      const actor = await getActor();
      const raw = await actor.getMyProfile();
      const p = raw[0];
      return p ? fromRawProfile(p) : null;
    },

    async getProfile(agentId: string): Promise<AgentProfile | null> {
      const { Principal } = await import("@icp-sdk/core/principal");
      const actor = await getActor();
      const raw = await actor.getProfile(Principal.fromText(agentId));
      const p = raw[0];
      return p ? fromRawProfile(p) : null;
    },

    async updateProfile(input: RegisterAgentInput): Promise<AgentProfile> {
      const actor = await getActor();
      const result = await actor.updateProfile(input);
      if ("err" in result) throw canisterError(result.err);
      return fromRawProfile(result.ok);
    },

    async setCardOnFile(onFile: boolean): Promise<void> {
      const actor = await getActor();
      const result = await actor.setCardOnFile(onFile);
      if ("err" in result) throw canisterError(result.err);
    },

    /** Admin only. */
    async verifyAgent(agentId: string): Promise<AgentProfile> {
      const { Principal } = await import("@icp-sdk/core/principal");
      const actor = await getActor();
      const result = await actor.verifyAgent(Principal.fromText(agentId));
      if ("err" in result) throw canisterError(result.err);
      return fromRawProfile(result.ok);
    },

    /**
     * Admin only (PT-2): start a licence check and get its one-time code, to
     * send to the email or phone DBPR lists for the agent's licence.
     */
    async startLicenceCheck(agentId: string): Promise<string> {
      const { Principal } = await import("@icp-sdk/core/principal");
      const actor = await getActor();
      const result = await actor.startLicenceCheck(Principal.fromText(agentId));
      if ("err" in result) throw canisterError(result.err);
      return result.ok;
    },

    /** The agent enters the code HomeGentic sent to their DBPR contact. */
    async confirmLicenceCheck(code: string): Promise<void> {
      const actor = await getActor();
      const result = await actor.confirmLicenceCheck(code.trim());
      if ("err" in result) throw canisterError(result.err);
    },

    /** The caller's licence check, if one was started: never the code itself. */
    async getMyLicenceCheck(): Promise<LicenceCheck | null> {
      const actor = await getActor();
      const [c] = await actor.getMyLicenceCheck();
      return c ? { licenseNumber: c.licenseNumber, expiresAt: Number(c.expiresAt / 1_000_000n), confirmed: c.confirmed } : null;
    },

    /**
     * Verified agents serving each city (public counts, no profiles). E2E:
     * window.__e2e_agent_counts = { [lowercased city]: n }.
     */
    async countVerifiedAgents(cities: string[]): Promise<number[]> {
      const e2e = typeof window !== "undefined" ? e2eMock("agent_counts") : undefined;
      if (e2e) return cities.map((c) => Number(e2e[c.trim().toLowerCase()] ?? 0));
      if (cities.length === 0) return [];
      const actor = await getActor();
      return (await actor.countVerifiedAgentsForCities(cities)).map(Number);
    },

    async isVerifiedAgent(principal: string): Promise<boolean> {
      const { Principal } = await import("@icp-sdk/core/principal");
      const actor = await getActor();
      return await actor.isVerifiedAgent(Principal.fromText(principal));
    },

    async addReview(agentId: string, rating: number, comment: string, transactionId: string): Promise<AgentReview> {
      const { Principal } = await import("@icp-sdk/core/principal");
      const actor = await getActor();
      const result = await actor.addReview({
        agentId: Principal.fromText(agentId), rating: BigInt(rating), comment, transactionId,
      });
      if ("err" in result) throw canisterError(result.err);
      return fromRawReview(result.ok);
    },

    async getReviews(agentId: string): Promise<AgentReview[]> {
      const { Principal } = await import("@icp-sdk/core/principal");
      const actor = await getActor();
      const raw = await actor.getReviews(Principal.fromText(agentId));
      return raw.map(fromRawReview);
    },
  };
}

export const agentService = createAgentService();
