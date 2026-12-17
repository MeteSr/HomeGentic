/**
 * HomeGentic Contractor Canister
 *
 * Contractor profile registration with field validation.
 * Reviews with:
 *   - 10/day/user rate limit
 *   - Composite-key duplicate prevention (reviewer + jobId)
 *   - 1–5 star rating validation
 */

import Array     "mo:core/Array";
import Map       "mo:core/Map";
import Int       "mo:core/Int";
import Iter      "mo:core/Iter";
import Nat       "mo:core/Nat";
import Option    "mo:core/Option";
import Principal "mo:core/Principal";
import Result    "mo:core/Result";
import Text      "mo:core/Text";
import Time      "mo:core/Time";
import ServiceTypes "../shared/ServiceType";
import Index        "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import ApiDoc "ApiDoc";
import Agents "Agents";

persistent actor Contractor {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type ServiceType = ServiceTypes.ServiceType;
  public type AgentScope = Agents.AgentScope;
  public type AgentLink = Agents.AgentLink;
  public type AgentLinkInput = Agents.AgentLinkInput;
  public type AgentVerification = Agents.AgentVerification;
  public type AgentRegistration = Agents.AgentRegistration;
  public type AgentEndpoint = Agents.AgentEndpoint;
  public type AgentEndpointInput = Agents.AgentEndpointInput;

  /// Provenance of a profile — did the contractor self-register, or was this
  /// profile auto-created from a guest countersignature (#518)? Purely
  /// informational for the admin-approval queue; does not affect isVerified,
  /// trustScore, or any scoring/matching logic.
  public type ContractorOrigin = {
    #SelfRegistered;
    #GuestSigned: Text;   // the jobId that triggered profile auto-creation
  };

  public type ContractorProfile = {
    id:            Principal;
    name:          Text;
    specialties:   [ServiceType];
    email:         Text;
    phone:         Text;
    bio:           ?Text;
    licenseNumber: ?Text;
    serviceArea:   ?Text;   // free-text display label (e.g. "Tampa Bay Area")
    serviceZips:   [Text];  // structured 5-digit zip codes used for request filtering
    trustScore:    Nat;
    jobsCompleted: Nat;
    isVerified:    Bool;
    createdAt:     Int;
    notifyEmail:   ?Text;   // override email for job-match notifications (null = use profile email)
    notifyPush:    ?Bool;   // opt-in to mobile push for new job matches
    alertZips:     [Text];  // subset of serviceZips to receive alerts for (empty = all serviceZips)
    origin:        ContractorOrigin;
  };

  /// What Florida DBPR's licensee file said about a contractor's licence
  /// number when the Worker last looked it up. A record of that lookup, not a
  /// HomeGentic endorsement.
  public type LicenseCheck = {
    licenseNumber: Text;   // as looked up (uppercased, no spaces)
    found:         Bool;   // the number is in DBPR's file
    licenseeName:  Text;   // name on the licence ("" when not found)
    dbaName:       Text;
    licenseType:   Text;   // DBPR class / occupation, e.g. "Certified General Contractor"
    status:        Text;   // DBPR primary + secondary status, e.g. "Current, Active"
    active:        Bool;   // status is current and active
    expiresOn:     Text;   // YYYY-MM-DD or ""
    nameMatches:   Bool;   // the licensee or DBA name matches the profile name
    sourceDate:    Text;   // when DBPR last published the file the Worker read ("" if unknown)
    checkedAt:     Int;
  };

  /// A co-signed job a ContractorPro contractor features on their public
  /// profile, with their own write-up. credentialId is one of their own
  /// JobCredentials, so only work a homeowner signed off on can be featured.
  public type PortfolioEntry = {
    credentialId: Nat;
    title:        Text;
    description:  Text;
    featuredAt:   Int;
  };

  public type PortfolioInput = { credentialId: Nat; title: Text; description: Text };

  /// A portfolio entry with its credential's facts, for display.
  public type PortfolioItem = {
    credentialId: Nat;
    title:        Text;
    description:  Text;
    serviceType:  Text;
    verifiedAt:   Int;
    featuredAt:   Int;
  };

  public type LicenseCheckInput = {
    licenseNumber: Text; found: Bool; licenseeName: Text; dbaName: Text; licenseType: Text;
    status: Text; active: Bool; expiresOn: Text; nameMatches: Bool; sourceDate: Text;
  };

  /// On-chain credential minted when a job is fully verified.
  public type JobCredential = {
    id:                 Nat;
    jobId:              Text;
    contractorId:       Principal;
    serviceType:        Text;
    verifiedAt:         Int;
    homeownerPrincipal: Principal;
  };

  /// One review per reviewer+job (composite key).
  public type Review = {
    id:         Text;
    contractor: Principal;
    reviewer:   Principal;
    rating:     Nat;      // 1–5
    comment:    Text;
    jobId:      Text;
    createdAt:  Int;
  };

  public type RegisterArgs = {
    name:        Text;
    specialties: [ServiceType];
    email:       Text;
    phone:       Text;
  };

  public type UpdateArgs = {
    name:          Text;
    specialties:   [ServiceType];
    email:         Text;
    phone:         Text;
    bio:           ?Text;
    licenseNumber: ?Text;
    serviceArea:   ?Text;
    serviceZips:   [Text];  // 5-digit zip codes; empty = serve all (opt-in)
  };

  public type NotificationPrefsArgs = {
    notifyEmail: ?Text;
    notifyPush:  ?Bool;
    alertZips:   [Text];
  };

  /// Settings → Privacy. `listed` controls whether the profile appears in the
  /// directory queries (getAll, getPage, getByZip, getBySpecialty); the other
  /// two say whether the public profile page and directory card show those
  /// numbers. Bids and quote matching are unaffected.
  public type ProfilePrivacy = {
    listed:            Bool;
    showTrustScore:    Bool;
    showJobsCompleted: Bool;
  };

  /// What the notification relay needs to match new leads to contractors —
  /// no name or contact details, and unlisted contractors are included so
  /// they still get the lead alerts they asked for.
  public type LeadAlertTarget = {
    id:            Principal;
    specialties:   [ServiceType];
    serviceZips:   [Text];
    alertZips:     [Text];
    notifyPush:    ?Bool;
    trustScore:    Nat;
    jobsCompleted: Nat;
    isVerified:    Bool;
  };

  public type Error = Errors.Common or {
    #AlreadyExists;
  };

  public type Metrics = {
    totalContractors:    Nat;
    verifiedContractors: Nat;
    totalReviews:        Nat;
    isPaused:            Bool;
  };

  // ─── Stable State ─────────────────────────────────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var admins : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  private var trustedCanisterEntries : [Principal];
  private var reviewCounter : Nat;
  private var credentialCounter : Nat;
  /// Job canister principal — set post-deploy via setJobCanisterId().
  /// When non-empty, recordJobVerified() accepts calls from the job canister.
  private var jobCanisterId : Text;

  // ─── Stable State ────────────────────────────────────────────────────────────

  private let contractors : Map.Map<Principal, ContractorProfile>;
  private let reviews : Map.Map<Text, Review>;
  /// Review ids by contractor principal (transient, rebuilt on every upgrade).
  private transient let reviewsByContractor = Index.build(reviews, func(r) { ?r.contractor.toText() });
  /// CD-6: let deleteMyData find the caller's reviews and credentials
  /// without scanning every record (anyone can call it).
  private transient let reviewsByReviewer = Index.build(reviews, func(r) { ?r.reviewer.toText() });
  private let credentials : Map.Map<Nat, JobCredential>;
  private transient let credentialsByContractor : Index.Index = do {
    let ix = Index.empty();
    for ((id, c) in credentials.entries()) { Index.add(ix, c.contractorId.toText(), id.toText()) };
    ix
  };
  /// Privacy settings, only for contractors who changed them from the
  /// default (everything shown). A side map so ContractorProfile's stored
  /// type is unchanged.
  private let profilePrivacy : Map.Map<Principal, ProfilePrivacy>;
  /// compositeKey = "reviewerPrincipal|jobId" → reviewId.
  private let reviewKeys : Map.Map<Text, Text>;
  /// Daily review rate limits per reviewer.
  private let reviewRateLimits : Map.Map<Text, (Nat, Int)>;
  /// The latest Florida DBPR lookup of each contractor's licence number,
  /// written by the voice Worker (relayRecordLicenseCheck). A side map so
  /// ContractorProfile's stored type is unchanged.
  private let licenseChecks : Map.Map<Principal, LicenseCheck>;
  /// X-3 (security review 2026-11-11): which account holds each licence
  /// number (normalised). The first account whose check matches DBPR's file
  /// takes it; a second one is refused until an admin moves it
  /// (setLicenseHolder) or the holder's profile stops carrying the number.
  private let licenseHolders : Map.Map<Text, Principal>;
  /// Principals (the voice Worker) allowed to record licence checks and, after
  /// its domain check, contractors' agent web addresses (isLicenseRelay).
  private var licenseRelayEntries : [Principal];
  /// Principals (the notification relay) allowed to read contractors' email
  /// addresses, to send lead alerts.
  private var notifierEntries : [Principal];
  /// Quote canister — set via setQuoteCanisterId(). getContractorEmail asks it
  /// whether the caller took a bid from the contractor.
  private var quoteCanisterId : Text;
  /// ContractorPro portfolios: featured co-signed jobs per contractor.
  private let portfolios : Map.Map<Principal, [PortfolioEntry]>;
  /// Payment canister — set via setPaymentCanisterId(). setPortfolio() reads
  /// the caller's tier from it; unset means nobody is Pro (fail closed).
  private var payCanisterId : Text;
  /// Agent keys (2026-11-30): AI agents a verified contractor lets act for
  /// them in the quote canister, keyed by the agent's principal, and each
  /// contractor's agents. New side maps, so no stored type changes.
  private let agentLinks : Map.Map<Principal, AgentLink>;
  private let agentsByContractor : Map.Map<Principal, [Principal]>;
  /// Phase 2: an agent's checked web address (Agent Card), keyed by agent,
  /// and which contractor holds each domain (one business per domain).
  private let agentEndpoints : Map.Map<Principal, AgentEndpoint>;
  private let endpointDomains : Map.Map<Text, Principal>;
  /// S-3 (security audit 2026-11-30): agent → the contractor whose link the
  /// agent key itself accepted (acceptAgentLink). A link is live only when
  /// this names its contractor, so a business can't claim a key it doesn't
  /// run, or pick up another business's revoked key.
  private let agentAcceptedBy : Map.Map<Principal, Principal>;

  // ─── Private Helpers ──────────────────────────────────────────────────────────

  // ─── Update-call rate limit (cycle-drain protection) ────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  /// Admin-adjustable rate limit — default 30/min.
  private var maxUpdatesPerMin : Nat;
  // ── Ingress inspection ────────────────────────────────────────────────────
  /// Reject anonymous callers and zero-byte payloads before execution.
  /// Empty payload cannot be valid Candid for any method that takes a struct
  /// argument — these are probe / garbage calls that waste cycles.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #acceptAgentLink : Any;
      #addAdmin : Any;
      #addLicenseRelay : Any;
      #addNotifier : Any;
      #addTrustedCanister : Any;
      #createOrLinkGuestProfile : Any;
      #deleteMyData : Any;
      #getAgentEndpoint : Any;
      #getAgentRegistration : Any;
      #getAll : Any;
      #getApiDoc : Any;
      #getBySpecialty : Any;
      #getByZip : Any;
      #getContractor : Any;
      #getContractorAgentEndpoints : Any;
      #getContractorEmail : Any;
      #getContractorStats : Any;
      #getCredentials : Any;
      #getLeadAlertTargets : Any;
      #getLeadAlertTargetsPage : Any;
      #getLicenseCheck : Any;
      #getMetrics : Any;
      #getMyAgents : Any;
      #getMyPendingAgents : Any;
      #getMyProfile : Any;
      #getMyProfilePrivacy : Any;
      #getPage : Any;
      #getPortfolio : Any;
      #getProfilePrivacies : Any;
      #getReviewsForContractor : Any;
      #getTrustedCanisters : Any;
      #linkAgent : Any;
      #pause : Any;
      #recordJobVerified : Any;
      #register : Any;
      #relayDropAgentEndpoint : Any;
      #relayListAgentEndpoints : Any;
      #relayListAgentEndpointsAfter : Any;
      #relayRecordAgentEndpoint : Any;
      #relayRecordLicenseCheck : Any;
      #removeAdmin : Any;
      #removeAgentEndpoint : Any;
      #removeLicenseRelay : Any;
      #removeNotifier : Any;
      #removeTrustedCanister : Any;
      #revokeAgent : Any;
      #setBootstrapNonce : Any;
      #setJobCanisterId : Any;
      #setLicenseHolder : Any;
      #setPaymentCanisterId : Any;
      #setPortfolio : Any;
      #setProfilePrivacy : Any;
      #setQuoteCanisterId : Any;
      #setUpdateRateLimit : Any;
      #submitReview : Any;
      #unpause : Any;
      #updateNotificationPrefs : Any;
      #updateProfile : Any;
      #verifyContractor : Any;
    };
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getContractor _ or #getMyProfile _ or #getAll _ or #getPage _
        or #getLeadAlertTargets _ or #getLeadAlertTargetsPage _ or #getMyProfilePrivacy _
        or #getProfilePrivacies _ or #getReviewsForContractor _ or #getContractorStats _
        or #getCredentials _ or #getPortfolio _ or #getLicenseCheck _ or #getTrustedCanisters _
        or #getByZip _ or #getBySpecialty _ or #getMetrics _ or #getMyAgents _
        or #getMyPendingAgents _ or #getAgentRegistration _ or #relayListAgentEndpoints _
        or #relayListAgentEndpointsAfter _ or #getAgentEndpoint _
        or #getContractorAgentEndpoints _ or #getApiDoc _) return false;
      case _ {};
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if (overUpdateLimit(caller)) return false;
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#register _ or #submitReview _ or #updateProfile _ or #setProfilePrivacy _
        or #recordJobVerified _ or #createOrLinkGuestProfile _ or #setPortfolio _
        or #relayRecordLicenseCheck _ or #setLicenseHolder _ or #updateNotificationPrefs _
        or #linkAgent _ or #relayRecordAgentEndpoint _) Inspect.MAX_ARG_BYTES;
      case _ Inspect.MAX_SMALL_ARG_BYTES;
    };
    Inspect.accept(caller, arg, max)
  };


  private func tryConsumeUpdateSlot(caller: Principal) : Bool {
    if (isAdmin(caller) or isTrustedCanister(caller)) return true;
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller: Principal) : Bool {
    if (isAdmin(caller) or isTrustedCanister(caller)) return false;
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func isAdmin(p: Principal) : Bool {
    Admin.contains(admins, p)
  };

  private func isTrustedCanister(p: Principal) : Bool {
    Admin.contains(trustedCanisterEntries, p)
  };

  private func privacyOf(p: Principal) : ProfilePrivacy {
    switch (profilePrivacy.get(p)) {
      case (?v) v;
      case null { { listed = true; showTrustScore = true; showJobsCompleted = true } };
    }
  };

  /// Directory queries leave out unlisted profiles, except for the contractor
  /// themself, admins and trusted canisters.
  private func directoryFilter(caller: Principal) : ContractorProfile -> Bool {
    let all = isAdmin(caller) or isTrustedCanister(caller);
    func(c: ContractorProfile) : Bool { all or c.id == caller or privacyOf(c.id).listed }
  };

  /// Email addresses aren't public: a profile read by anyone else has its
  /// email and alert email blanked. The contractor themself, admins, trusted
  /// canisters and the voice Worker and notification relay (which email
  /// contractors) see them.
  private func seesEmail(caller: Principal, c: Principal) : Bool {
    caller == c or isAdmin(caller) or isTrustedCanister(caller)
      or Admin.contains(licenseRelayEntries, caller) or Admin.contains(notifierEntries, caller)
  };

  private func viewFor(caller: Principal) : ContractorProfile -> ContractorProfile {
    func(c: ContractorProfile) : ContractorProfile {
      if (seesEmail(caller, c.id)) c else ({ c with email = ""; notifyEmail = null })
    }
  };

  private func isJobCanister(p: Principal) : Bool {
    Text.size(jobCanisterId) > 0 and p.toText() == jobCanisterId
  };

  private func requireActive(caller: Principal) : Result.Result<(), Error> {
    if (caller.isAnonymous()) return #err(#NotAuthorized);
    if (Admin.pausedNow(isPaused, pauseExpiryNs, Time.now())) return #err(#Paused);
    if (not tryConsumeUpdateSlot(caller)) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  private transient let oneDayNs      : Int = 24 * 60 * 60 * 1_000_000_000;
  private transient let dailyReviewLimit : Nat = 10;

  /// Returns true and bumps the counter if the reviewer is under their daily limit.
  /// Resets the window when 24 h have elapsed.
  private func tryConsumeReviewSlot(reviewer: Principal) : Bool {
    let key = reviewer.toText();
    let now = Time.now();
    switch (reviewRateLimits.get(key)) {
      case null {
        reviewRateLimits.add(key, (1, now));
        true
      };
      case (?(count, windowStart)) {
        if (now - windowStart >= oneDayNs) {
          reviewRateLimits.add(key, (1, now));
          true
        } else if (count >= dailyReviewLimit) {
          false
        } else {
          reviewRateLimits.add(key, (count + 1, windowStart));
          true
        }
      };
    }
  };

  // ─── Validation Helpers ───────────────────────────────────────────────────────

  /// Validates E.164 phone format: + followed by 7–15 digits (total 8–16 chars).
  private func validateE164Phone(phone: Text) : Bool {
    let size = Text.size(phone);
    if (size < 8 or size > 16) return false;
    var i = 0;
    for (c in phone.chars()) {
      if (i == 0 and c != '+')           return false;
      if (i >  0 and (c < '0' or c > '9')) return false;
      i += 1;
    };
    true
  };

  /// Validates a US zip code: exactly 5 decimal digits.
  private func validateZip(zip: Text) : Bool {
    if (Text.size(zip) != 5) return false;
    for (c in zip.chars()) {
      if (c < '0' or c > '9') return false;
    };
    true
  };

  /// Basic sanity check on a license number: 3–50 chars, alphanumeric plus
  /// '-' and space. NOT a live state-registry lookup (deferred — see #518) —
  /// this only rejects obviously-garbage input before admin review.
  private func validateLicenseFormat(l: Text) : Bool {
    let size = Text.size(l);
    if (size < 3 or size > 50) return false;
    for (c in l.chars()) {
      if (not ((c >= '0' and c <= '9') or (c >= 'A' and c <= 'Z') or (c >= 'a' and c <= 'z') or c == '-' or c == ' ')) {
        return false;
      };
    };
    true
  };

  /// Maps the Text serviceType label the Job canister sends (the shared
  /// ServiceType, downgraded to Text at the cross-canister boundary) back to
  /// the variant.
  private func textToServiceType(t: Text) : ?ServiceType { ServiceTypes.fromText(t) };

  // ─── Core Functions ────────────────────────────────────────────────────────────

  /// Register a new contractor profile. Validates all required fields.
  public shared(msg) func register(args: RegisterArgs) : async Result.Result<ContractorProfile, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    if (contractors.get(msg.caller) != null) return #err(#AlreadyExists);

    if (Text.size(args.name)  == 0)   return #err(#InvalidInput("name cannot be empty"));
    if (Text.size(args.name)  > 200)  return #err(#InvalidInput("name exceeds 200 characters"));
    if (Text.size(args.email) == 0)   return #err(#InvalidInput("email cannot be empty"));
    if (Text.size(args.email) > 254)  return #err(#InvalidInput("email exceeds 254 characters"));
    if (not args.email.contains(#text "@"))
      return #err(#InvalidInput("email must contain @"));
    if (args.email.contains(#text " "))
      return #err(#InvalidInput("email must not contain spaces"));
    if (Text.size(args.phone) == 0)   return #err(#InvalidInput("phone cannot be empty"));
    if (not validateE164Phone(args.phone))
      return #err(#InvalidInput("phone must be in E.164 format (e.g. +12125551234)"));
    if (args.specialties.size() == 0) return #err(#InvalidInput("at least one trade category is required"));
    if (args.specialties.size() > 10) return #err(#InvalidInput("cannot exceed 10 trade categories"));

    let profile: ContractorProfile = {
      id            = msg.caller;
      name          = args.name;
      specialties   = args.specialties;
      email         = args.email;
      phone         = args.phone;
      bio           = null;
      licenseNumber = null;
      serviceArea   = null;
      serviceZips   = [];
      trustScore    = 70;
      jobsCompleted = 0;
      isVerified    = false;
      createdAt     = Time.now();
      notifyEmail   = null;
      notifyPush    = null;
      alertZips     = [];
      origin        = #SelfRegistered;
    };
    contractors.add(msg.caller, profile);
    #ok(profile)
  };

  /// Submit a review for a contractor.
  ///
  /// Enforcement:
  ///   - 10 reviews per reviewer per day (rolling 24-hour window)
  ///   - One review per reviewer+job pair (composite-key duplicate prevention)
  ///   - rating must be 1–5; comment must be non-empty
  public shared(msg) func submitReview(
    contractorPrincipal: Principal,
    rating:              Nat,
    comment:             Text,
    jobId:               Text
  ) : async Result.Result<Review, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };

    if (contractors.get(contractorPrincipal) == null) return #err(#NotFound);
    if (rating < 1 or rating > 5)
      return #err(#InvalidInput("rating must be between 1 and 5"));
    if (Text.size(comment) == 0)    return #err(#InvalidInput("comment cannot be empty"));
    if (Text.size(comment) > 2000)  return #err(#InvalidInput("comment exceeds 2000 characters"));
    if (Text.size(jobId)   == 0)    return #err(#InvalidInput("jobId cannot be empty"));

    // M-09: if jobCanisterId is wired, cross-canister validate the jobId exists
    // and that the caller was the homeowner and the reviewed contractor was on this job
    if (Text.size(jobCanisterId) > 0) {
      // L5: job.getJob returns Result<Job, Error>. Declare that shape here
      // (record subtyping drops the Job fields we don't need). The error
      // payload is never read, so it is declared Any: a new job Error tag
      // can't fail the whole reply.
      let jobActor = actor(jobCanisterId) : actor {
        getJob : shared query (Text) -> async {
          #ok  : { homeowner : Principal; contractor : ?Principal };
          #err : Any;
        };
      };
      let jobResult = try { await jobActor.getJob(jobId) } catch (_) {
        return #err(#Unavailable("Could not check that job right now. Please try again later."))
      };
      switch (jobResult) {
        case (#err _) { return #err(#InvalidInput("jobId does not exist or is not accessible")) };
        case (#ok job) {
          if (job.homeowner != msg.caller) return #err(#NotAuthorized);
          switch (job.contractor) {
            case null  { return #err(#InvalidInput("job has no contractor")) };
            case (?c)  {
              if (c != contractorPrincipal) return #err(#InvalidInput("contractor mismatch"))
            };
          };
        };
      };
    };
    // If jobCanisterId is not set (dev/local), skip the cross-canister validation

    // Composite duplicate check: one review per reviewer+job
    let compositeKey = msg.caller.toText() # "|" # jobId;
    if (reviewKeys.get(compositeKey) != null)
      return #err(#InvalidInput("You have already reviewed this job"));

    // Daily rate limit
    if (not tryConsumeReviewSlot(msg.caller)) {
      return #err(#InvalidInput(
        "Daily review limit reached (10/day). Try again tomorrow."
      ))
    };

    reviewCounter += 1;
    let id = "REV_" # reviewCounter.toText();
    let review: Review = {
      id;
      contractor = contractorPrincipal;
      reviewer   = msg.caller;
      rating;
      comment;
      jobId;
      createdAt  = Time.now();
    };
    reviews.add(id, review);
    Index.add(reviewsByContractor, review.contractor.toText(), id);
    Index.add(reviewsByReviewer, review.reviewer.toText(), id);
    reviewKeys.add(compositeKey, id);
    #ok(review)
  };

  /// Update an existing contractor profile. Caller must already be registered.
  public shared(msg) func updateProfile(args: UpdateArgs) : async Result.Result<ContractorProfile, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };

    if (Text.size(args.name)  == 0)   return #err(#InvalidInput("name cannot be empty"));
    if (Text.size(args.name)  > 200)  return #err(#InvalidInput("name exceeds 200 characters"));
    if (Text.size(args.email) == 0)   return #err(#InvalidInput("email cannot be empty"));
    if (Text.size(args.email) > 254)  return #err(#InvalidInput("email exceeds 254 characters"));
    if (not args.email.contains(#text "@"))
      return #err(#InvalidInput("email must contain @"));
    if (args.email.contains(#text " "))
      return #err(#InvalidInput("email must not contain spaces"));
    if (Text.size(args.phone) == 0)   return #err(#InvalidInput("phone cannot be empty"));
    if (not validateE164Phone(args.phone))
      return #err(#InvalidInput("phone must be in E.164 format (e.g. +12125551234)"));
    if (args.specialties.size() == 0) return #err(#InvalidInput("at least one trade category is required"));
    if (args.specialties.size() > 10) return #err(#InvalidInput("cannot exceed 10 trade categories"));
    if (args.serviceZips.size() > 50) return #err(#InvalidInput("serviceZips cannot exceed 50 entries"));
    for (zip in args.serviceZips.values()) {
      if (not validateZip(zip)) return #err(#InvalidInput("serviceZips: '" # zip # "' is not a valid 5-digit zip code"));
    };
    switch (args.bio) {
      case (?b) { if (Text.size(b) > 1000) return #err(#InvalidInput("bio exceeds 1000 characters")) };
      case null {};
    };
    switch (args.licenseNumber) {
      case (?l) { if (not validateLicenseFormat(l)) return #err(#InvalidInput("licenseNumber format is invalid")) };
      case null {};
    };
    switch (args.serviceArea) {
      case (?s) { if (Text.size(s) > 200) return #err(#InvalidInput("serviceArea exceeds 200 characters")) };
      case null {};
    };

    switch (contractors.get(msg.caller)) {
      case null { #err(#NotFound) };
      case (?existing) {
        let updated: ContractorProfile = {
          id            = existing.id;
          name          = args.name;
          specialties   = args.specialties;
          email         = args.email;
          phone         = args.phone;
          bio           = args.bio;
          licenseNumber = args.licenseNumber;
          serviceArea   = args.serviceArea;
          serviceZips   = args.serviceZips;
          trustScore    = existing.trustScore;
          jobsCompleted = existing.jobsCompleted;
          // M3: changing the identity or licence that an admin verified
          // drops the verified badge until it is re-verified.
          isVerified    = existing.isVerified
                          and args.name == existing.name
                          and args.licenseNumber == existing.licenseNumber;
          createdAt     = existing.createdAt;
          notifyEmail   = existing.notifyEmail;
          notifyPush    = existing.notifyPush;
          alertZips     = existing.alertZips;
          origin        = existing.origin;
        };
        contractors.add(msg.caller, updated);
        #ok(updated)
      };
    }
  };

  public query(msg) func getContractor(c: Principal) : async Result.Result<ContractorProfile, Error> {
    switch (contractors.get(c)) {
      case null { #err(#NotFound) };
      case (?p) { #ok(viewFor(msg.caller)(p)) };
    }
  };

  /// A contractor's email, for a homeowner who has worked with them: they
  /// logged a job with the contractor, or took bids from them on a request
  /// that has since been accepted, closed or cancelled. Anyone who sees
  /// emails in profile reads (see seesEmail) gets it too. A composite query,
  /// so the job and quote canisters are asked live.
  public composite query(msg) func getContractorEmail(c: Principal) : async Result.Result<Text, Error> {
    let p = switch (contractors.get(c)) { case null return #err(#NotFound); case (?p) p };
    if (seesEmail(msg.caller, c)) return #ok(p.email);
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);
    if (Text.size(jobCanisterId) > 0) {
      let job = actor(jobCanisterId) : actor {
        hasJobWithContractor : shared query (Principal, Principal) -> async Bool;
      };
      if (await job.hasJobWithContractor(msg.caller, c)) return #ok(p.email);
    };
    if (Text.size(quoteCanisterId) > 0) {
      let quote = actor(quoteCanisterId) : actor {
        hasBidFrom : shared query (Principal, Principal) -> async Bool;
      };
      if (await quote.hasBidFrom(msg.caller, c)) return #ok(p.email);
    };
    #err(#NotAuthorized)
  };

  public query(msg) func getMyProfile() : async Result.Result<ContractorProfile, Error> {
    switch (contractors.get(msg.caller)) {
      case null { #err(#NotFound) };
      case (?p) { #ok(p) };
    }
  };

  public query(msg) func getAll() : async [ContractorProfile] {
    contractors.values().filter(directoryFilter(msg.caller)).take(500).map(viewFor(msg.caller)).toArray()
  };

  public query(msg) func getPage(from : Nat, limit : Nat) : async [ContractorProfile] {
    contractors.values().filter(directoryFilter(msg.caller)).drop(from).take(Nat.min(limit, 100)).map(viewFor(msg.caller)).toArray()
  };

  private func leadTarget(c: ContractorProfile) : LeadAlertTarget {
    {
      id            = c.id;
      specialties   = c.specialties;
      serviceZips   = c.serviceZips;
      alertZips     = c.alertZips;
      notifyPush    = c.notifyPush;
      trustScore    = c.trustScore;
      jobsCompleted = c.jobsCompleted;
      isVerified    = c.isVerified;
    }
  };

  /// X-4 (security review 2026-11-11): lead-matching fields include ones a
  /// contractor may have hidden (trust score, jobs completed), so only the
  /// notification relay and admins read them.
  private func readsLeadTargets(caller: Principal) : Bool {
    isAdmin(caller) or Admin.contains(notifierEntries, caller)
  };

  /// The first 500 contractors' lead-matching fields. Kept for older relay
  /// builds; use getLeadAlertTargetsPage. Empty for anyone but the
  /// notification relay and admins.
  public query(msg) func getLeadAlertTargets() : async [LeadAlertTarget] {
    if (not readsLeadTargets(msg.caller)) return [];
    contractors.values().take(500).map(leadTarget).toArray()
  };

  /// Every contractor's lead-matching fields, a page at a time in principal
  /// order: the `limit` (at most 200) contractors after `after`. Empty for
  /// anyone but the notification relay and admins.
  public query(msg) func getLeadAlertTargetsPage(after: ?Principal, limit: Nat) : async [LeadAlertTarget] {
    if (not readsLeadTargets(msg.caller)) return [];
    let n = Nat.min(limit, 200);
    switch (after) {
      case null { contractors.values().take(n).map(leadTarget).toArray() };
      case (?a) {
        contractors.entriesFrom(a).filter(func((k, _) : (Principal, ContractorProfile)) : Bool { k != a })
          .take(n).map(func((_, c) : (Principal, ContractorProfile)) : LeadAlertTarget { leadTarget(c) }).toArray()
      };
    }
  };

  // ─── Privacy ───────────────────────────────────────────────────────────────────

  /// Save the caller's Settings → Privacy choices. The caller must have a profile.
  public shared(msg) func setProfilePrivacy(p: ProfilePrivacy) : async Result.Result<ProfilePrivacy, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    if (contractors.get(msg.caller) == null) return #err(#NotFound);
    if (p.listed and p.showTrustScore and p.showJobsCompleted) profilePrivacy.remove(msg.caller)
    else profilePrivacy.add(msg.caller, p);
    #ok(p)
  };

  public query(msg) func getMyProfilePrivacy() : async ProfilePrivacy {
    privacyOf(msg.caller)
  };

  /// Privacy settings for up to 500 contractors, in the order asked, so a page
  /// can tell which numbers to show. Unknown principals get the defaults.
  public query func getProfilePrivacies(ps: [Principal]) : async [ProfilePrivacy] {
    ps.values().take(500).map(privacyOf).toArray()
  };

  public query func getReviewsForContractor(c: Principal) : async [Review] {
    Index.records(reviewsByContractor, c.toText(), reviews).toArray(
      
    )
  };

  /// Lightweight stats query used by the quote canister to check visibility thresholds.
  /// Returns all fields needed for filtering in a single cross-canister call.
  public query func getContractorStats(p: Principal) : async ?{
    trustScore:    Nat;
    jobsCompleted: Nat;
    reviewCount:   Nat;
    isVerified:    Bool;
    serviceZips:   [Text];
  } {
    switch (contractors.get(p)) {
      case null { null };
      case (?profile) {
        let count = Index.count(reviewsByContractor, p.toText());
        ?{
          trustScore    = profile.trustScore;
          jobsCompleted = profile.jobsCompleted;
          reviewCount   = count;
          isVerified    = profile.isVerified;
          serviceZips   = profile.serviceZips;
        }
      };
    }
  };

  // ─── Job-Verified Hook ─────────────────────────────────────────────────────────

  /// Called by the Job canister (cross-canister) when a job reaches fully-verified
  /// status. Increments the contractor's jobsCompleted counter, nudges their
  /// trustScore up by 2 points (capped at 100), and mints a JobCredential record.
  ///
  /// Only the registered job canister principal or an admin may call this.
  public shared(msg) func recordJobVerified(
    contractorPrincipal: Principal,
    jobId:               Text,
    serviceType:         Text,
    homeownerPrincipal:  Principal,
  ) : async Result.Result<(), Error> {
    if (not isJobCanister(msg.caller) and not isAdmin(msg.caller))
      return #err(#NotAuthorized);

    // Mint credential regardless of whether contractor is registered
    credentialCounter += 1;
    let cred: JobCredential = {
      id                 = credentialCounter;
      jobId;
      contractorId       = contractorPrincipal;
      serviceType;
      verifiedAt         = Time.now();
      homeownerPrincipal;
    };
    credentials.add(credentialCounter, cred);
    Index.add(credentialsByContractor, contractorPrincipal.toText(), credentialCounter.toText());

    switch (contractors.get(contractorPrincipal)) {
      case null { #ok(()) };  // contractor not registered — credential minted but no profile to update
      case (?existing) {
        let newScore : Nat = if (existing.trustScore + 2 > 100) 100 else existing.trustScore + 2;
        let updated: ContractorProfile = {
          id            = existing.id;
          name          = existing.name;
          specialties   = existing.specialties;
          email         = existing.email;
          phone         = existing.phone;
          bio           = existing.bio;
          licenseNumber = existing.licenseNumber;
          serviceArea   = existing.serviceArea;
          serviceZips   = existing.serviceZips;
          trustScore    = newScore;
          jobsCompleted = existing.jobsCompleted + 1;
          isVerified    = existing.isVerified;
          createdAt     = existing.createdAt;
          notifyEmail   = existing.notifyEmail;
          notifyPush    = existing.notifyPush;
          alertZips     = existing.alertZips;
          origin        = existing.origin;
        };
        contractors.add(contractorPrincipal, updated);
        #ok(())
      };
    }
  };

  /// #518 — Called by the Job canister (cross-canister) when a guest
  /// (no-account) contractor redeems an invite token. Creates an
  /// admin-pending ContractorProfile for the redeeming principal if none
  /// exists yet; leaves an existing profile untouched (a guest-sign event
  /// must never clobber a contractor's own self-entered data).
  ///
  /// Profiles created this way start exactly like a fresh register() profile
  /// — trustScore 70, isVerified false — so they flow through the same
  /// unverified-tier scoring/matching path as any other new contractor.
  /// Only the registered job canister principal or an admin may call this.
  ///
  /// Not a live license-registry check (deferred — see #518); this only
  /// captures identity fields and gates the resulting profile behind the
  /// existing admin-approval flow (verifyContractor()).
  public shared(msg) func createOrLinkGuestProfile(
    contractorPrincipal: Principal,
    name:                Text,
    phone:               Text,
    email:               Text,
    licenseNumber:       ?Text,
    serviceTypeText:     Text,   // best-effort specialty seed; unmapped labels are silently skipped
    originJobId:         Text,
  ) : async Result.Result<(), Error> {
    if (not isJobCanister(msg.caller) and not isAdmin(msg.caller))
      return #err(#NotAuthorized);

    switch (contractors.get(contractorPrincipal)) {
      case (?_existing) { #ok(()) };  // already has a profile — no overwrite
      case null {
        if (Text.size(name)  == 0)   return #err(#InvalidInput("name cannot be empty"));
        if (Text.size(name)  > 200)  return #err(#InvalidInput("name exceeds 200 characters"));
        if (Text.size(email) == 0)   return #err(#InvalidInput("email cannot be empty"));
        if (Text.size(email) > 254)  return #err(#InvalidInput("email exceeds 254 characters"));
        if (not email.contains(#text "@"))
          return #err(#InvalidInput("email must contain @"));
        if (email.contains(#text " "))
          return #err(#InvalidInput("email must not contain spaces"));
        if (Text.size(phone) == 0)   return #err(#InvalidInput("phone cannot be empty"));
        if (not validateE164Phone(phone))
          return #err(#InvalidInput("phone must be in E.164 format (e.g. +12125551234)"));
        switch (licenseNumber) {
          case (?l) { if (not validateLicenseFormat(l)) return #err(#InvalidInput("licenseNumber format is invalid")) };
          case null {};
        };

        let specialties : [ServiceType] = switch (textToServiceType(serviceTypeText)) {
          case (?s) { [s] };
          case null { [] };
        };

        let profile: ContractorProfile = {
          id            = contractorPrincipal;
          name;
          specialties;
          email;
          phone;
          bio           = null;
          licenseNumber;
          serviceArea   = null;
          serviceZips   = [];
          trustScore    = 70;
          jobsCompleted = 0;
          isVerified    = false;
          createdAt     = Time.now();
          notifyEmail   = null;
          notifyPush    = null;
          alertZips     = [];
          origin        = #GuestSigned(originJobId);
        };
        contractors.add(contractorPrincipal, profile);
        #ok(())
      };
    }
  };

  /// Returns all verified-job credentials for a given contractor.
  public query func getCredentials(contractorPrincipal: Principal) : async [JobCredential] {
    Iter.toArray(
      credentials.values().filter(func(c: JobCredential) : Bool {
        c.contractorId == contractorPrincipal
      })
    )
  };

  // ─── ContractorPro portfolio ────────────────────────────────────────────────

  transient let MAX_PORTFOLIO_ENTRIES : Nat = 12;

  /// Replace the caller's portfolio. ContractorPro only (read live from
  /// payment). Each entry must name one of the caller's own credentials, once.
  public shared(msg) func setPortfolio(entries: [PortfolioInput]) : async Result.Result<[PortfolioItem], Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    if (contractors.get(msg.caller) == null) return #err(#NotFound);
    if (entries.size() > MAX_PORTFOLIO_ENTRIES) return #err(#InvalidInput("at most " # MAX_PORTFOLIO_ENTRIES.toText() # " portfolio entries"));
    let now = Time.now();
    var seen : [Nat] = [];
    let stored = Array.tabulate(entries.size(), func(i) {
      let e = entries[i];
      { credentialId = e.credentialId; title = e.title; description = e.description; featuredAt = now }
    });
    for (e in entries.values()) {
      if (e.title.size() == 0 or e.title.size() > 80) return #err(#InvalidInput("title must be 1-80 characters"));
      if (e.description.size() > 600) return #err(#InvalidInput("description must be at most 600 characters"));
      switch (credentials.get(e.credentialId)) {
        case (?c) { if (c.contractorId != msg.caller) return #err(#NotAuthorized) };
        case null { return #err(#NotFound) };
      };
      if (seen.find(func(x : Nat) : Bool { x == e.credentialId }) != null) return #err(#InvalidInput("a job is listed twice"));
      seen := seen.concat([e.credentialId]);
    };
    let tier : Canisters.Tier = if (payCanisterId == "") #Free else {
      try { await Canisters.payment(payCanisterId).getTierForPrincipal(msg.caller) } catch _ { #Free }
    };
    if (tier != #ContractorPro) return #err(#InvalidInput("The portfolio is a ContractorPro feature"));
    // Keep featuredAt for entries that were already featured.
    let previous = switch (portfolios.get(msg.caller)) { case (?p) p; case null [] };
    let merged = stored.map(func(e : PortfolioEntry) : PortfolioEntry {
      switch (previous.find(func(p : PortfolioEntry) : Bool { p.credentialId == e.credentialId })) {
        case (?p) { { e with featuredAt = p.featuredAt } };
        case null e;
      }
    });
    if (merged.size() == 0) portfolios.remove(msg.caller) else portfolios.add(msg.caller, merged);
    #ok(portfolioItems(merged))
  };

  private func portfolioItems(entries: [PortfolioEntry]) : [PortfolioItem] {
    entries.filterMap(func(e : PortfolioEntry) : ?PortfolioItem {
      switch (credentials.get(e.credentialId)) {
        case (?c) ?{ credentialId = e.credentialId; title = e.title; description = e.description;
                     serviceType = c.serviceType; verifiedAt = c.verifiedAt; featuredAt = e.featuredAt };
        case null null;
      }
    })
  };

  /// A contractor's featured jobs, in their chosen order. Public. Whether to
  /// show them (the contractor still has ContractorPro) is the page's call,
  /// from payment.getTierForPrincipal.
  public query func getPortfolio(contractor: Principal) : async [PortfolioItem] {
    switch (portfolios.get(contractor)) { case (?p) portfolioItems(p); case null [] }
  };

  public shared(msg) func setPaymentCanisterId(id: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    payCanisterId := id.toText();
    #ok(())
  };

  // ─── Account Deletion ──────────────────────────────────────────────────────────

  // ─── Florida DBPR licence checks ────────────────────────────────────────────

  /// Uppercase, no spaces or dashes, as the Worker sends it ("cgc-123 4567" → "CGC1234567").
  private func normLicense(t: Text) : Text {
    t.split(#predicate(func(c : Char) : Bool { c == ' ' or c == '-' })).join("").toUpper()
  };

  /// Record the Worker's DBPR lookup of `contractor`'s licence number. Relay
  /// only. Refused when the number no longer matches the profile, so a check
  /// can't attach to a number the contractor has since changed.
  public shared(msg) func relayRecordLicenseCheck(contractor: Principal, input: LicenseCheckInput) : async Result.Result<LicenseCheck, Error> {
    if (not isLicenseRelay(msg.caller)) return #err(#NotAuthorized);
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    let tooLong = func(t: Text) : Bool { t.size() > 200 };
    if (tooLong(input.licenseNumber) or tooLong(input.licenseeName) or tooLong(input.dbaName)
        or tooLong(input.licenseType) or tooLong(input.status) or tooLong(input.expiresOn) or tooLong(input.sourceDate)) {
      return #err(#InvalidInput("field too long"));
    };
    switch (contractors.get(contractor)) {
      case null { #err(#NotFound) };
      case (?p) {
        let current = switch (p.licenseNumber) { case (?l) normLicense(l); case null "" };
        if (current == "" or current != normLicense(input.licenseNumber)) {
          return #err(#InvalidInput("licence number no longer matches the profile"));
        };
        let check : LicenseCheck = {
          licenseNumber = current; found = input.found; licenseeName = input.licenseeName; dbaName = input.dbaName;
          licenseType = input.licenseType; status = input.status; active = input.found and input.active;
          expiresOn = input.expiresOn; nameMatches = input.found and input.nameMatches;
          sourceDate = input.sourceDate; checkedAt = Time.now();
        };
        // X-3: a matching check claims the number; only one account holds it.
        if (check.nameMatches) {
          switch (holderOf(current)) {
            case (?h) { if (h != contractor) return #err(#AlreadyExists) };
            case null { licenseHolders.add(current, contractor) };
          };
        };
        licenseChecks.add(contractor, check);
        #ok(check)
      };
    }
  };

  /// The latest DBPR lookup for a contractor's current licence number. Public:
  /// licence status is a public record. Null when never checked, or when the
  /// number has changed since the last check.
  public query func getLicenseCheck(contractor: Principal) : async ?LicenseCheck {
    currentLicenseCheck(contractor)
  };

  private func currentLicenseCheck(contractor: Principal) : ?LicenseCheck {
    switch (contractors.get(contractor), licenseChecks.get(contractor)) {
      case (?p, ?c) {
        let current = switch (p.licenseNumber) { case (?l) normLicense(l); case null "" };
        if (current == "" or current != c.licenseNumber) return null;
        // X-3: a matching check shows only for the account holding the number.
        if (not c.nameMatches) return ?c;
        switch (holderOf(current)) { case (?h) { if (h == contractor) ?c else null }; case null ?c }
      };
      case _ null;
    }
  };

  /// The account holding licence number `lic` (normalised), if its profile
  /// still carries the number. A holder that changed or dropped it has lapsed.
  private func holderOf(lic: Text) : ?Principal {
    switch (licenseHolders.get(lic)) {
      case null null;
      case (?h) {
        let still = switch (contractors.get(h)) {
          case (?p) { switch (p.licenseNumber) { case (?l) normLicense(l) == lic; case null false } };
          case null false;
        };
        if (still) ?h else null
      };
    }
  };

  /// X-3: move licence number `licenseNumber` to `holder`, or clear its hold
  /// (null), after support has confirmed who really holds the licence. The
  /// new holder's next check shows; any other account's matching check is
  /// hidden. Admin only.
  public shared(msg) func setLicenseHolder(licenseNumber: Text, holder: ?Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    let lic = normLicense(licenseNumber);
    if (lic.size() == 0 or lic.size() > 50) return #err(#InvalidInput("licenseNumber is invalid"));
    switch (holder) {
      case (?h) { licenseHolders.add(lic, h) };
      case null { licenseHolders.remove(lic) };
    };
    #ok(())
  };

  public shared(msg) func addLicenseRelay(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (p.isAnonymous()) return #err(#InvalidInput("anonymous principal"));
    licenseRelayEntries := Admin.add(licenseRelayEntries, p);
    #ok(())
  };

  public shared(msg) func removeLicenseRelay(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    licenseRelayEntries := Admin.remove(licenseRelayEntries, p);
    #ok(())
  };

  /// Allow a principal (the notification relay's identity) to read
  /// contractors' email addresses.
  public shared(msg) func addNotifier(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    if (p.isAnonymous()) return #err(#InvalidInput("anonymous principal"));
    notifierEntries := Admin.add(notifierEntries, p);
    #ok(())
  };

  public shared(msg) func removeNotifier(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    notifierEntries := Admin.remove(notifierEntries, p);
    #ok(())
  };

  /// Account deletion: removes everything this canister holds for the caller —
  /// their contractor profile, reviews about them, reviews they wrote and
  /// their job credentials. Returns how many records were removed.
  ///
  /// Kept on purpose: the "reviewer|jobId" dedupe keys in `reviewKeys` and the
  /// caller's daily window in `reviewRateLimits`. Dropping them would let a
  /// reviewer delete their account and re-review the same job, or reset the
  /// 10/day review limit. They hold only principal text + job id, no content.
  /// Credentials where the caller was only the homeowner belong to the
  /// contractor who earned them and are kept.
  public shared(msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    if (msg.caller.isAnonymous()) return #err(#NotAuthorized);
    let caller = msg.caller;
    var removed = 0;

    // Reviews about the caller and reviews written by the caller, by index
    // (CD-6: no scan of every review).
    let reviewIds = Index.ids(reviewsByContractor, caller.toText()).concat(Index.ids(reviewsByReviewer, caller.toText())).toArray();
    for (id in reviewIds.values()) {
      switch (reviews.get(id)) {
        case (?r) {
          Index.remove(reviewsByContractor, r.contractor.toText(), id);
          Index.remove(reviewsByReviewer, r.reviewer.toText(), id);
          reviews.remove(id);
          removed += 1;
        };
        case null {};
      };
    };

    // Job credentials minted for the caller as contractor.
    let credIds = Index.ids(credentialsByContractor, caller.toText()).toArray();
    for (idText in credIds.values()) {
      switch (Nat.fromText(idText)) {
        case (?id) {
          if (credentials.get(id) != null) { credentials.remove(id); removed += 1 };
          Index.remove(credentialsByContractor, caller.toText(), idText);
        };
        case null {};
      };
    };

    // Profile and its privacy settings.
    if (contractors.get(caller) != null) { contractors.remove(caller); removed += 1 };
    if (profilePrivacy.get(caller) != null) { profilePrivacy.remove(caller); removed += 1 };
    if (licenseChecks.get(caller) != null) { licenseChecks.remove(caller); removed += 1 };
    if (portfolios.get(caller) != null) { portfolios.remove(caller); removed += 1 };
    for (a in (agentsByContractor.get(caller) ?? []).values()) {
      if (agentLinks.get(a) != null) { agentLinks.remove(a); removed += 1 };
      agentAcceptedBy.remove(a);
      dropEndpoint(a);
    };
    agentsByContractor.remove(caller);

    #ok(removed)
  };

  // ─── Admin Functions ───────────────────────────────────────────────────────────

  /// Wire the contractor canister to the job canister so recordJobVerified()
  /// accepts cross-canister calls. Must be called once after both canisters deploy.
  public shared(msg) func setJobCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    jobCanisterId := id;
    #ok(())
  };

  public shared(msg) func setQuoteCanisterId(id: Text) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    quoteCanisterId := id;
    #ok(())
  };

  /// Mark a contractor as verified (admin only). Idempotent; also tells the job
  /// canister to count this contractor's earlier signatures (R2).
  public shared(msg) func verifyContractor(c: Principal) : async Result.Result<ContractorProfile, Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    switch (contractors.get(c)) {
      case null { #err(#NotFound) };
      case (?existing) {
        let updated: ContractorProfile = {
          id            = existing.id;
          name          = existing.name;
          specialties   = existing.specialties;
          email         = existing.email;
          phone         = existing.phone;
          bio           = existing.bio;
          licenseNumber = existing.licenseNumber;
          serviceArea   = existing.serviceArea;
          serviceZips   = existing.serviceZips;
          trustScore    = existing.trustScore;
          jobsCompleted = existing.jobsCompleted;
          isVerified    = true;
          createdAt     = existing.createdAt;
          notifyEmail   = existing.notifyEmail;
          notifyPush    = existing.notifyPush;
          alertZips     = existing.alertZips;
          origin        = existing.origin;
        };
        contractors.add(c, updated);
        // R2: job signatures this contractor made while unverified start
        // counting toward scores / certificates. The profile change is already
        // committed; a failed call is ignored (re-run verifyContractor to retry,
        // it is idempotent).
        if (Text.size(jobCanisterId) > 0) {
          let jobActor = actor(jobCanisterId) : actor {
            refreshContractorAttestation : (Principal, Bool) -> async { #ok : Nat; #err : Any };
          };
          try { ignore await jobActor.refreshContractorAttestation(c, true) } catch (_) {};
        };
        #ok(updated)
      };
    }
  };

  /// Update a contractor's notification preferences (email override, push opt-in, alert zips).
  /// Caller must be the contractor themselves.
  public shared(msg) func updateNotificationPrefs(args: NotificationPrefsArgs) : async Result.Result<ContractorProfile, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    if (args.alertZips.size() > 50) return #err(#InvalidInput("alertZips cannot exceed 50 entries"));
    for (zip in args.alertZips.values()) {
      if (not validateZip(zip)) return #err(#InvalidInput("alertZips: '" # zip # "' is not a valid 5-digit zip code"));
    };
    switch (args.notifyEmail) {
      case (?e) {
        if (Text.size(e) > 254) return #err(#InvalidInput("notifyEmail exceeds 254 characters"));
        if (not e.contains(#text "@")) return #err(#InvalidInput("notifyEmail must contain @"));
      };
      case null {};
    };
    switch (contractors.get(msg.caller)) {
      case null { #err(#NotFound) };
      case (?existing) {
        let updated: ContractorProfile = {
          id            = existing.id;
          name          = existing.name;
          specialties   = existing.specialties;
          email         = existing.email;
          phone         = existing.phone;
          bio           = existing.bio;
          licenseNumber = existing.licenseNumber;
          serviceArea   = existing.serviceArea;
          serviceZips   = existing.serviceZips;
          trustScore    = existing.trustScore;
          jobsCompleted = existing.jobsCompleted;
          isVerified    = existing.isVerified;
          createdAt     = existing.createdAt;
          notifyEmail   = args.notifyEmail;
          notifyPush    = args.notifyPush;
          alertZips     = args.alertZips;
          origin        = existing.origin;
        };
        contractors.add(msg.caller, updated);
        #ok(updated)
      };
    }
  };

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  public shared(msg) func setUpdateRateLimit(n: Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling addAdmin() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared(msg) func setBootstrapNonce(nonce: Text) : async () {
    if (Admin.canSetNonce(msg.caller, adminInitialized, bootstrapNonce)) bootstrapNonce := ?nonce;
  };

  public shared(msg) func addAdmin(newAdmin: Principal, nonce: Text) : async Result.Result<(), Error> {
    switch (Admin.authorizeAdd(adminInitialized, isAdmin(msg.caller), bootstrapNonce, nonce)) {
      case (#denied)    { return #err(#NotAuthorized) };
      case (#bootstrap) { bootstrapNonce := null };  // the nonce is single use
      case (#admin)     {};
    };
    admins := Admin.add(admins, newAdmin);
    adminInitialized := true;
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared(msg) func removeAdmin(target: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    admins := Admin.remove(admins, target);
    #ok(())
  };

  /// Register a canister principal as trusted for inter-canister calls.
  /// Trusted canisters (job) bypass per-principal rate limiting. Admin only.
  public shared(msg) func addTrustedCanister(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    trustedCanisterEntries := Admin.add(trustedCanisterEntries, p);
    #ok(())
  };

  public shared(msg) func removeTrustedCanister(p: Principal) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    trustedCanisterEntries := Admin.remove(trustedCanisterEntries, p);
    #ok(())
  };

  public query func getTrustedCanisters() : async [Principal] {
    trustedCanisterEntries
  };

  public shared(msg) func pause(durationSeconds: ?Nat) : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    isPaused := true;
    pauseExpiryNs := Admin.pauseExpiry(durationSeconds, Time.now());
    #ok(())
  };

  public shared(msg) func unpause() : async Result.Result<(), Error> {
    if (not isAdmin(msg.caller)) return #err(#NotAuthorized);
    isPaused := false;
    pauseExpiryNs := null;
    #ok(())
  };

  /// Return the contractors who have explicitly listed the given zip code in their serviceZips,
  /// at most 500 (as getAll) so the reply stays under the 2 MiB cap.
  /// Contractors with empty serviceZips are excluded (they haven't configured a service area yet).
  public query(msg) func getByZip(zipCode: Text) : async [ContractorProfile] {
    let listed = directoryFilter(msg.caller);
    contractors.values().filter(func(c: ContractorProfile) : Bool {
      listed(c) and Option.isSome(c.serviceZips.find(func(z) { z == zipCode }))
    }).take(500).map(viewFor(msg.caller)).toArray()
  };

  /// Return the contractors who serve a given trade category, at most 500 (as getAll).
  public query(msg) func getBySpecialty(s: ServiceType) : async [ContractorProfile] {
    let listed = directoryFilter(msg.caller);
    contractors.values().filter(func(c: ContractorProfile) : Bool {
      listed(c) and Option.isSome(c.specialties.find(func(t) { t == s }))
    }).take(500).map(viewFor(msg.caller)).toArray()
  };

  public query func getMetrics() : async Metrics {
    var verified = 0;
    for (c in contractors.values()) { if (c.isVerified) { verified += 1 } };
    {
      totalContractors    = contractors.size();
      verifiedContractors = verified;
      totalReviews        = reviews.size();
      isPaused;
    }
  };

  // ─── Agent keys ────────────────────────────────────────────────────────────

  private func isLicenseRelay(p: Principal) : Bool {
    isAdmin(p) or Admin.contains(licenseRelayEntries, p)
  };

  /// Why the contractor counts as a verified business, or null.
  private func agentVerification(c: Principal) : ?AgentVerification {
    switch (contractors.get(c)) {
      case null null;
      case (?p) {
        if (p.isVerified) return ?#Admin;
        switch (currentLicenseCheck(c)) {
          case (?lc) { if (lc.active and lc.nameMatches) ?#License(lc.licenseNumber) else null };
          case null null;
        }
      };
    }
  };

  private func accepted(l: AgentLink) : Bool {
    agentAcceptedBy.get(l.agent) == ?l.contractor
  };

  /// The agent's link when it is live: accepted by the agent key, not
  /// expired, and its contractor still a verified business.
  private func liveLink(agent: Principal) : ?(AgentLink, AgentVerification) {
    let l = switch (agentLinks.get(agent)) { case null { return null }; case (?l) l };
    if (not accepted(l) or l.expiresAt <= Time.now()) return null;
    switch (agentVerification(l.contractor)) { case (?v) ?(l, v); case null null }
  };

  /// Take `agent` off its contractor's list.
  private func unlist(l: AgentLink) {
    let rest = (agentsByContractor.get(l.contractor) ?? []).filter(func a = a != l.agent);
    if (rest.size() == 0) agentsByContractor.remove(l.contractor) else agentsByContractor.add(l.contractor, rest);
  };

  /// Let an AI agent act for the caller in the quote canister: read leads,
  /// offer visit times and send quotes up to a cap, as the scopes allow. The
  /// caller must be a verified business (admin-verified, or an active Florida
  /// licence under their name). The link starts pending: it works once the
  /// agent key itself calls acceptAgentLink (S-3). A key whose link was never
  /// accepted can be linked by another business; an accepted key is held.
  /// Linking a key the caller already linked renews it with the new name,
  /// scopes and length. Every action the agent takes is labelled as the
  /// agent's on the record. Revoke with revokeAgent.
  public shared(msg) func linkAgent(input: AgentLinkInput) : async Result.Result<AgentLink, Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    let caller = msg.caller;
    if (contractors.get(caller) == null) return #err(#NotFound);
    if (agentVerification(caller) == null) return #err(#NotAuthorized);
    switch (Agents.validate(input, caller)) { case (?m) return #err(#InvalidInput(m)); case null {} };
    if (contractors.get(input.agent) != null)
      return #err(#InvalidInput("That key belongs to a contractor account. Generate a separate key for the agent."));
    switch (agentLinks.get(input.agent)) {
      case (?l) {
        if (l.contractor != caller) {
          if (accepted(l)) return #err(#AlreadyExists);
          // Never accepted: the other business doesn't run this key.
          unlist(l);
          dropEndpoint(input.agent);
        };
      };
      case null {};
    };
    let mine = agentsByContractor.get(caller) ?? [];
    let renewing = Option.isSome(mine.find(func a = a == input.agent));
    if (not renewing and mine.size() >= Agents.MAX_AGENTS_PER_CONTRACTOR)
      return #err(#InvalidInput("You can have at most " # Agents.MAX_AGENTS_PER_CONTRACTOR.toText() # " agents. Revoke one first."));
    let now = Time.now();
    let l : AgentLink = {
      agent = input.agent; contractor = caller; name = input.name;
      scopes = Agents.normalizeScopes(input.scopes);
      maxQuoteCents = if (Agents.hasScope(input.scopes, #SubmitQuote)) input.maxQuoteCents else null;
      createdAt = now; expiresAt = now + input.days * oneDayNs;
    };
    agentLinks.add(input.agent, l);
    if (not renewing) agentsByContractor.add(caller, mine.concat([input.agent]));
    #ok(l)
  };

  /// Called by the agent key itself: accept the link `contractor` made, so
  /// the key starts acting for that business. Proves the business runs the
  /// key. Accepting again is harmless.
  public shared(msg) func acceptAgentLink(contractor: Principal) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    switch (agentLinks.get(msg.caller)) {
      case (?l) { if (l.contractor != contractor) return #err(#NotFound) };
      case null return #err(#NotFound);
    };
    agentAcceptedBy.add(msg.caller, contractor);
    #ok(())
  };

  /// End an agent's access at once. Its contractor or an admin. The key has
  /// to accept again before it acts for anyone.
  public shared(msg) func revokeAgent(agent: Principal) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    let l = switch (agentLinks.get(agent)) { case null { return #err(#NotFound) }; case (?l) l };
    if (l.contractor != msg.caller and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    agentLinks.remove(agent);
    agentAcceptedBy.remove(agent);
    dropEndpoint(agent);
    unlist(l);
    #ok(())
  };

  /// The caller's agents, expired and pending ones included (so they can be
  /// renewed, or followed up).
  public query(msg) func getMyAgents() : async [AgentLink] {
    (agentsByContractor.get(msg.caller) ?? []).filterMap(func a = agentLinks.get(a))
  };

  /// The caller's agents whose key hasn't accepted the link yet.
  public query(msg) func getMyPendingAgents() : async [Principal] {
    (agentsByContractor.get(msg.caller) ?? []).filter(func a =
      switch (agentLinks.get(a)) { case (?l) not accepted(l); case null false })
  };

  /// Who an agent key acts for, if it is live: accepted by the key, not
  /// expired, and its contractor still a verified business. Public: anyone
  /// can check that an agent really represents a business (the quote
  /// canister checks every agent call with it). The quote limit is shown
  /// only to the contractor, the agent itself, admins and the quote canister;
  /// everyone else gets null there.
  public query(msg) func getAgentRegistration(agent: Principal) : async ?AgentRegistration {
    let (l, v) = switch (liveLink(agent)) { case null { return null }; case (?x) x };
    let p = switch (contractors.get(l.contractor)) { case null { return null }; case (?p) p };
    let seesCap = msg.caller == l.contractor or msg.caller == l.agent or isAdmin(msg.caller)
      or (quoteCanisterId != "" and msg.caller.toText() == quoteCanisterId);
    ?{ agent = l.agent; contractor = l.contractor; businessName = p.name; name = l.name;
       scopes = l.scopes; maxQuoteCents = if seesCap l.maxQuoteCents else null;
       expiresAt = l.expiresAt; verifiedBy = v }
  };

  // ─── Agent web addresses (Phase 2) ──────────────────────────────────────────

  private func dropEndpoint(agent: Principal) {
    switch (agentEndpoints.get(agent)) {
      case null {};
      case (?e) {
        agentEndpoints.remove(agent);
        if (endpointDomains.get(e.domain) == ?e.contractor) {
          // Free the domain unless another of this contractor's agents still uses it.
          let stillUsed = (agentsByContractor.get(e.contractor) ?? []).find(func a =
            a != agent and (switch (agentEndpoints.get(a)) { case (?o) o.domain == e.domain; case null false }));
          if (stillUsed == null) endpointDomains.remove(e.domain);
        };
      };
    }
  };

  /// Record where `contractor`'s agent can be reached, after the voice Worker
  /// has checked that the domain publishes this agent's key in
  /// /.well-known/homegentic-agents.json and that the Agent Card is valid.
  /// Relay only (the Worker's identity, as for licence checks). A domain
  /// belongs to one business at a time. Recording again refreshes checkedAt.
  public shared(msg) func relayRecordAgentEndpoint(contractor: Principal, input: AgentEndpointInput) : async Result.Result<AgentEndpoint, Error> {
    if (not isLicenseRelay(msg.caller)) return #err(#NotAuthorized);
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    switch (agentLinks.get(input.agent)) {
      case (?l) { if (l.contractor != contractor) return #err(#InvalidInput("That agent isn't linked to this business.")) };
      case null return #err(#InvalidInput("That agent isn't linked to this business."));
    };
    switch (Agents.validateEndpoint(input)) { case (?m) return #err(#InvalidInput(m)); case null {} };
    let domain = input.domain.toLower();
    switch (endpointDomains.get(domain)) {
      case (?c) { if (c != contractor) return #err(#AlreadyExists) };
      case null {};
    };
    // Moving the agent to a new domain frees its old one.
    switch (agentEndpoints.get(input.agent)) {
      case (?old) { if (old.domain != domain) dropEndpoint(input.agent) };
      case null {};
    };
    let e : AgentEndpoint = {
      agent = input.agent; contractor; cardUrl = input.cardUrl; serviceUrl = input.serviceUrl;
      domain; cardName = input.cardName; checkedAt = Time.now();
    };
    agentEndpoints.add(input.agent, e);
    endpointDomains.add(domain, contractor);
    #ok(e)
  };

  /// Drop an agent's web address after a failed re-check. Relay or admin.
  public shared(msg) func relayDropAgentEndpoint(agent: Principal) : async Result.Result<(), Error> {
    if (not isLicenseRelay(msg.caller)) return #err(#NotAuthorized);
    dropEndpoint(agent);
    #ok(())
  };

  /// Up to 100 recorded web addresses from `offset`, in agent order. Kept
  /// for older Worker builds; use relayListAgentEndpointsAfter. Relay or admin.
  public query(msg) func relayListAgentEndpoints(offset: Nat) : async Result.Result<[AgentEndpoint], Error> {
    if (not isLicenseRelay(msg.caller)) return #err(#NotAuthorized);
    #ok(agentEndpoints.values().drop(offset).take(ENDPOINT_PAGE).toArray())
  };

  private transient let ENDPOINT_PAGE = 100;

  /// Up to 100 recorded web addresses after agent `after` (from the start
  /// when null), in agent order, for the weekly re-check. A cursor, so an
  /// address dropped between pages doesn't make the next page skip one
  /// (C-9, security audit 2026-11-30). Relay or admin.
  public query(msg) func relayListAgentEndpointsAfter(after: ?Principal) : async Result.Result<[AgentEndpoint], Error> {
    if (not isLicenseRelay(msg.caller)) return #err(#NotAuthorized);
    let page = switch (after) {
      case null agentEndpoints.values();
      case (?a) agentEndpoints.entriesFrom(a).filter(func((k, _) : (Principal, AgentEndpoint)) : Bool { k != a })
        .map(func((_, e) : (Principal, AgentEndpoint)) : AgentEndpoint { e });
    };
    #ok(page.take(ENDPOINT_PAGE).toArray())
  };

  /// Stop listing the agent's web address. Its contractor or an admin.
  public shared(msg) func removeAgentEndpoint(agent: Principal) : async Result.Result<(), Error> {
    switch (requireActive(msg.caller)) { case (#err e) return #err e; case _ {} };
    let e = switch (agentEndpoints.get(agent)) { case null { return #err(#NotFound) }; case (?e) e };
    if (e.contractor != msg.caller and not isAdmin(msg.caller)) return #err(#NotAuthorized);
    dropEndpoint(agent);
    #ok(())
  };

  /// Where a live agent can be reached, if its domain has been checked.
  /// Public, like getAgentRegistration. Null when the agent isn't live.
  public query func getAgentEndpoint(agent: Principal) : async ?AgentEndpoint {
    let (l, _) = switch (liveLink(agent)) { case null { return null }; case (?x) x };
    switch (agentEndpoints.get(agent)) {
      case (?e) { if (e.contractor == l.contractor) ?e else null };
      case null null;
    }
  };

  /// A contractor's live agents that have a checked web address, so the
  /// homeowner's assistant can offer to ask them. Public, like getAgentEndpoint.
  public query func getContractorAgentEndpoints(contractor: Principal) : async [AgentEndpoint] {
    (agentsByContractor.get(contractor) ?? []).filterMap(func a =
      switch (liveLink(a), agentEndpoints.get(a)) {
        case (?(l, _), ?e) { if (l.contractor == contractor and e.contractor == contractor) ?e else null };
        case _ null;
      })
  };

  /// A guide for AI assistants and other integrators to how this canister
  /// behaves: units, auth, what can't be undone, fees (service-discoverability
  /// skill, Layer 3; read through ICP MCP). Text in ./ApiDoc.mo.
  public query func getApiDoc() : async Text { ApiDoc.text() };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    jobCanisterId := Canisters.envId<system>("job", jobCanisterId);
    quoteCanisterId := Canisters.envId<system>("quote", quoteCanisterId);
    payCanisterId := Canisters.envId<system>("payment", payCanisterId);
  };
  syncCanisterIds<system>();
}
