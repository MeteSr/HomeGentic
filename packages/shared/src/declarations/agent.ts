// Candid interface for the agent canister — keep in sync with backend/agent/main.mo
export const idlFactory = ({ IDL }: any) => {
  const AgentProfile = IDL.Record({
    id:                   IDL.Principal,
    name:                 IDL.Text,
    brokerage:            IDL.Text,
    licenseNumber:        IDL.Text,
    licenseState:         IDL.Text,
    county:               IDL.Text,
    serviceCities:        IDL.Vec(IDL.Text),
    bio:                  IDL.Text,
    phone:                IDL.Text,
    email:                IDL.Text,
    avgDaysOnMarket:      IDL.Nat,
    listingsLast12Months: IDL.Nat,
    isVerified:           IDL.Bool,
    lastVerifiedAt:       IDL.Int,
    cardOnFile:           IDL.Bool,
    createdAt:            IDL.Int,
    updatedAt:            IDL.Int,
  });

  const RegisterArgs = IDL.Record({
    name:          IDL.Text,
    brokerage:     IDL.Text,
    licenseNumber: IDL.Text,
    licenseState:  IDL.Text,
    county:        IDL.Text,
    serviceCities: IDL.Vec(IDL.Text),
    bio:           IDL.Text,
    phone:         IDL.Text,
    email:         IDL.Text,
  });

  const AgentReview = IDL.Record({
    id:                IDL.Text,
    agentId:           IDL.Principal,
    reviewerPrincipal: IDL.Principal,
    rating:            IDL.Nat,
    comment:           IDL.Text,
    transactionId:     IDL.Text,
    createdAt:         IDL.Int,
  });

  const AddReviewArgs = IDL.Record({
    agentId:       IDL.Principal,
    rating:        IDL.Nat,
    comment:       IDL.Text,
    transactionId: IDL.Text,
  });

  const Brokerage = IDL.Record({
    licenseNumber:       IDL.Text,
    name:                IDL.Text,
    brokerName:          IDL.Text,
    brokerLicenseNumber: IDL.Text,
    billingEmail:        IDL.Text,
    broker:              IDL.Principal,
    agreementVersion:    IDL.Text,
    agreementAcceptedAt: IDL.Int,
    verified:            IDL.Bool,
    createdAt:           IDL.Int,
    updatedAt:           IDL.Int,
  });

  const BrokerageArgs = IDL.Record({
    licenseNumber:       IDL.Text,
    name:                IDL.Text,
    brokerName:          IDL.Text,
    brokerLicenseNumber: IDL.Text,
    billingEmail:        IDL.Text,
    agreementVersion:    IDL.Text,
  });

  const BrokeragePublic = IDL.Record({
    licenseNumber: IDL.Text,
    name:          IDL.Text,
    verified:      IDL.Bool,
  });

  const Membership = IDL.Record({
    brokerage:   IDL.Text,
    approved:    IDL.Bool,
    requestedAt: IDL.Int,
  });

  const BrokerageAgent = IDL.Record({
    agentId:       IDL.Principal,
    name:          IDL.Text,
    licenseNumber: IDL.Text,
    approved:      IDL.Bool,
    requestedAt:   IDL.Int,
  });

  const BidderBrokerage = IDL.Record({
    licenseNumber: IDL.Text,
    name:          IDL.Text,
    broker:        IDL.Principal,
    billingEmail:  IDL.Text,
  });

  // PT-2: an agent's licence check, without its code.
  const LicenceCheckView = IDL.Record({
    licenseNumber: IDL.Text,
    expiresAt:     IDL.Int,
    confirmed:     IDL.Bool,
  });

  const Error = IDL.Variant({
    NotFound: IDL.Null, NotAuthorized: IDL.Null, AlreadyExists: IDL.Null,
    DuplicateReview: IDL.Null, InvalidInput: IDL.Text,
    Paused: IDL.Null,
    RateLimited: IDL.Null,
    Unavailable: IDL.Text,
  });

  return IDL.Service({
    register: IDL.Func([RegisterArgs], [IDL.Variant({ ok: AgentProfile, err: Error })], []),
    deleteMyData: IDL.Func([], [IDL.Variant({ ok: IDL.Nat, err: Error })], []),
    getMyProfile: IDL.Func([], [IDL.Opt(AgentProfile)], ["query"]),
    getProfile: IDL.Func([IDL.Principal], [IDL.Opt(AgentProfile)], ["query"]),
    getAllProfiles: IDL.Func([], [IDL.Vec(AgentProfile)], ["query"]),
    getProfilesByCounty: IDL.Func([IDL.Text], [IDL.Vec(AgentProfile)], ["query"]),
    getAgentsForCity: IDL.Func([IDL.Text, IDL.Nat], [IDL.Vec(AgentProfile)], ["query"]),
    updateProfile: IDL.Func([RegisterArgs], [IDL.Variant({ ok: AgentProfile, err: Error })], []),
    setCardOnFile: IDL.Func([IDL.Bool], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    verifyAgent: IDL.Func([IDL.Principal], [IDL.Variant({ ok: AgentProfile, err: Error })], []),
    revokeAgent: IDL.Func([IDL.Principal], [IDL.Variant({ ok: AgentProfile, err: Error })], []),
    // Licence checks before verifyAgent (PT-2)
    startLicenceCheck: IDL.Func([IDL.Principal], [IDL.Variant({ ok: IDL.Text, err: Error })], []),
    confirmLicenceCheck: IDL.Func([IDL.Text], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    getMyLicenceCheck: IDL.Func([], [IDL.Opt(LicenceCheckView)], ["query"]),
    getLicenceCheck: IDL.Func([IDL.Principal], [IDL.Opt(LicenceCheckView)], ["query"]),
    countVerifiedAgentsForCities: IDL.Func([IDL.Vec(IDL.Text)], [IDL.Vec(IDL.Nat)], ["query"]),
    isVerifiedAgent: IDL.Func([IDL.Principal], [IDL.Bool], ["query"]),
    recordListingClose: IDL.Func([IDL.Principal, IDL.Nat], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    addReview: IDL.Func([AddReviewArgs], [IDL.Variant({ ok: AgentReview, err: Error })], []),
    getReviews: IDL.Func([IDL.Principal], [IDL.Vec(AgentReview)], ["query"]),
    // Brokerages (Bid to List referral fees are paid broker to broker)
    getReferralAgreementVersion: IDL.Func([], [IDL.Text], ["query"]),
    registerBrokerage: IDL.Func([BrokerageArgs], [IDL.Variant({ ok: Brokerage, err: Error })], []),
    getMyBrokerage: IDL.Func([], [IDL.Opt(Brokerage)], ["query"]),
    getBrokerage: IDL.Func([IDL.Text], [IDL.Opt(BrokeragePublic)], ["query"]),
    joinBrokerage: IDL.Func([IDL.Text], [IDL.Variant({ ok: Membership, err: Error })], []),
    leaveBrokerage: IDL.Func([], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    getMyMembership: IDL.Func([], [IDL.Opt(Membership)], ["query"]),
    approveAgent: IDL.Func([IDL.Principal], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    removeBrokerageAgent: IDL.Func([IDL.Principal], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    getBrokerageAgents: IDL.Func([], [IDL.Vec(BrokerageAgent)], ["query"]),
    getAllBrokerages: IDL.Func([], [IDL.Variant({ ok: IDL.Vec(Brokerage), err: Error })], ["query"]),
    verifyBrokerage: IDL.Func([IDL.Text], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    revokeBrokerage: IDL.Func([IDL.Text], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    clearUnverifiedBrokerages: IDL.Func([], [IDL.Variant({ ok: IDL.Nat, err: Error })], []),
    bidderBrokerage: IDL.Func([IDL.Principal], [IDL.Opt(BidderBrokerage)], ["query"]),
    setListingCanisterId: IDL.Func([IDL.Text], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    setUpdateRateLimit: IDL.Func([IDL.Nat], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    initAdmins: IDL.Func([IDL.Vec(IDL.Principal), IDL.Text], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    setBootstrapNonce: IDL.Func([IDL.Text], [], []),
    addAdmin: IDL.Func([IDL.Principal], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    removeAdmin: IDL.Func([IDL.Principal], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    pause: IDL.Func([IDL.Opt(IDL.Nat)], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    unpause: IDL.Func([], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    metrics: IDL.Func([], [IDL.Record({
      totalAgents: IDL.Nat, verifiedAgents: IDL.Nat, totalReviews: IDL.Nat, isPaused: IDL.Bool,
    })], ["query"]),
  });
};
