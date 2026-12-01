// Candid interface for the report canister — keep in sync with backend/report/main.mo
export const idlFactory = ({ IDL }: any) => {
  const VisibilityLevel = IDL.Variant({ Public: IDL.Null, BuyerOnly: IDL.Null });

  const JobInput = IDL.Record({
    serviceType:    IDL.Text,
    description:    IDL.Text,
    contractorName: IDL.Opt(IDL.Text),
    amountCents:    IDL.Nat,
    date:           IDL.Text,
    isDiy:          IDL.Bool,
    permitNumber:   IDL.Opt(IDL.Text),
    warrantyMonths: IDL.Opt(IDL.Nat),
    isVerified:     IDL.Bool,
    status:         IDL.Text,
  });

  const PropertyInput = IDL.Record({
    address:           IDL.Text,
    city:              IDL.Text,
    state:             IDL.Text,
    zipCode:           IDL.Text,
    propertyType:      IDL.Text,
    yearBuilt:         IDL.Nat,
    squareFeet:        IDL.Nat,
    verificationLevel: IDL.Text,
  });

  const RecurringServiceInput = IDL.Record({
    serviceType:   IDL.Text,
    providerName:  IDL.Text,
    frequency:     IDL.Text,
    status:        IDL.Text,
    startDate:     IDL.Text,
    lastVisitDate: IDL.Opt(IDL.Text),
    totalVisits:   IDL.Nat,
  });

  const RoomInput = IDL.Record({
    name:         IDL.Text,
    floorType:    IDL.Text,
    paintColor:   IDL.Text,
    paintBrand:   IDL.Text,
    paintCode:    IDL.Text,
    fixtureCount: IDL.Nat,
  });

  const ReportSnapshot = IDL.Record({
    snapshotId:        IDL.Text,
    propertyId:        IDL.Text,
    generatedBy:       IDL.Principal,
    address:           IDL.Text,
    city:              IDL.Text,
    state:             IDL.Text,
    zipCode:           IDL.Text,
    propertyType:      IDL.Text,
    yearBuilt:         IDL.Nat,
    squareFeet:        IDL.Nat,
    verificationLevel: IDL.Text,
    jobs:              IDL.Vec(JobInput),
    recurringServices: IDL.Vec(RecurringServiceInput),
    rooms:             IDL.Opt(IDL.Vec(RoomInput)),
    totalAmountCents:  IDL.Nat,
    verifiedJobCount:  IDL.Nat,
    diyJobCount:       IDL.Nat,
    permitCount:       IDL.Nat,
    generatedAt:       IDL.Int,
  });

  const ShareLink = IDL.Record({
    token:      IDL.Text,
    snapshotId: IDL.Text,
    propertyId: IDL.Text,
    createdBy:  IDL.Principal,
    expiresAt:  IDL.Opt(IDL.Int),
    visibility: VisibilityLevel,
    viewCount:  IDL.Nat,
    isActive:   IDL.Bool,
    createdAt:  IDL.Int,
  });

  const PermitCounts = IDL.Record({
    open:       IDL.Nat,
    closed:     IDL.Nat,
    expired:    IDL.Nat,
    unrecorded: IDL.Nat,
  });
  const CloseoutView = IDL.Record({
    permits:             IDL.Opt(PermitCounts),
    largeJobs:           IDL.Nat,
    largeJobsWithWaiver: IDL.Nat,
    thresholdCents:      IDL.Nat,
  });
  const Error = IDL.Variant({
    NotFound:            IDL.Null,
    Expired:             IDL.Null,
    Revoked:             IDL.Null,
    NotAuthorized:       IDL.Null,
    InvalidInput:        IDL.Text,
    UnverifiedProperty:  IDL.Null,
    Paused: IDL.Null,
    RateLimited: IDL.Null,
    Unavailable: IDL.Text,
  });

  const SensorSummary = IDL.Record({
    deviceId:    IDL.Text,
    name:        IDL.Text,
    source:      IDL.Text,
    isActive:    IDL.Bool,
    lastEventAt: IDL.Opt(IDL.Int),
    eventCount:  IDL.Nat,
  });

  const AlertSummary = IDL.Record({
    alertId:         IDL.Text,
    eventType:       IDL.Text,
    severity:        IDL.Text,
    timestamp:       IDL.Int,
    resolvedByJobId: IDL.Opt(IDL.Text),
  });

  const RiskProfile = IDL.Record({
    schemaVersion:    IDL.Text,
    token:            IDL.Text,
    propertyId:       IDL.Text,
    generatedAt:      IDL.Int,
    expiresAt:        IDL.Opt(IDL.Int),
    maintenanceScore: IDL.Nat,
    verificationLevel: IDL.Text,
    sensorCoverage:   IDL.Vec(SensorSummary),
    recentAlerts:     IDL.Vec(AlertSummary),
    openJobs:         IDL.Nat,
    verifiedJobCount: IDL.Nat,
    permitCount:      IDL.Nat,
  });

  const RiskProfileError = IDL.Variant({
    NotFound:      IDL.Null,
    Expired:       IDL.Null,
    NotAuthorized: IDL.Null,
    InvalidInput:  IDL.Text,
  });

  const BillsCategory = IDL.Variant({
    Electric: IDL.Null, Gas: IDL.Null, Water: IDL.Null, Internet: IDL.Null,
    Telecom: IDL.Null, OtherUtility: IDL.Null, PropertyTax: IDL.Null,
    HOA: IDL.Null, HomeInsurance: IDL.Null,
  });
  const BillsBasis = IDL.Variant({ Statements: IDL.Nat, Scheduled: IDL.Null });
  const BillsSummaryLine = IDL.Record({
    category:        BillsCategory,
    avgMonthlyCents: IDL.Nat,
    basis:           BillsBasis,
  });
  const BillsSummary = IDL.Record({
    lines: IDL.Vec(BillsSummaryLine),
    asOf:  IDL.Text,
  });

  // Signed statement over a report or score certificate (see report/main.mo
  // "Signed attestations"): message is the exact JSON that was signed.
  const Attestation = IDL.Record({
    message:   IDL.Text,
    signature: IDL.Vec(IDL.Nat8),
    publicKey: IDL.Vec(IDL.Nat8),
    keyName:   IDL.Text,
    signedAt:  IDL.Int,
  });
  return IDL.Service({
    getApiDoc: IDL.Func([], [IDL.Text], ["query"]),
    // Score certificates: the canister builds and signs the payload itself
    // (the text argument is kept for compatibility and not stored).
    issueCert:  IDL.Func([IDL.Text, IDL.Text], [IDL.Variant({ ok: IDL.Text, err: Error })], []),
    verifyCert: IDL.Func([IDL.Text], [IDL.Opt(IDL.Text)], ["query"]),
    // Params 1-6 match the original interface; 7-12 are new trailing opt args.
    generateReport: IDL.Func(
      [IDL.Text, PropertyInput, IDL.Vec(JobInput), IDL.Vec(RecurringServiceInput),
       IDL.Opt(IDL.Nat), VisibilityLevel,
       IDL.Opt(IDL.Vec(RoomInput)), IDL.Opt(IDL.Bool), IDL.Opt(IDL.Bool), IDL.Opt(IDL.Bool), IDL.Opt(IDL.Bool),
       IDL.Opt(BillsSummary)],
      [IDL.Variant({ ok: ShareLink, err: Error })],
      []
    ),
    // getReport returns a tuple (ShareLink, ReportSnapshot) on success
    getReport: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: IDL.Tuple(ShareLink, ReportSnapshot), err: Error })],
      []
    ),
    getBillsSummary: IDL.Func([IDL.Text], [IDL.Opt(BillsSummary)], ["query"]),
    // #716: permit counts and larger contractor jobs with a lien waiver on file.
    getReportCloseout: IDL.Func([IDL.Text], [IDL.Opt(CloseoutView)], ["query"]),
    hasActivePublicShareLink: IDL.Func([IDL.Text], [IDL.Bool], ["query"]),
    findPublicReport: IDL.Func([IDL.Text], [IDL.Opt(IDL.Record({
      token:             IDL.Text,
      address:           IDL.Text,
      city:              IDL.Text,
      state:             IDL.Text,
      zipCode:           IDL.Text,
      propertyType:      IDL.Text,
      yearBuilt:         IDL.Nat,
      verificationLevel: IDL.Text,
    }))], ["query"]),
    setAllowPublicReports: IDL.Func([IDL.Bool], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
    getAllowPublicReports: IDL.Func([], [IDL.Bool], ["query"]),
    listShareLinks: IDL.Func([IDL.Text], [IDL.Vec(ShareLink)], []),
    getMyReports: IDL.Func([IDL.Vec(IDL.Text)], [IDL.Vec(ReportSnapshot)], ["query"]),
    revokeShareLink: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: IDL.Null, err: Error })],
      []
    ),
    deleteMyData: IDL.Func([], [IDL.Variant({ ok: IDL.Nat, err: Error })], []),
    generateRiskProfile: IDL.Func(
      [IDL.Text, IDL.Opt(IDL.Nat), IDL.Text],
      [IDL.Variant({ ok: RiskProfile, err: RiskProfileError })],
      []
    ),
    getRiskProfile: IDL.Func(
      [IDL.Text],
      [IDL.Variant({ ok: RiskProfile, err: RiskProfileError })],
      ["query"]
    ),
    getReportAttestation: IDL.Func([IDL.Text], [IDL.Opt(Attestation)], ["query"]),
    getReportScore:       IDL.Func([IDL.Text], [IDL.Opt(IDL.Nat)], ["query"]),
    getCertAttestation:   IDL.Func([IDL.Text], [IDL.Opt(Attestation)], ["query"]),
    getAttestationKey:    IDL.Func(
      [],
      [IDL.Opt(IDL.Record({ keyName: IDL.Text, publicKey: IDL.Vec(IDL.Nat8) }))],
      ["query"]
    ),
    refreshAttestationKey: IDL.Func([], [IDL.Variant({ ok: IDL.Vec(IDL.Nat8), err: Error })], []),
    setAttestationKeyName: IDL.Func([IDL.Text], [IDL.Variant({ ok: IDL.Null, err: Error })], []),
  });
};
