/**
 * HomeGentic Agent Canister
 * Realtor profiles for the Bid to List marketplace: license/brokerage data,
 * DBPR-style verification (admin-approved for v1 — see Open Question in the
 * design handoff about a live registry check), and post-transaction reviews.
 */

import Array "mo:core/Array";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Index "../shared/Index";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import Canisters "../shared/Canisters";
import Random "mo:core/Random";
import LicenceCheck "LicenceCheck";

actor Agent {

  // ─── Types ──────────────────────────────────────────────────────────────────

  public type AgentProfile = {
    id : Principal;
    name : Text;
    brokerage : Text;
    licenseNumber : Text;
    licenseState : Text;
    county : Text;
    serviceCities : [Text];
    bio : Text;
    phone : Text;
    email : Text;
    avgDaysOnMarket : Nat;
    listingsLast12Months : Nat;
    isVerified : Bool;
    lastVerifiedAt : Int; // 0 = never verified
    cardOnFile : Bool;
    createdAt : Int;
    updatedAt : Int
  };

  public type RegisterArgs = {
    name : Text;
    brokerage : Text;
    licenseNumber : Text;
    licenseState : Text;
    county : Text;
    serviceCities : [Text];
    bio : Text;
    phone : Text;
    email : Text
  };

  public type UpdateArgs = RegisterArgs;

  public type AgentReview = {
    id : Text;
    agentId : Principal;
    reviewerPrincipal : Principal;
    rating : Nat; // 1–5
    comment : Text;
    transactionId : Text; // proposalId of the won bid
    createdAt : Int
  };

  public type AddReviewArgs = {
    agentId : Principal;
    rating : Nat;
    comment : Text;
    transactionId : Text
  };

  /// A real-estate brokerage, signed up by its broker. Bid to List referral
  /// fees are owed by the brokerage of the agent the seller chose, paid broker
  /// to broker, under the referral agreement the broker accepted.
  public type Brokerage = {
    licenseNumber : Text; // the brokerage's licence (the key)
    name : Text;
    brokerName : Text;
    brokerLicenseNumber : Text;
    billingEmail : Text;
    broker : Principal; // the broker's own account
    agreementVersion : Text;
    agreementAcceptedAt : Int;
    verified : Bool; // an admin checked the licence (DBPR)
    createdAt : Int;
    updatedAt : Int
  };

  public type BrokerageArgs = {
    licenseNumber : Text;
    name : Text;
    brokerName : Text;
    brokerLicenseNumber : Text;
    billingEmail : Text;
    agreementVersion : Text
  };

  /// What anyone may see of a brokerage.
  public type BrokeragePublic = {
    licenseNumber : Text;
    name : Text;
    verified : Bool
  };

  /// An agent's link to their brokerage. The broker approves it.
  public type Membership = {
    brokerage : Text;
    approved : Bool;
    requestedAt : Int
  };

  public type BrokerageAgent = {
    agentId : Principal;
    name : Text;
    licenseNumber : Text;
    approved : Bool;
    requestedAt : Int
  };

  /// Who pays a winning bid's referral fee: listing reads it on bid and award.
  public type BidderBrokerage = {
    licenseNumber : Text;
    name : Text;
    broker : Principal;
    billingEmail : Text
  };

  public type LicenceCheckView = LicenceCheck.View;

  public type Error = Errors.Common or {
    #AlreadyExists;
    #DuplicateReview
  };

  public type Metrics = {
    totalAgents : Nat;
    verifiedAgents : Nat;
    totalReviews : Nat;
    isPaused : Bool
  };

  // ─── Stable State ────────────────────────────────────────────────────────────

  private var reviewCounter : Nat;
  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var adminEntries : [Principal];
  private var adminInitialized : Bool;
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first initAdmins() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  private var listingCanisterId : Text;

  private let profiles : Map.Map<Principal, AgentProfile>;
  private let reviews : Map.Map<Text, AgentReview>;
  /// Brokerage licence number → brokerage.
  private let brokerages : Map.Map<Text, Brokerage>;
  /// Agent → the brokerage they joined (approved by its broker or not yet).
  private let memberships : Map.Map<Principal, Membership>;
  /// Agent → their licence check (PT-2): verifyAgent needs it confirmed.
  private let licenceChecks : Map.Map<Principal, LicenceCheck.Check>;
  /// PT-4: where admin actions are logged (Canisters.auditLog).
  private var auditCanisterId : ?Principal;

  // Secondary indexes over `reviews` (transient, rebuilt on every upgrade).
  // Writes go through Index.put / Index.delete so they stay in step.
  private transient let reviewsByAgent = Index.empty();
  /// CD-6: lets deleteMyData find the caller's reviews without a scan.
  private transient let reviewsByReviewer = Index.empty();
  private transient let reviewsIndexes : [Index.Keyed<AgentReview>] = Index.indexed(reviews, [
    (reviewsByAgent, func(r : AgentReview) : ?Text { ?r.agentId.toText() }),
    (reviewsByReviewer, func(r : AgentReview) : ?Text { ?r.reviewerPrincipal.toText() }),
  ]);
  /// Composite dedup key "reviewerPrincipal|transactionId" → true, one review per won bid.
  private let reviewDedup : Map.Map<Text, Bool>;
  /// M4: transactionId (awarded proposalId) → reviewId. One review per transaction.
  private let reviewByTransaction : Map.Map<Text, Text>;
  /// M5: principals (besides admins, the listing canister and the profile's
  /// owner) allowed to read agent email/phone — e.g. the Bid to List mailer.
  private var contactReaders : [Principal];

  /// The referral agreement a broker accepts when signing up. Changing the
  /// agreement changes this, and brokers accept the new one by signing up again.
  private transient let REFERRAL_AGREEMENT_VERSION : Text = "2026-12-25";
  private transient let MAX_BIO_LEN : Nat = 2000;
  private transient let MAX_COMMENT_LEN : Nat = 1000;
  private transient let MAX_REVIEWS_PER_DAY : Nat = 10;
  private transient let ONE_DAY_NS : Int = 86_400_000_000_000;

  /// Reviewer → (count, windowStart) sliding 24h window.
  private let reviewRateLimits : Map.Map<Text, (Nat, Int)>;
  /// Caller → (count, windowStart) sliding 1min window for update calls.
  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  private var maxUpdatesPerMin : Nat;

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addContactReader : Any;
      #addReview : Any;
      #approveAgent : Any;
      #bidderBrokerage : Any;
      #clearUnverifiedBrokerages : Any;
      #confirmLicenceCheck : Any;
      #countVerifiedAgentsForCities : Any;
      #deleteMyData : Any;
      #getAgentsForCity : Any;
      #getAllBrokerages : Any;
      #getAllProfiles : Any;
      #getBrokerage : Any;
      #getBrokerageAgents : Any;
      #getLicenceCheck : Any;
      #getMyLicenceCheck : Any;
      #getMyBrokerage : Any;
      #getMyMembership : Any;
      #getMyProfile : Any;
      #getProfile : Any;
      #getProfilesByCounty : Any;
      #getReferralAgreementVersion : Any;
      #getReviews : Any;
      #initAdmins : Any;
      #isVerifiedAgent : Any;
      #joinBrokerage : Any;
      #leaveBrokerage : Any;
      #metrics : Any;
      #pause : Any;
      #recordListingClose : Any;
      #register : Any;
      #registerBrokerage : Any;
      #removeAdmin : Any;
      #removeBrokerageAgent : Any;
      #removeContactReader : Any;
      #revokeAgent : Any;
      #revokeBrokerage : Any;
      #setAuditCanisterId : Any;
      #setBootstrapNonce : Any;
      #setCardOnFile : Any;
      #setListingCanisterId : Any;
      #setUpdateRateLimit : Any;
      #startLicenceCheck : Any;
      #unpause : Any;
      #updateProfile : Any;
      #verifyAgent : Any;
      #verifyBrokerage : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getMyProfile _ or #getProfile _ or #getAllProfiles _ or #getProfilesByCounty _
        or #getAgentsForCity _ or #countVerifiedAgentsForCities _ or #isVerifiedAgent _
        or #getReviews _ or #metrics _ or #getBrokerage _ or #getMyBrokerage _ or #getMyMembership _ or #getAllBrokerages _
        or #getBrokerageAgents _ or #bidderBrokerage _ or #getReferralAgreementVersion _
        or #getMyLicenceCheck _ or #getLicenceCheck _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case (#register _ or #updateProfile _ or #addReview _ or #initAdmins _ or #registerBrokerage _
        or #joinBrokerage _ or #verifyBrokerage _ or #revokeBrokerage _) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(adminEntries, caller)
  };

  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isAdmin(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isAdmin(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  private func validateArgs(a : RegisterArgs) : ?Text {
    if Text.size(a.name) == 0 { return ?"name cannot be empty" };
    if Text.size(a.licenseNumber) == 0 { return ?"licenseNumber cannot be empty" };
    if Text.size(a.licenseState) == 0 { return ?"licenseState cannot be empty" };
    if Text.size(a.bio) > MAX_BIO_LEN { return ?("bio exceeds " # MAX_BIO_LEN.toText() # " characters") };
    if a.serviceCities.size() == 0 { return ?"serviceCities cannot be empty" };
    if a.serviceCities.size() > 10 { return ?"serviceCities cannot exceed 10 cities" };
    // L8: size caps so one profile can't blow up the public list queries.
    if Text.size(a.name) > 200 { return ?"name too long" };
    if Text.size(a.brokerage) > 200 { return ?"brokerage too long" };
    if Text.size(a.licenseNumber) > 100 { return ?"licenseNumber too long" };
    if Text.size(a.licenseState) > 50 { return ?"licenseState too long" };
    if Text.size(a.county) > 100 { return ?"county too long" };
    if Text.size(a.phone) > 50 { return ?"phone too long" };
    if Text.size(a.email) > 254 { return ?"email too long" };
    for c in a.serviceCities.values() { if Text.size(c) > 100 { return ?"service city too long" } };
    null
  };

  private func canReadContact(caller : Principal, agentId : Principal) : Bool {
    caller == agentId or isAdmin(caller) or caller.toText() == listingCanisterId
      or Admin.contains(contactReaders, caller)
  };

  /// M5: public profile reads hide email and phone, which would let a homeowner
  /// contact a bidding agent directly and skip the platform fee.
  private func view(p : AgentProfile, caller : Principal) : AgentProfile {
    if canReadContact(caller, p.id) { p } else { { p with email = ""; phone = "" } }
  };

  private transient let MAX_PROFILE_PAGE : Nat = 500;

  private func viewAll(it : Iter.Iter<AgentProfile>, caller : Principal) : [AgentProfile] {
    it.take(MAX_PROFILE_PAGE).map(func(p) { view(p, caller) }).toArray()
  };

  // ─── Registration ────────────────────────────────────────────────────────────

  /// Register as an agent (self, one profile per principal). Not verified by default —
  /// verifyAgent() (admin) gates bidding, per invariant 05 (licence re-check).
  public shared (msg) func register(args : RegisterArgs) : async Result.Result<AgentProfile, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch profiles.get(msg.caller) {
      case ?_ { return #err(#AlreadyExists) }
      case null {}
    };
    switch validateArgs(args) {
      case ?msg2 { return #err(#InvalidInput(msg2)) }
      case null {}
    };
    let now = Time.now();
    let profile : AgentProfile = {
      id = msg.caller;
      name = args.name;
      brokerage = args.brokerage;
      licenseNumber = args.licenseNumber;
      licenseState = args.licenseState;
      county = args.county;
      serviceCities = args.serviceCities;
      bio = args.bio;
      phone = args.phone;
      email = args.email;
      avgDaysOnMarket = 0;
      listingsLast12Months = 0;
      isVerified = false;
      lastVerifiedAt = 0;
      cardOnFile = false;
      createdAt = now;
      updatedAt = now
    };
    profiles.add(msg.caller, profile);
    #ok(profile)
  };

  public query (msg) func getMyProfile() : async ?AgentProfile {
    profiles.get(msg.caller)
  };

  /// Email/phone are blanked unless the caller is the agent, an admin, the
  /// listing canister or a contact reader (M5).
  public query (msg) func getProfile(agentId : Principal) : async ?AgentProfile {
    switch profiles.get(agentId) {
      case null { null }
      case ?p { ?view(p, msg.caller) }
    }
  };

  /// Capped at MAX_PROFILE_PAGE entries (L8); contact fields redacted (M5).
  public query (msg) func getAllProfiles() : async [AgentProfile] {
    viewAll(profiles.values(), msg.caller)
  };

  public query (msg) func getProfilesByCounty(county : Text) : async [AgentProfile] {
    viewAll(profiles.values().filter(func(p : AgentProfile) : Bool { p.county == county }), msg.caller)
  };

  /// Cities are matched lowercase; caller passes an already-lowercased city.
  public query (msg) func getAgentsForCity(city : Text, limit : Nat) : async [AgentProfile] {
    let matches = profiles.values().filter(func(p : AgentProfile) : Bool {
      p.isVerified and Option.isSome(p.serviceCities.find(func(c) { c == city }))
    });
    matches.take(Nat.min(limit, MAX_PROFILE_PAGE)).map(func(p) { view(p, msg.caller) }).toArray()
  };

  public shared (msg) func updateProfile(args : UpdateArgs) : async Result.Result<AgentProfile, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch profiles.get(msg.caller) {
      case null { #err(#NotFound) }
      case ?existing {
        switch validateArgs(args) {
          case ?m { return #err(#InvalidInput(m)) }
          case null {}
        };
        // M3: changing any identity/licence field drops verification until an
        // admin re-verifies — no keeping the badge under someone else's licence.
        let identityChanged = args.name != existing.name or args.brokerage != existing.brokerage
          or args.licenseNumber != existing.licenseNumber or args.licenseState != existing.licenseState;
        let updated : AgentProfile = {
          id = existing.id;
          name = args.name;
          brokerage = args.brokerage;
          licenseNumber = args.licenseNumber;
          licenseState = args.licenseState;
          county = args.county;
          serviceCities = args.serviceCities;
          bio = args.bio;
          phone = args.phone;
          email = args.email;
          avgDaysOnMarket = existing.avgDaysOnMarket;
          listingsLast12Months = existing.listingsLast12Months;
          isVerified = existing.isVerified and not identityChanged;
          lastVerifiedAt = if identityChanged { 0 } else { existing.lastVerifiedAt };
          cardOnFile = existing.cardOnFile;
          createdAt = existing.createdAt;
          updatedAt = Time.now()
        };
        profiles.add(msg.caller, updated);
        #ok(updated)
      }
    }
  };

  /// Mark the caller's card on file as authorized (A1 step 3). Never charges —
  /// only the listing-fee webhook charges, on selection.
  public shared (msg) func setCardOnFile(onFile : Bool) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch profiles.get(msg.caller) {
      case null { #err(#NotFound) }
      case ?existing {
        profiles.add(msg.caller, { existing with cardOnFile = onFile; updatedAt = Time.now() });
        #ok(())
      }
    }
  };

  // ─── Verification (invariant 05: re-checked every 90 days, admin-approved v1) ─

  /// Needs the agent's licence check confirmed for the licence number now on
  /// their profile (PT-2): startLicenceCheck, send the code to the contact
  /// DBPR lists for that licence, and the agent enters it.
  public shared (msg) func verifyAgent(agentId : Principal) : async Result.Result<AgentProfile, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch profiles.get(agentId) {
      case null { #err(#NotFound) }
      case ?existing {
        if not LicenceCheck.confirms(licenceChecks.get(agentId), existing.licenseNumber) {
          return #err(#InvalidInput("This agent's licence check isn't confirmed for licence " # existing.licenseNumber # ". Start one with startLicenceCheck, send the code to the email or phone DBPR lists for that licence, and have the agent enter it."))
        };
        let updated = { existing with isVerified = true; lastVerifiedAt = Time.now(); updatedAt = Time.now() };
        profiles.add(agentId, updated);
        await audit("AgentVerified", ?agentId, "licence=" # existing.licenseNumber # " caller=" # msg.caller.toText());
        #ok(updated)
      }
    }
  };

  /// Admin: start a licence check for an agent and get its one-time code, to
  /// send to the email or phone DBPR lists for the licence on their profile,
  /// never to the contact the agent typed. A new check replaces the old one.
  public shared (msg) func startLicenceCheck(agentId : Principal) : async Result.Result<Text, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let licence = switch profiles.get(agentId) {
      case null { return #err(#NotFound) }
      case ?p { p.licenseNumber }
    };
    let code = LicenceCheck.codeFrom(await Random.blob());
    // Re-read after the await: the profile may have changed meanwhile.
    switch profiles.get(agentId) {
      case ?p { if p.licenseNumber != licence { return #err(#InvalidInput("The agent changed their licence number meanwhile. Start the check again.")) } }
      case null { return #err(#NotFound) }
    };
    licenceChecks.add(agentId, LicenceCheck.start(licence, code, Time.now()));
    await audit("LicenceCheckStarted", ?agentId, "licence=" # licence # " caller=" # msg.caller.toText());
    #ok(code)
  };

  /// The agent enters the code HomeGentic sent to their DBPR contact.
  public shared (msg) func confirmLicenceCheck(code : Text) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(code) > 64 { return #err(#InvalidInput("That code doesn't match. Check the code HomeGentic sent you.")) };
    switch licenceChecks.get(msg.caller) {
      case null { #err(#NotFound) }
      case ?check {
        switch (LicenceCheck.confirm(check, code, Time.now())) {
          case (#confirmed c) { licenceChecks.add(msg.caller, c); #ok(()) }
          case (#wrong c) {
            licenceChecks.add(msg.caller, c);
            #err(#InvalidInput("That code doesn't match. Check the code HomeGentic sent you."))
          }
          case (#used_up) {
            licenceChecks.remove(msg.caller);
            #err(#InvalidInput("Too many wrong codes. Ask HomeGentic for a new code."))
          }
          case (#expired) {
            licenceChecks.remove(msg.caller);
            #err(#InvalidInput("This code has expired. Ask HomeGentic for a new code."))
          }
        }
      }
    }
  };

  public query (msg) func getMyLicenceCheck() : async ?LicenceCheckView {
    licenceChecks.get(msg.caller).map(LicenceCheck.view)
  };

  public query (msg) func getLicenceCheck(agentId : Principal) : async ?LicenceCheckView {
    if not isAdmin(msg.caller) { return null };
    licenceChecks.get(agentId).map(LicenceCheck.view)
  };

  /// Withdraw a lapsed/failed licence (admin). Open bids on a revoked agent
  /// must be withdrawn by the listing canister separately (invariant 05).
  public shared (msg) func revokeAgent(agentId : Principal) : async Result.Result<AgentProfile, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch profiles.get(agentId) {
      case null { #err(#NotFound) }
      case ?existing {
        let updated = { existing with isVerified = false; updatedAt = Time.now() };
        profiles.add(agentId, updated);
        await audit("AgentRevoked", ?agentId, "caller=" # msg.caller.toText());
        #ok(updated)
      }
    }
  };

  /// How many verified agents serve each city (case-insensitive, at most 20
  /// cities a call). Counts only, so anyone may ask: the "Thinking of
  /// selling?" prompt and the public seller page offer Bid to List only where
  /// enough agents would bid.
  public query func countVerifiedAgentsForCities(cities : [Text]) : async [Nat] {
    let norm = func(t : Text) : Text { t.trim(#char ' ').toLower() };
    cities.values().take(20).map(func(city : Text) : Nat {
      let c = norm(city);
      profiles.values().filter(func(p : AgentProfile) : Bool {
        p.isVerified and Option.isSome(p.serviceCities.find(func(s : Text) : Bool { norm(s) == c }))
      }).size()
    }).toArray()
  };

  public query func isVerifiedAgent(principal : Principal) : async Bool {
    switch profiles.get(principal) {
      case null { false }
      case ?p { p.isVerified }
    }
  };

  // ─── Performance tracking (called by listing canister on award/close) ────────

  /// Admin or the wired listing canister only. Recomputes avgDaysOnMarket as a
  /// weighted average: (old_avg * old_count + new_days) / new_count.
  public shared (msg) func recordListingClose(agentId : Principal, daysOnMarket : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) and msg.caller.toText() != listingCanisterId {
      return #err(#NotAuthorized)
    };
    switch profiles.get(agentId) {
      case null { #err(#NotFound) }
      case ?existing {
        let newCount = existing.listingsLast12Months + 1;
        let newAvg = (existing.avgDaysOnMarket * existing.listingsLast12Months + daysOnMarket) / newCount;
        profiles.add(agentId, {
          existing with avgDaysOnMarket = newAvg;
          listingsLast12Months = newCount;
          updatedAt = Time.now()
        });
        #ok(())
      }
    }
  };

  // ─── Reviews ─────────────────────────────────────────────────────────────────

  private func tryConsumeReviewSlot(reviewer : Principal) : Bool {
    let key = reviewer.toText();
    let now = Time.now();
    switch reviewRateLimits.get(key) {
      case null { reviewRateLimits.add(key, (1, now)); true }
      case ?(count, windowStart) {
        if now - windowStart >= ONE_DAY_NS { reviewRateLimits.add(key, (1, now)); true }
        else if count >= MAX_REVIEWS_PER_DAY { false }
        else { reviewRateLimits.add(key, (count + 1, windowStart)); true }
      }
    }
  };

  public shared (msg) func addReview(args : AddReviewArgs) : async Result.Result<AgentReview, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if args.rating < 1 or args.rating > 5 { return #err(#InvalidInput("rating must be 1-5")) };
    if Text.size(args.comment) > MAX_COMMENT_LEN { return #err(#InvalidInput("comment too long")) };
    if Text.size(args.transactionId) == 0 { return #err(#InvalidInput("transactionId cannot be empty")) };
    if Text.size(args.transactionId) > 100 { return #err(#InvalidInput("transactionId too long")) };
    if args.agentId == msg.caller { return #err(#NotAuthorized) }; // M4: no self-review

    let dedupKey = msg.caller.toText() # "|" # args.transactionId;
    switch reviewDedup.get(dedupKey) {
      case ?_ { return #err(#DuplicateReview) }
      case null {}
    };
    if Option.isSome(reviewByTransaction.get(args.transactionId)) { return #err(#DuplicateReview) };

    // M4: the transaction must be a real, fee-paid Bid to List award by this
    // agent, and the caller must be that listing's homeowner. Fails closed
    // when the listing canister isn't wired.
    if Text.size(listingCanisterId) == 0 { return #err(#Unavailable("Transaction checks are unavailable right now. Please try again later.")) };
    let listingActor = actor (listingCanisterId) : actor {
      getReviewEligibility : query (Text) -> async ?{ agentId : Principal; homeowner : Principal; awarded : Bool }
    };
    switch (await listingActor.getReviewEligibility(args.transactionId)) {
      case null { return #err(#NotFound) }
      case ?e {
        if not e.awarded or e.agentId != args.agentId or e.homeowner != msg.caller { return #err(#NotAuthorized) }
      }
    };
    // Re-check after the await (TOCTOU): a concurrent call may have reviewed it.
    if Option.isSome(reviewByTransaction.get(args.transactionId)) { return #err(#DuplicateReview) };
    if not tryConsumeReviewSlot(msg.caller) {
      return #err(#InvalidInput("Rate limit exceeded: max " # MAX_REVIEWS_PER_DAY.toText() # " reviews per day"))
    };

    reviewCounter += 1;
    let review : AgentReview = {
      id = "REVIEW_" # reviewCounter.toText();
      agentId = args.agentId;
      reviewerPrincipal = msg.caller;
      rating = args.rating;
      comment = args.comment;
      transactionId = args.transactionId;
      createdAt = Time.now()
    };
    Index.put(reviews, reviewsIndexes, review.id, review);
    reviewDedup.add(dedupKey, true);
    reviewByTransaction.add(args.transactionId, review.id);
    #ok(review)
  };

  public query func getReviews(agentId : Principal) : async [AgentReview] {
    Index.records(reviewsByAgent, agentId.toText(), reviews).toArray()
  };

  // ─── Brokerages (Bid to List referral fees, broker to broker) ─────────────────

  private func validBrokerage(a : BrokerageArgs) : ?Text {
    if a.agreementVersion != REFERRAL_AGREEMENT_VERSION {
      return ?"Accept the current referral agreement to sign up your brokerage."
    };
    if Text.size(a.licenseNumber) == 0 or Text.size(a.licenseNumber) > 50 { return ?"Enter the brokerage's licence number." };
    if Text.size(a.name) == 0 or Text.size(a.name) > 200 { return ?"Enter the brokerage's licensed name." };
    if Text.size(a.brokerName) == 0 or Text.size(a.brokerName) > 200 { return ?"Enter the broker's name." };
    if Text.size(a.brokerLicenseNumber) == 0 or Text.size(a.brokerLicenseNumber) > 50 { return ?"Enter the broker's licence number." };
    let email = a.billingEmail;
    if Text.size(email) > 254 or not email.contains(#char '@') or not email.contains(#char '.') or email.contains(#char ' ') {
      return ?"Enter a billing email address."
    };
    null
  };

  public query func getReferralAgreementVersion() : async Text { REFERRAL_AGREEMENT_VERSION };

  /// Licence numbers are stored trimmed and upper-cased, so " cq123 " and
  /// "CQ123" are one brokerage.
  private func licenceKey(t : Text) : Text { LicenceCheck.normalise(t) };

  /// PT-6 (and PT-2 for brokerages): a brokerage is signed up by a verified
  /// agent, under the broker licence on their own profile. Throwaway accounts
  /// can't fill the sign-up queue, and the brokerage is tied to a person
  /// whose licence was checked.
  private func brokerLicensed(broker : Principal, brokerLicenseNumber : Text) : ?Text {
    switch profiles.get(broker) {
      case ?p {
        if not p.isVerified {
          return ?"Only a verified agent can sign up a brokerage. Verify your own broker licence on HomeGentic first (Bid to List → Get verified)."
        };
        if licenceKey(p.licenseNumber) != licenceKey(brokerLicenseNumber) {
          return ?"Sign the brokerage up under your own broker licence: the licence on your verified agent profile."
        };
        null
      }
      case null {
        ?"Only a verified agent can sign up a brokerage. Verify your own broker licence on HomeGentic first (Bid to List → Get verified)."
      }
    }
  };

  /// Brokerages an admin hasn't checked yet: sign-ups stop at this many, so
  /// the review list and the sign-up checks stay small.
  transient let MAX_UNVERIFIED_BROKERAGES = 500;

  /// Sign a brokerage up, as its broker, accepting the current referral
  /// agreement. Again by the same broker, it updates the details: a change to
  /// the licence details drops verification until an admin checks again.
  public shared (msg) func registerBrokerage(args0 : BrokerageArgs) : async Result.Result<Brokerage, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let args = { args0 with licenseNumber = licenceKey(args0.licenseNumber); brokerLicenseNumber = licenceKey(args0.brokerLicenseNumber) };
    switch validBrokerage(args) { case ?m { return #err(#InvalidInput(m)) } case null {} };
    switch brokerages.get(args.licenseNumber) {
      case ?existing { if existing.broker != msg.caller { return #err(#AlreadyExists) } }
      case null {}
    };
    switch brokerLicensed(msg.caller, args.brokerLicenseNumber) { case ?m { return #err(#InvalidInput(m)) } case null {} };
    let now = Time.now();
    let b : Brokerage = switch brokerages.get(args.licenseNumber) {
      case ?existing {
        let changed = args.name != existing.name or args.brokerName != existing.brokerName
          or args.brokerLicenseNumber != existing.brokerLicenseNumber
          // Fee receipts go to the billing address.
          or args.billingEmail != existing.billingEmail;
        {
          existing with name = args.name;
          brokerName = args.brokerName;
          brokerLicenseNumber = args.brokerLicenseNumber;
          billingEmail = args.billingEmail;
          agreementVersion = args.agreementVersion;
          agreementAcceptedAt = now;
          verified = existing.verified and not changed;
          updatedAt = now
        }
      }
      case null {
        if Option.isSome(brokerages.values().find(func(o : Brokerage) : Bool { o.broker == msg.caller })) {
          return #err(#InvalidInput("This account is already the broker of another brokerage."))
        };
        if brokerages.values().filter(func(o : Brokerage) : Bool { not o.verified }).size() >= MAX_UNVERIFIED_BROKERAGES {
          return #err(#InvalidInput("Too many brokerages are waiting for a licence check. Please try again in a few days."))
        };
        {
          licenseNumber = args.licenseNumber;
          name = args.name;
          brokerName = args.brokerName;
          brokerLicenseNumber = args.brokerLicenseNumber;
          billingEmail = args.billingEmail;
          broker = msg.caller;
          agreementVersion = args.agreementVersion;
          agreementAcceptedAt = now;
          verified = false;
          createdAt = now;
          updatedAt = now
        }
      }
    };
    brokerages.add(b.licenseNumber, b);
    #ok(b)
  };

  /// The brokerage the caller is the broker of.
  public query (msg) func getMyBrokerage() : async ?Brokerage {
    brokerages.values().find(func(b : Brokerage) : Bool { b.broker == msg.caller })
  };

  public query func getBrokerage(licenseNumber : Text) : async ?BrokeragePublic {
    switch brokerages.get(licenceKey(licenseNumber)) {
      case null { null }
      case ?b { ?{ licenseNumber = b.licenseNumber; name = b.name; verified = b.verified } }
    }
  };

  /// Ask to join a brokerage as one of its agents; its broker approves.
  public shared (msg) func joinBrokerage(licenseNumber0 : Text) : async Result.Result<Membership, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let licenseNumber = licenceKey(licenseNumber0);
    if not profiles.containsKey(msg.caller) { return #err(#NotFound) };
    if not brokerages.containsKey(licenseNumber) { return #err(#NotFound) };
    let m : Membership = { brokerage = licenseNumber; approved = false; requestedAt = Time.now() };
    memberships.add(msg.caller, m);
    #ok(m)
  };

  public shared (msg) func leaveBrokerage() : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not memberships.containsKey(msg.caller) { return #err(#NotFound) };
    memberships.remove(msg.caller);
    #ok(())
  };

  public query (msg) func getMyMembership() : async ?Membership { memberships.get(msg.caller) };

  private func brokerOf(agentId : Principal) : ?Principal {
    switch memberships.get(agentId) {
      case null { null }
      case ?m { switch brokerages.get(m.brokerage) { case null { null } case ?b { ?b.broker } } }
    }
  };

  /// The broker approves an agent who asked to join their brokerage.
  public shared (msg) func approveAgent(agentId : Principal) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if brokerOf(agentId) != ?msg.caller { return #err(#NotAuthorized) };
    switch memberships.get(agentId) {
      case null { #err(#NotFound) }
      case ?m { memberships.add(agentId, { m with approved = true }); #ok(()) }
    }
  };

  /// The broker removes an agent from their brokerage (or turns down a request).
  public shared (msg) func removeBrokerageAgent(agentId : Principal) : async Result.Result<(), Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if brokerOf(agentId) != ?msg.caller { return #err(#NotAuthorized) };
    memberships.remove(agentId);
    #ok(())
  };

  /// The agents who joined, or asked to join, the caller's brokerage.
  public query (msg) func getBrokerageAgents() : async [BrokerageAgent] {
    memberships.entries().filterMap(func((agentId, m) : (Principal, Membership)) : ?BrokerageAgent {
      if brokerOf(agentId) != ?msg.caller { return null };
      let (name, licenseNumber) = switch profiles.get(agentId) { case ?p { (p.name, p.licenseNumber) } case null { ("", "") } };
      ?{ agentId; name; licenseNumber; approved = m.approved; requestedAt = m.requestedAt }
    }).take(MAX_PROFILE_PAGE).toArray()
  };

  /// Admin: every brokerage, unverified first, to check against the state's
  /// licence records before verifyBrokerage.
  public query (msg) func getAllBrokerages() : async Result.Result<[Brokerage], Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let all = brokerages.values().toArray();
    #ok(all.filter(func(b : Brokerage) : Bool { not b.verified }).concat(all.filter(func(b : Brokerage) : Bool { b.verified })))
  };

  public shared (msg) func verifyBrokerage(licenseNumber0 : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let licenseNumber = licenceKey(licenseNumber0);
    switch brokerages.get(licenseNumber) {
      case null { #err(#NotFound) }
      case ?b {
        switch brokerLicensed(b.broker, b.brokerLicenseNumber) {
          case ?_ {
            return #err(#InvalidInput("This brokerage's broker isn't a verified agent under the broker licence it was signed up with (" # b.brokerLicenseNumber # ")."))
          }
          case null {}
        };
        brokerages.add(licenseNumber, { b with verified = true; updatedAt = Time.now() });
        await audit("BrokerageVerified", ?b.broker, "brokerage=" # licenseNumber # " caller=" # msg.caller.toText());
        #ok(())
      }
    }
  };

  /// Admin: remove every brokerage nobody has verified yet, with its agents'
  /// requests to join. Returns how many were removed.
  public shared (msg) func clearUnverifiedBrokerages() : async Result.Result<Nat, Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    var removed = 0;
    for (key, b) in brokerages.entries().toArray().values() {
      if not b.verified { removeBrokerage(key); removed += 1 }
    };
    await audit("UnverifiedBrokeragesCleared", null, "count=" # removed.toText() # " caller=" # msg.caller.toText());
    #ok(removed)
  };

  private func removeBrokerage(licenseNumber : Text) {
    brokerages.remove(licenseNumber);
    for (agentId, m) in memberships.entries().toArray().values() {
      if m.brokerage == licenseNumber { memberships.remove(agentId) }
    }
  };

  /// Admin: a verified brokerage goes back to unverified, so its agents can't
  /// bid. One nobody has verified is removed, with its agents' requests to
  /// join, which frees its licence number for the real broker.
  public shared (msg) func revokeBrokerage(licenseNumber0 : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let licenseNumber = licenceKey(licenseNumber0);
    switch brokerages.get(licenseNumber) {
      case null { #err(#NotFound) }
      case ?b {
        if b.verified {
          brokerages.add(licenseNumber, { b with verified = false; updatedAt = Time.now() })
        } else {
          removeBrokerage(licenseNumber)
        };
        await audit("BrokerageRevoked", ?b.broker, "brokerage=" # licenseNumber # " wasVerified=" # debug_show (b.verified) # " caller=" # msg.caller.toText());
        #ok(())
      }
    }
  };

  /// The brokerage that pays if this agent's bid is chosen: only once the
  /// broker approved the agent and an admin verified the brokerage. It holds
  /// the billing address, so only admins, the listing canister and contact
  /// readers get an answer.
  public query (msg) func bidderBrokerage(agentId : Principal) : async ?BidderBrokerage {
    if not isAdmin(msg.caller) and msg.caller.toText() != listingCanisterId and not Admin.contains(contactReaders, msg.caller) {
      return null
    };
    switch memberships.get(agentId) {
      case null { null }
      case ?m {
        if not m.approved { return null };
        switch brokerages.get(m.brokerage) {
          case null { null }
          case ?b {
            if not b.verified { return null };
            ?{ licenseNumber = b.licenseNumber; name = b.name; broker = b.broker; billingEmail = b.billingEmail }
          }
        }
      }
    }
  };

  // ─── Account Deletion ────────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller —
  /// their realtor profile, reviews about them and reviews they wrote.
  /// Returns how many records were removed.
  ///
  /// Kept on purpose: `reviewDedup` ("reviewer|transactionId") and
  /// `reviewByTransaction` (transactionId → reviewId) entries for the deleted
  /// reviews, and the caller's daily window in `reviewRateLimits`. They enforce
  /// one review per awarded transaction and 10 reviews/day; dropping them would
  /// let someone delete their account and review the same transaction again.
  /// They hold ids only, no review content.
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    let caller = msg.caller;
    var removed = 0;

    // CD-6: by index, not a scan of every review (anyone can call this).
    let reviewIds = Set.empty<Text>();
    for id in Index.ids(reviewsByAgent, caller.toText()) { reviewIds.add(id) };
    for id in Index.ids(reviewsByReviewer, caller.toText()) { reviewIds.add(id) };
    for id in reviewIds.toArray().values() {
      Index.delete(reviews, reviewsIndexes, id);
      removed += 1
    };

    if Option.isSome(profiles.get(caller)) { profiles.remove(caller); removed += 1 };
    // A brokerage the caller is the broker of stays, since fees it owes refer
    // to it, but unverified: its agents can't bid under it any more.
    for (key, b) in brokerages.entries().toArray().values() {
      if b.broker == caller and b.verified { brokerages.add(key, { b with verified = false; updatedAt = Time.now() }) }
    };
    if Option.isSome(memberships.get(caller)) { memberships.remove(caller); removed += 1 };
    if Option.isSome(licenceChecks.get(caller)) { licenceChecks.remove(caller); removed += 1 };

    #ok(removed)
  };

  // ─── Admin ───────────────────────────────────────────────────────────────────

  /// PT-4: the audit canister, where verifications, revocations and licence
  /// checks are logged. Re-read from PUBLIC_CANISTER_ID:audit on upgrade.
  public shared (msg) func setAuditCanisterId(id : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    auditCanisterId := ?id;
    await audit("AuditCanisterSet", ?id, "caller=" # msg.caller.toText());
    #ok(())
  };

  private func audit(action : Text, subject : ?Principal, detail : Text) : async () {
    await* Canisters.auditLog(auditCanisterId, "agent", action, subject, detail)
  };

  public shared (msg) func setListingCanisterId(id : Text) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    listingCanisterId := id;
    #ok(())
  };

  /// M5: allow a principal (e.g. the Bid to List mailer identity) to read
  /// agent email/phone from the profile queries. Admin only.
  public shared (msg) func addContactReader(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    contactReaders := Admin.add(contactReaders, p);
    #ok(())
  };

  public shared (msg) func removeContactReader(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    contactReaders := Admin.remove(contactReaders, p);
    #ok(())
  };

  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// H-20: Set the one-time bootstrap nonce before calling initAdmins() the first time.
  /// Ignored once adminInitialized = true, and can only be set once.
  public shared (msg) func setBootstrapNonce(nonce : Text) : async () {
    if Admin.canSetNonce(msg.caller, adminInitialized, bootstrapNonce) { bootstrapNonce := ?nonce }
  };

  public shared (msg) func initAdmins(newAdmins : [Principal], nonce : Text) : async Result.Result<(), Error> {
    if adminInitialized { return #err(#NotAuthorized) };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    if newAdmins.size() == 0 { return #err(#InvalidInput("admin list cannot be empty")) };
    if not Admin.nonceMatches(bootstrapNonce, nonce) { return #err(#NotAuthorized) };
    bootstrapNonce := null;
    adminEntries := newAdmins;
    adminInitialized := true;
    #ok(())
  };

  public shared (msg) func addAdmin(newAdmin : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminEntries := Admin.add(adminEntries, newAdmin);
    #ok(())
  };

  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    adminEntries := Admin.remove(adminEntries, target);
    #ok(())
  };

  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    isPaused := true;
    pauseExpiryNs := Admin.pauseExpiry(durationSeconds, Time.now());
    #ok(())
  };

  public shared (msg) func unpause() : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    isPaused := false;
    pauseExpiryNs := null;
    #ok(())
  };

  public query func metrics() : async Metrics {
    var verified = 0;
    for p in profiles.values() { if p.isVerified { verified += 1 } };
    {
      totalAgents = profiles.size();
      verifiedAgents = verified;
      totalReviews = reviews.size();
      isPaused
    }
  };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    listingCanisterId := Canisters.envId<system>("listing", listingCanisterId);
    auditCanisterId := Canisters.envPrincipal<system>("audit", auditCanisterId)
  };
  syncCanisterIds<system>()
}
