import Char "mo:core/Char";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Int "mo:core/Int";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Set "mo:core/Set";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Runtime "mo:core/Runtime";
import ServiceTypes "../../shared/ServiceType";
import Notify "../../shared/Notify";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Score "../../shared/Score";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import Errors "../../shared/Errors";
import ApiDoc "../ApiDoc";
import Oql "../../shared/Oql";
import LocalCosts "../LocalCosts";
import JobOql "../JobOql";
import OqlMixin "../mixins/Oql";
import PermitCloseoutMixin "../mixins/PermitCloseout";
import SensorJobsMixin "../mixins/SensorJobs";
import AdminMixin "../mixins/Admin";
import SubcontractorImportMixin "../mixins/SubcontractorImport";
import Types "../Types";

mixin (
  jobs : Map.Map<Text, Types.Job>,
  inviteTokens : Map.Map<Text, Types.InviteToken>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  readPropCanisterId : () -> Text,
  serviceTypeText : Types.ServiceType -> Text,
  optTooLong : (?Text, Nat) -> Bool,
  isPropertyParty : (Text, Principal) -> async* Result.Result<Bool, Types.Error>,
  readContrCanisterId : () -> Text,
  contractorStatus : Principal -> async ?(Bool, Bool),
  putJob : Types.Job -> (),
  contractorAttest : Map.Map<Text, Bool>,
  notifyJobVerified : Types.Job -> (),
  notifyReviewRequest : (Types.Job, Principal) -> (),
  notifyAwaitingSignature : Types.Job -> (),
  reportReferralJob : (Types.Job, Principal) -> async* ()
) {
  // ─── Contractor Invite Tokens ─────────────────────────────────────────────────

  private func blobToHex(b : Blob) : Text {
    let hex = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'];
    let bytes = b.toArray();
    var result = "";
    for byte in bytes.values() {
      let n = byte.toNat();
      result #= hex[n / 16].toText();
      result #= hex[n % 16].toText()
    };
    result
  };

  /// Create a single-use invite token for a job so a contractor can sign
  /// without needing a HomeGentic account.  Caller must be the job's homeowner.
  /// The address shown to the contractor is read from the property canister;
  /// `typedAddress` is used only when property isn't wired (local dev).
  /// Token expires after 48 hours.
  public shared (msg) func createInviteToken(
    jobId : Text,
    typedAddress : Text
  ) : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    let job = switch jobs.get(jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };

    switch (await* authorize(job.propertyId, job.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
    if job.isDiy { return #err(#InvalidInput("DIY jobs do not require contractor signature")) };
    if job.contractorSigned { return #err(#InvalidInput("Contractor has already signed this job")) };

    let propertyAddress : Text = if Text.size(readPropCanisterId()) > 0 {
      let propActor : actor { getPropertyAddress : shared query Text -> async ?Text } = actor (readPropCanisterId());
      let found = try { await propActor.getPropertyAddress(job.propertyId) }
                  catch _ { return #err(#Unavailable(Canisters.unavailable("property"))) };
      switch found {
        case ?a { a }
        case null { return #err(#NotFound) }
      }
    } else { typedAddress };

    let randBytes = await Random.blob();
    let token = "INV_" # blobToHex(randBytes);
    let now = Time.now();
    let entry : Types.InviteToken = {
      token;
      jobId;
      propertyAddress;
      createdAt = now;
      expiresAt = now + 48 * 60 * 60 * 1_000_000_000;
      usedAt = null;
      // R2: when a contractor is already linked to the job the invite is
      // bound to that profile; otherwise it is a bearer link (guest flow).
      contractorPrincipal = job.contractor
    };
    inviteTokens.add(token, entry);
    #ok(token)
  };

  /// Return a safe preview of the job for the public verify page.
  /// No authentication required — the token is the credential.
  public query func getJobByInviteToken(token : Text) : async Result.Result<Types.InvitePreview, Types.Error> {
    let invite = switch inviteTokens.get(token) {
      case null { return #err(#NotFound) }
      case ?i { i }
    };
    // SA-13: the link shows the home's address, so it stops with its 48 hours.
    // A used one still opens until then: the contractor adds a lien waiver there.
    if Time.now() > invite.expiresAt { return #err(#InvalidInput("This invite link has expired")) };
    let job = switch jobs.get(invite.jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };
    #ok({
      jobId = job.id;
      title = job.title;
      serviceType = job.serviceType;
      description = job.description;
      amount = job.amount;
      completedDate = job.completedDate;
      propertyAddress = invite.propertyAddress;
      contractorName = job.contractorName;
      expiresAt = invite.expiresAt;
      alreadySigned = job.contractorSigned
    })
  };

  /// Redeem an invite token: mark the contractor's signature on the job.
  /// M-12: Caller is captured; if the token was locked to a specific contractor
  /// principal, only that principal may redeem it. Tokens without one are bearer links —
  /// the guest-contractor flow, where the homeowner can't know the signer's principal.
  /// Sets contractorSigned = true; if homeownerSigned is also true, auto-verifies.
  ///
  /// #518 — the redeemer now supplies identity fields (name/phone/email,
  /// optional license number). These are cross-called to the contractor
  /// canister to create-or-link a ContractorProfile for the redeeming
  /// principal (admin-approval-gated, isVerified defaults false — same
  /// unverified-tier weight every new contractor starts at; NOT a live
  /// license-registry check, see #518's non-goals) before the job is
  /// mutated, so a rejected identity never burns the single-use token.
  public shared (msg) func redeemInviteToken(
    token : Text,
    contractorName : Text,
    phone : Text,
    email : Text,
    licenseNumber : ?Text,
  ) : async Result.Result<Types.Job, Types.Error> {
    // M-2: anonymous / pause / rate-limit checks (inspect is not a boundary).
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(token) > 100 { return #err(#NotFound) };
    let invite = switch inviteTokens.get(token) {
      case null { return #err(#NotFound) }
      case ?i { i }
    };

    if invite.usedAt != null { return #err(#InvalidInput("This invite link has already been used")) };
    if Time.now() > invite.expiresAt { return #err(#InvalidInput("This invite link has expired")) };

    // M-12: Validate caller against intended contractor principal (when set).
    switch invite.contractorPrincipal {
      case ?intended {
        if msg.caller != intended { return #err(#NotAuthorized) }
      }
      case null {} // bearer link (guest contractor) — the link itself is the credential
    };

    let job = switch jobs.get(invite.jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };

    if job.contractorSigned { return #err(#AlreadyVerified) };

    if Text.size(contractorName) == 0 { return #err(#InvalidInput("contractorName cannot be empty")) };
    if Text.size(phone) == 0 { return #err(#InvalidInput("phone cannot be empty")) };
    if Text.size(email) == 0 { return #err(#InvalidInput("email cannot be empty")) };
    if (Text.size(contractorName) > 200 or Text.size(phone) > 50 or Text.size(email) > 254
      or optTooLong(licenseNumber, 100)) {
      return #err(#InvalidInput("contractor details are too long"))
    };

    // M-2: the signer must be a different party from the homeowner side.
    // A job already linked to a contractor can only be signed by that contractor.
    if msg.caller == job.homeowner { return #err(#NotAuthorized) };
    switch job.contractor {
      case ?linked { if msg.caller != linked { return #err(#NotAuthorized) } }
      case null {}
    };
    switch (await* isPropertyParty(job.propertyId, msg.caller)) {
      case #err(e) { return #err(e) }
      case #ok(true) { return #err(#NotAuthorized) }
      case #ok(false) {}
    };

    let svcText = serviceTypeText(job.serviceType);

    // Identity capture happens BEFORE any job/token mutation — a rejected
    // identity (bad format, contractor canister down) must not burn the
    // single-use invite token.
    if Text.size(readContrCanisterId()) > 0 {
      type ContrError = Errors.Common or { #AlreadyExists };
      let contrActor = actor (readContrCanisterId()) : actor {
        createOrLinkGuestProfile : (Principal, Text, Text, Text, ?Text, Text, Text) -> async { #ok : (); #err : ContrError }
      };
      let linked = try { await contrActor.createOrLinkGuestProfile(msg.caller, contractorName, phone, email, licenseNumber, svcText, job.id) }
                   catch _ { return #err(#Unavailable(Canisters.unavailable("contractor"))) };
      switch linked {
        case #err(#Paused) { return #err(#Paused) }
        case #err(#RateLimited) { return #err(#RateLimited) }
        case #err(#Unavailable(m)) { return #err(#Unavailable(m)) }
        case #err(_) { return #err(#InvalidInput("Could not verify contractor identity — check name/phone/email/license format")) }
        case #ok(()) {}
      }
    };

    // R2: the redeemer must hold a contractor profile (the guest flow above
    // creates one, unverified). Record whether it is admin-verified: only a
    // verified profile's signature counts toward scores and certificates.
    let attest : ?Bool = switch (await contractorStatus(msg.caller)) {
      case null { null } // contractor canister not wired (local dev)
      case ?(false, _) { return #err(#InvalidInput("A contractor profile is required to sign this job")) }
      case ?(true, isVer) { ?isVer }
    };

    // Re-read fresh after the await above — a concurrent call could have
    // already redeemed this same token (or otherwise mutated the job) while
    // this call was suspended waiting on the contractor canister.
    let freshInvite = switch inviteTokens.get(token) {
      case null { return #err(#NotFound) }
      case ?i { i }
    };
    if freshInvite.usedAt != null { return #err(#InvalidInput("This invite link has already been used")) };
    let freshJob = switch jobs.get(freshInvite.jobId) {
      case null { return #err(#NotFound) }
      case ?j { j }
    };
    if freshJob.contractorSigned { return #err(#AlreadyVerified) };
    if freshJob.verified { return #err(#AlreadyVerified) };
    if msg.caller == freshJob.homeowner { return #err(#NotAuthorized) };
    switch freshJob.contractor {
      case ?linked { if msg.caller != linked { return #err(#NotAuthorized) } }
      case null {}
    };
    switch freshInvite.contractorPrincipal {
      case ?intended { if msg.caller != intended { return #err(#NotAuthorized) } }
      case null {}
    };

    let bothSigned = freshJob.homeownerSigned;
    let updated : Types.Job = {
      id = freshJob.id;
      propertyId = freshJob.propertyId;
      homeowner = freshJob.homeowner;
      // Only fill contractor if unset — never clobber a prior linkContractor() call.
      contractor = switch freshJob.contractor { case null { ?msg.caller } case ?c { ?c } };
      title = freshJob.title;
      serviceType = freshJob.serviceType;
      description = freshJob.description;
      contractorName = freshJob.contractorName;
      amount = freshJob.amount;
      completedDate = freshJob.completedDate;
      permitNumber = freshJob.permitNumber;
      warrantyMonths = freshJob.warrantyMonths;
      isDiy = freshJob.isDiy;
      status = if bothSigned { #Verified } else { freshJob.status };
      verified = bothSigned;
      homeownerSigned = freshJob.homeownerSigned;
      contractorSigned = true;
      createdAt = freshJob.createdAt;
      sourceQuoteId = freshJob.sourceQuoteId
    };
    putJob(updated);
    switch attest {
      case ?ok { contractorAttest.add(updated.id, ok) }
      case null {}
    };

    // Mark token as used
    let usedInvite : Types.InviteToken = {
      token = freshInvite.token;
      jobId = freshInvite.jobId;
      propertyAddress = freshInvite.propertyAddress;
      createdAt = freshInvite.createdAt;
      expiresAt = freshInvite.expiresAt;
      usedAt = ?Time.now();
      contractorPrincipal = freshInvite.contractorPrincipal
    };
    inviteTokens.add(token, usedInvite);

    if bothSigned {
      notifyJobVerified(updated);
      notifyReviewRequest(updated, msg.caller)
    } else { notifyAwaitingSignature(updated) };

    // Notify contractor canister when the job becomes fully verified —
    // mirrors verifyJob()'s cross-call exactly, same try/catch so a trap or
    // network error doesn't roll back the already-committed signature.
    if bothSigned and Text.size(readContrCanisterId()) > 0 {
      type ContrError2 = Errors.Common or { #AlreadyExists };
      let contrActor2 = actor (readContrCanisterId()) : actor {
        recordJobVerified : (Principal, Text, Text, Principal) -> async { #ok : (); #err : ContrError2 }
      };
      try {
        ignore await contrActor2.recordJobVerified(msg.caller, updated.id, svcText, updated.homeowner)
      } catch _e {}
    };
    if bothSigned {
      switch updated.contractor {
        case ?con { await* reportReferralJob(updated, con) }
        case null {}
      }
    };

    #ok(updated)
  }

}
