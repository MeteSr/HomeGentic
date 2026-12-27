// Generated from ../declarations/agent.ts by scripts/gen-declaration-types.mjs. Do not edit;
// change the declaration and run `npm run gen:declaration-types`.
import type { ActorMethod } from "@icp-sdk/core/agent";
import type { Principal } from "@icp-sdk/core/principal";

export type Error =
  | { Paused: null }
  | { InvalidInput: string }
  | { NotFound: null }
  | { NotAuthorized: null }
  | { DuplicateReview: null }
  | { AlreadyExists: null }
  | { RateLimited: null }
  | { Unavailable: string };

export type AddReviewArgs = {
  agentId: Principal;
  comment: string;
  rating: bigint;
  transactionId: string;
};

export type AgentReview = {
  id: string;
  createdAt: bigint;
  agentId: Principal;
  comment: string;
  reviewerPrincipal: Principal;
  rating: bigint;
  transactionId: string;
};

export type BidderBrokerage = {
  broker: Principal;
  name: string;
  billingEmail: string;
  licenseNumber: string;
};

export type AgentProfile = {
  id: Principal;
  bio: string;
  cardOnFile: boolean;
  name: string;
  createdAt: bigint;
  lastVerifiedAt: bigint;
  email: string;
  brokerage: string;
  updatedAt: bigint;
  isVerified: boolean;
  listingsLast12Months: bigint;
  avgDaysOnMarket: bigint;
  licenseNumber: string;
  phone: string;
  county: string;
  serviceCities: string[];
  licenseState: string;
};

export type Brokerage = {
  verified: boolean;
  broker: Principal;
  agreementVersion: string;
  name: string;
  createdAt: bigint;
  updatedAt: bigint;
  brokerLicenseNumber: string;
  billingEmail: string;
  licenseNumber: string;
  agreementAcceptedAt: bigint;
  brokerName: string;
};

export type BrokeragePublic = {
  verified: boolean;
  name: string;
  licenseNumber: string;
};

export type BrokerageAgent = {
  name: string;
  agentId: Principal;
  approved: boolean;
  licenseNumber: string;
  requestedAt: bigint;
};

export type LicenceCheckView = {
  expiresAt: bigint;
  licenseNumber: string;
  confirmed: boolean;
};

export type Membership = {
  brokerage: string;
  approved: boolean;
  requestedAt: bigint;
};

export type RegisterArgs = {
  bio: string;
  name: string;
  email: string;
  brokerage: string;
  licenseNumber: string;
  phone: string;
  county: string;
  serviceCities: string[];
  licenseState: string;
};

export type BrokerageArgs = {
  agreementVersion: string;
  name: string;
  brokerLicenseNumber: string;
  billingEmail: string;
  licenseNumber: string;
  brokerName: string;
};

/** The methods this declaration lists, for `lazyActor<_SERVICE>(idlFactory, canisterId)`. */
export interface _SERVICE {
  addAdmin: ActorMethod<[Principal], { ok: null } | { err: Error }>;
  addReview: ActorMethod<[AddReviewArgs], { ok: AgentReview } | { err: Error }>;
  approveAgent: ActorMethod<[Principal], { ok: null } | { err: Error }>;
  bidderBrokerage: ActorMethod<[Principal], [] | [BidderBrokerage]>;
  clearUnverifiedBrokerages: ActorMethod<[], { ok: bigint } | { err: Error }>;
  confirmLicenceCheck: ActorMethod<[string], { ok: null } | { err: Error }>;
  countVerifiedAgentsForCities: ActorMethod<[string[]], bigint[]>;
  deleteMyData: ActorMethod<[], { ok: bigint } | { err: Error }>;
  getAgentsForCity: ActorMethod<[string, bigint], AgentProfile[]>;
  getAllBrokerages: ActorMethod<[], { ok: Brokerage[] } | { err: Error }>;
  getAllProfiles: ActorMethod<[], AgentProfile[]>;
  getBrokerage: ActorMethod<[string], [] | [BrokeragePublic]>;
  getBrokerageAgents: ActorMethod<[], BrokerageAgent[]>;
  getLicenceCheck: ActorMethod<[Principal], [] | [LicenceCheckView]>;
  getMyBrokerage: ActorMethod<[], [] | [Brokerage]>;
  getMyLicenceCheck: ActorMethod<[], [] | [LicenceCheckView]>;
  getMyMembership: ActorMethod<[], [] | [Membership]>;
  getMyProfile: ActorMethod<[], [] | [AgentProfile]>;
  getProfile: ActorMethod<[Principal], [] | [AgentProfile]>;
  getProfilesByCounty: ActorMethod<[string], AgentProfile[]>;
  getReferralAgreementVersion: ActorMethod<[], string>;
  getReviews: ActorMethod<[Principal], AgentReview[]>;
  initAdmins: ActorMethod<[Principal[], string], { ok: null } | { err: Error }>;
  isVerifiedAgent: ActorMethod<[Principal], boolean>;
  joinBrokerage: ActorMethod<[string], { ok: Membership } | { err: Error }>;
  leaveBrokerage: ActorMethod<[], { ok: null } | { err: Error }>;
  metrics: ActorMethod<
    [],
    {
      totalAgents: bigint;
      isPaused: boolean;
      totalReviews: bigint;
      verifiedAgents: bigint;
    }
  >;
  pause: ActorMethod<[[] | [bigint]], { ok: null } | { err: Error }>;
  recordListingClose: ActorMethod<[Principal, bigint], { ok: null } | { err: Error }>;
  register: ActorMethod<[RegisterArgs], { ok: AgentProfile } | { err: Error }>;
  registerBrokerage: ActorMethod<[BrokerageArgs], { ok: Brokerage } | { err: Error }>;
  removeAdmin: ActorMethod<[Principal], { ok: null } | { err: Error }>;
  removeBrokerageAgent: ActorMethod<[Principal], { ok: null } | { err: Error }>;
  revokeAgent: ActorMethod<[Principal], { ok: AgentProfile } | { err: Error }>;
  revokeBrokerage: ActorMethod<[string], { ok: null } | { err: Error }>;
  setBootstrapNonce: ActorMethod<[string], undefined>;
  setCardOnFile: ActorMethod<[boolean], { ok: null } | { err: Error }>;
  setListingCanisterId: ActorMethod<[string], { ok: null } | { err: Error }>;
  setUpdateRateLimit: ActorMethod<[bigint], { ok: null } | { err: Error }>;
  startLicenceCheck: ActorMethod<[Principal], { ok: string } | { err: Error }>;
  unpause: ActorMethod<[], { ok: null } | { err: Error }>;
  updateProfile: ActorMethod<[RegisterArgs], { ok: AgentProfile } | { err: Error }>;
  verifyAgent: ActorMethod<[Principal], { ok: AgentProfile } | { err: Error }>;
  verifyBrokerage: ActorMethod<[string], { ok: null } | { err: Error }>;
}
