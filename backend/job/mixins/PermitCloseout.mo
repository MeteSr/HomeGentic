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
import Types "../Types";

mixin (
  permitStatuses : Map.Map<Text, Types.PermitStatus>,
  jobs : Map.Map<Text, Types.Job>,
  readPhotoCanisterId : () -> Text,
  jobsByProperty : Index.Index,
  MAX_PROPERTY_BATCH : Nat,
  isAdmin : Principal -> Bool,
  readPropCanisterId : () -> Text,
  jobsByHomeowner : Index.Index,
  costShares : Map.Map<Text, Types.CostShare>,
  formerOwners : Map.Map<Text, [Principal]>,
  jobsByContractor : Index.Index,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  jobPapers : Map.Map<Text, [Types.JobPaper]>,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  isTrustedCanister : Principal -> Bool,
  ownsJob : (Text, Principal) -> Bool,
  loggedByCurrent : (Types.Job, Principal) -> Bool,
  countsAsVerified : Types.Job -> Bool,
  soldHome : (Text, Principal) -> Bool,
  shareIndexes : [Index.Keyed<Types.CostShare>],
  putJob : Types.Job -> (),
  isPropertyParty : (Text, Principal) -> async* Result.Result<Bool, Types.Error>,
  contractorStatus : Principal -> async ?(Bool, Bool),
  notifyAwaitingContractorSignature : (Types.Job, Principal) -> (),
  countError : Text -> (),
  isNotifier : Principal -> Bool,
  serviceTypeText : Types.ServiceType -> Text,
  contractorAttest : Map.Map<Text, Bool>,
  notifyAwaitingSignature : Types.Job -> (),
  notifyJobVerified : Types.Job -> (),
  notifyReviewRequest : (Types.Job, Principal) -> (),
  reportReferralJob : (Types.Job, Principal) -> async* (),
  readContrCanisterId : () -> Text
) {
  // ─── #716: permit close-out and lien waivers ──────────────────────────────

  private transient let MAX_PAPERS_PER_JOB : Nat = 10;

  private func isProposal(j : Types.Job) : Bool {
    j.status == #PendingHomeownerApproval or j.status == #RejectedByHomeowner
  };

  private func closeoutOf(jobId : Text) : ?Types.JobCloseout {
    let permitStatus = permitStatuses.get(jobId);
    let papers = jobPapers.get(jobId) ?? [];
    if permitStatus == null and papers.size() == 0 { null }
    else { ?{ jobId; permitStatus; papers } }
  };

  /// #716: record where a job's permit stands, or clear it with null. Write
  /// access to the home (owner, co-owner, manager). Works on verified jobs:
  /// a permit usually closes after the work is signed.
  public shared (msg) func setPermitStatus(jobId : Text, status : ?Types.PermitStatus) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let before = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
    let j = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    if isProposal(j) { return #err(#InvalidInput("Accept this proposed job before recording its permit")) };
    switch status {
      case null { permitStatuses.remove(jobId) }
      case ?s { permitStatuses.add(jobId, s) }
    };
    #ok(())
  };

  /// #716: file a close-out paper (a vault document id) on a job. The
  /// household's writers may file either kind; the contractor who signed the
  /// job may file its final lien waiver. Filing the same document again
  /// replaces the entry. A DIY job has no contractor, so no lien waiver.
  public shared (msg) func addJobPaper(jobId : Text, kind : Types.PaperKind, photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(photoId) == 0 or Text.size(photoId) > 100 { return #err(#InvalidInput("Choose a document to file")) };
    let before = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    let byContractor = before.contractor == ?msg.caller and before.contractorSigned and kind == #FinalLienWaiver;
    // M-2 (security audit 2026-11-10): the paper must be a vault document of
    // the matching type on this job's home, so a report's "lien waiver on
    // file" count can't be made up. Asked first; reported only to callers who
    // pass the access check below, which stays the last await.
    let docProblem = await* paperDocProblem(photoId, kind, before.propertyId);
    if not byContractor {
      switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} }
    };
    switch docProblem { case ?e { return #err(e) } case null {} };
    let j = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    if j.propertyId != before.propertyId { return #err(#NotFound) };
    if isProposal(j) { return #err(#InvalidInput("Accept this proposed job before filing papers on it")) };
    if j.isDiy and kind == #FinalLienWaiver { return #err(#InvalidInput("A DIY job has no contractor to sign a lien waiver")) };
    let kept = (jobPapers.get(jobId) ?? []).filter(func p = p.photoId != photoId);
    if kept.size() >= MAX_PAPERS_PER_JOB { return #err(#InvalidInput("A job can hold up to " # MAX_PAPERS_PER_JOB.toText() # " close-out papers")) };
    let paper : Types.JobPaper = { kind; photoId; addedBy = msg.caller; addedAt = Time.now() };
    jobPapers.add(jobId, kept.concat([paper]));
    #ok(())
  };

  /// M-2: why `photoId` can't be filed as a `kind` paper on a job of
  /// `propertyId`, or null when it can. #Unavailable when the photo canister
  /// isn't wired or didn't answer (fail closed).
  private func paperDocProblem(photoId : Text, kind : Types.PaperKind, propertyId : Text) : async* ?Types.Error {
    if Text.size(readPhotoCanisterId()) == 0 {
      return ?#Unavailable("Filing close-out papers is unavailable right now. Please try again later.")
    };
    let photo = actor (readPhotoCanisterId()) : actor {
      getPaperDocument : shared query Text -> async ?{ propertyId : Text; docType : Text }
    };
    let found = try { await photo.getPaperDocument(photoId) } catch _ {
      return ?#Unavailable(Canisters.unavailable("photo"))
    };
    let (wantType, label_) = switch kind {
      case #FinalLienWaiver { ("LienWaiver", "a final lien waiver") }
      case #NoticeOfCommencement { ("NOC", "a Notice of Commencement") }
    };
    switch found {
      case ?d { if d.propertyId == propertyId and d.docType == wantType { return null } }
      case null {}
    };
    ?#InvalidInput("Choose " # label_ # " from this home's documents")
  };

  /// M-2: the photo canister says a vault document was deleted; it comes off
  /// every job on `propertyId` it was filed on. Returns how many papers went.
  /// The photo canister and admins only.
  public shared (msg) func paperDocumentDeleted(photoId : Text, propertyId : Text) : async Result.Result<Nat, Types.Error> {
    if msg.caller.toText() != readPhotoCanisterId() and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    var removed = 0;
    for jobId in Index.ids(jobsByProperty, propertyId) {
      switch jobPapers.get(jobId) {
        case ?papers {
          let kept = papers.filter(func p = p.photoId != photoId);
          if kept.size() != papers.size() {
            removed += papers.size() - kept.size();
            if kept.size() == 0 { jobPapers.remove(jobId) } else { jobPapers.add(jobId, kept) }
          }
        }
        case null {}
      }
    };
    #ok(removed)
  };

  /// #716: take a paper off a job (the vault document itself stays). The
  /// household's writers, or whoever filed it.
  public shared (msg) func removeJobPaper(jobId : Text, photoId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let before = switch jobs.get(jobId) { case null { return #err(#NotFound) } case ?j { j } };
    let filedByCaller = (jobPapers.get(jobId) ?? []).any(func p = p.photoId == photoId and p.addedBy == msg.caller);
    if not filedByCaller {
      switch (await* authorize(before.propertyId, before.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} }
    };
    let papers = jobPapers.get(jobId) ?? [];
    let kept = papers.filter(func p = p.photoId != photoId);
    if kept.size() == papers.size() { return #err(#NotFound) };
    if kept.size() == 0 { jobPapers.remove(jobId) } else { jobPapers.add(jobId, kept) };
    #ok(())
  };

  /// #716: permit statuses and close-out papers for the jobs of several
  /// properties. Same access rule as getJobsForProperties. Jobs with neither
  /// are left out.
  public composite query (msg) func getJobCloseouts(propertyIds : [Text]) : async [Types.JobCloseout] {
    if msg.caller.isAnonymous() { return [] };
    let ids = propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), MAX_PROPERTY_BATCH));
    // X-5: with no property canister wired, a caller sees only jobs they
    // recorded themselves, never everyone's (as bills does).
    let open = isAdmin(msg.caller) or isTrustedCanister(msg.caller);
    let unwired = not open and Text.size(readPropCanisterId()) == 0;
    let roles : [?Canisters.AccessRole] =
      if open or unwired { [] } else { await Canisters.property(readPropCanisterId()).getAccessRoles(ids, msg.caller) };
    let out = List.empty<Types.JobCloseout>();
    for i in ids.keys() {
      if open or unwired or (i < roles.size() and Canisters.hasRole(roles[i])) {
        for jobId in Index.ids(jobsByProperty, ids[i]) {
          if not unwired or ownsJob(jobId, msg.caller) { switch closeoutOf(jobId) { case ?c { out.add(c) } case null {} } }
        }
      }
    };
    out.toArray()
  };

  /// #716: the same for one property, for the report canister (a plain
  /// query, so an update call can make it). Trusted canisters and admins only.
  public query (msg) func getCloseoutsForProperty(propertyId : Text) : async [Types.JobCloseout] {
    if not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) { return [] };
    let out = List.empty<Types.JobCloseout>();
    for jobId in Index.ids(jobsByProperty, propertyId) {
      switch closeoutOf(jobId) { case ?c { out.add(c) } case null {} }
    };
    out.toArray()
  };

  /// #716: for the photo canister. The property id when `uploader` is the
  /// contractor who signed this (non-DIY) job, so their final lien waiver can
  /// go straight into the home's document vault. Trusted canisters and
  /// admins only; null for everyone else.
  public query (msg) func waiverUploadTarget(jobId : Text, uploader : Principal) : async ?Text {
    if not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) { return null };
    switch jobs.get(jobId) {
      case ?j {
        if not j.isDiy and j.contractorSigned and j.contractor == ?uploader and not isProposal(j) { ?j.propertyId } else { null }
      }
      case null { null }
    }
  };

  /// Returns a lightweight snapshot of all jobs for a property, suitable for
  /// cross-canister consumption by the market canister's computePropertyScore.
  /// What a home owner paid is private: admins, trusted canisters (market) and
  /// notifiers (the Home Pulse relay) get every job; anyone else gets only the
  /// jobs they are the homeowner on, so a stranger gets [].
  public query (msg) func getJobSnapshotsForProperty(propertyId : Text) : async [Types.JobSnapshot] {
    if msg.caller.isAnonymous() { return [] };
    let all = isAdmin(msg.caller) or isTrustedCanister(msg.caller) or isNotifier(msg.caller);
    Iter.toArray(Index.records(jobsByProperty, propertyId, jobs).filter(
      func(j : Types.Job) : Bool { all or loggedByCurrent(j, msg.caller) }
    ).map(
      func(j : Types.Job) : Types.JobSnapshot {
        {
          serviceType = serviceTypeText(j.serviceType);
          completedYear = Score.yearOf(j.completedDate);
          amountCents = j.amount;
          isDiy = j.isDiy;
          isVerified = countsAsVerified(j)
        }
      }
    ))
  };

  /// R2: ids of this property's dual-signed jobs whose contractor signature
  /// came from an UNVERIFIED contractor profile. Those jobs are excluded from
  /// scores, certificates and report verified-job counts. Read by the report
  /// canister and by the frontend (to label them).
  public query func getUnattestedJobIds(propertyId : Text) : async [Text] {
    Iter.toArray(Iter.map(
      Index.records(jobsByProperty, propertyId, jobs).filter(func(j : Types.Job) : Bool {
        j.verified and not countsAsVerified(j)
      }),
      func(j : Types.Job) : Text { j.id }
    ))
  };

  /// Returns all jobs whose homeowner field matches the given principal.
  /// D-1/H-5: caller-scoped — only that principal itself, admins and trusted
  /// canisters get the list; anyone else gets [].
  public query (msg) func getJobsByOwner(owner : Principal) : async [Types.Job] {
    if msg.caller.isAnonymous() { return [] };
    // Notifiers: the relay builds the weekly Home Pulse email from these.
    if msg.caller != owner and not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) and not isNotifier(msg.caller) { return [] };
    Index.records(jobsByHomeowner, owner.toText(), jobs)
      .filter(func(j : Types.Job) : Bool { not soldHome(j.propertyId, owner) }).toArray()
  };

  /// X-8: the property canister reports that `from` sold `propertyId` to
  /// `to`. `from` stops reading the jobs they recorded on it (getJob,
  /// getJobsByOwner); `to` loses any earlier mark, so buying a home back
  /// restores the view. The property canister and admins only.
  public shared (msg) func propertyTransferred(propertyId : Text, from : Principal, to : Principal) : async Result.Result<(), Types.Error> {
    if msg.caller.toText() != readPropCanisterId() and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if propertyId.size() == 0 or propertyId.size() > 100 { return #err(#InvalidInput("invalid propertyId")) };
    markFormer(propertyId, from, false);
    markFormer(propertyId, to, true);
    // The new owner hasn't chosen to share this home's costs.
    Index.delete(costShares, shareIndexes, propertyId);
    #ok(())
  };

  /// SA-8 (security audit 2026-12-23): the property canister reports that
  /// `who` lost their role on `propertyId` (allowed = false), or has one again.
  /// Without a role they stop reading the jobs they logged there. The property
  /// canister and admins only.
  public shared (msg) func accessChanged(propertyId : Text, who : Principal, allowed : Bool) : async Result.Result<(), Types.Error> {
    if msg.caller.toText() != readPropCanisterId() and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if propertyId.size() == 0 or propertyId.size() > 100 { return #err(#InvalidInput("invalid propertyId")) };
    markFormer(propertyId, who, allowed);
    #ok(())
  };

  /// Records whether `who` may still read the jobs they logged on a home.
  private func markFormer(propertyId : Text, who : Principal, allowed : Bool) {
    let others = (formerOwners.get(propertyId) ?? []).filter(func(x : Principal) : Bool { x != who });
    let grown = if allowed { others } else { others.concat([who]) };
    // Keep the 100 most recent for one home.
    let next = if grown.size() > 100 { grown.sliceToArray(grown.size() - 100 : Int, grown.size()) } else { grown };
    if next.size() == 0 { formerOwners.remove(propertyId) } else { formerOwners.add(propertyId, next) }
  };

  /// Fetch jobs where the caller is the linked contractor and has not yet signed.
  public query (msg) func getJobsPendingMySignature() : async [Types.Job] {
    Iter.toArray(Index.records(jobsByContractor, msg.caller.toText(), jobs).filter(func(j : Types.Job) : Bool {
      not j.contractorSigned and not j.verified
    }))
  };

  /// Fetch the caller's own jobs sourced via a HomeGentic quote request — the
  /// bids they won. Contractor-scoped counterpart to getReferralJobs (which is
  /// admin-only and returns every contractor's jobs). Backs the Contractor Plan
  /// & Billing fee ledger.
  public query (msg) func getMyReferralJobs() : async [Types.Job] {
    Iter.toArray(Index.records(jobsByContractor, msg.caller.toText(), jobs).filter(func(j : Types.Job) : Bool {
      switch j.sourceQuoteId {
        case ?qid { Text.size(qid) > 0 }
        case null { false }
      }
    }))
  };

  /// Update a job's status. Only the homeowner (or admin) can do this on unverified jobs.
  public shared (msg) func updateJobStatus(jobId : Text, status : Types.JobStatus) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch jobs.get(jobId) {
      case null { #err(#NotFound) }
      case ?existing {
        if existing.verified { return #err(#AlreadyVerified) };
        if not isAdmin(msg.caller) {
          switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} }
        };

        // Re-read fresh after the await above — a concurrent call (verifyJob,
        // linkContractor, another updateJobStatus) could have already mutated
        // this job while this call was suspended waiting on authorize.
        switch jobs.get(jobId) {
          case null { return #err(#NotFound) }
          case ?fresh {
            if fresh.verified { return #err(#AlreadyVerified) };

            let updated : Types.Job = {
              id = fresh.id;
              propertyId = fresh.propertyId;
              homeowner = fresh.homeowner;
              contractor = fresh.contractor;
              title = fresh.title;
              serviceType = fresh.serviceType;
              description = fresh.description;
              contractorName = fresh.contractorName;
              amount = fresh.amount;
              completedDate = fresh.completedDate;
              permitNumber = fresh.permitNumber;
              warrantyMonths = fresh.warrantyMonths;
              isDiy = fresh.isDiy;
              status;
              verified = fresh.verified;
              homeownerSigned = fresh.homeownerSigned;
              contractorSigned = fresh.contractorSigned;
              createdAt = fresh.createdAt;
              sourceQuoteId = fresh.sourceQuoteId
            };
            putJob(updated);
            #ok(updated)
          }
        }
      }
    }
  };

  /// Link a contractor Principal to a job. Only the homeowner can do this.
  /// Not applicable to DIY jobs.
  public shared (msg) func linkContractor(jobId : Text, contractorPrincipal : Principal) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch jobs.get(jobId) {
      case null { #err(#NotFound) }
      case ?existing {
        if existing.verified { return #err(#AlreadyVerified) };
        // M-2: the contractor must be a different party — not the caller, the
        // job's homeowner, or anyone with a role on the property — otherwise
        // the homeowner could complete the "dual" signature alone.
        if (contractorPrincipal.isAnonymous() or contractorPrincipal == msg.caller
          or contractorPrincipal == existing.homeowner) {
          return #err(#InvalidInput("The contractor must be a different person from the homeowner"))
        };
        switch (await* authorize(existing.propertyId, existing.homeowner, msg.caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };
        switch (await* isPropertyParty(existing.propertyId, contractorPrincipal)) {
          case #err(e) { return #err(e) }
          case #ok(true) { return #err(#InvalidInput("The contractor must be a different person from the homeowner")) }
          case #ok(false) {}
        };
        // R2: only principals with a contractor profile can be linked (fails
        // closed if the contractor canister errors; skipped only when it is
        // not wired, i.e. local dev).
        switch (await contractorStatus(contractorPrincipal)) {
          case ?(false, _) { return #err(#InvalidInput("That principal has no contractor profile")) }
          case _ {}
        };

        // Re-read fresh after the await above — a concurrent call could have
        // already verified or otherwise mutated this job while this call was
        // suspended waiting on authorize.
        switch jobs.get(jobId) {
          case null { return #err(#NotFound) }
          case ?fresh {
            if fresh.verified { return #err(#AlreadyVerified) };
            if fresh.isDiy { return #err(#InvalidInput("Cannot link contractor to a DIY job")) };

            let updated : Types.Job = {
              id = fresh.id;
              propertyId = fresh.propertyId;
              homeowner = fresh.homeowner;
              contractor = ?contractorPrincipal;
              title = fresh.title;
              serviceType = fresh.serviceType;
              description = fresh.description;
              contractorName = fresh.contractorName;
              amount = fresh.amount;
              completedDate = fresh.completedDate;
              permitNumber = fresh.permitNumber;
              warrantyMonths = fresh.warrantyMonths;
              isDiy = fresh.isDiy;
              status = fresh.status;
              verified = fresh.verified;
              homeownerSigned = fresh.homeownerSigned;
              contractorSigned = fresh.contractorSigned;
              createdAt = fresh.createdAt;
              sourceQuoteId = fresh.sourceQuoteId
            };
            putJob(updated);
            if fresh.homeownerSigned and not fresh.contractorSigned {
              notifyAwaitingContractorSignature(updated, contractorPrincipal)
            };
            #ok(updated)
          }
        }
      }
    }
  };

  /// Sign off on a completed job.
  ///
  /// Verification rules:
  ///   DIY job        — homeowner signature alone is sufficient.
  ///   Contractor job — both homeowner AND contractor must sign.
  public shared (msg) func verifyJob(jobId : Text) : async Result.Result<Types.Job, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch jobs.get(jobId) {
      case null {
        Debug.print("job.verifyJob: not found: " # jobId);
        countError("verifyJob");
        #err(#NotFound)
      }
      case ?existing {
        if existing.verified { return #err(#AlreadyVerified) };

        let caller = msg.caller;
        let isContractor = switch existing.contractor {
          case null { false }
          case ?con { caller == con }
        };
        let isHomeowner = if isContractor { false } else {
          switch (await* authorize(existing.propertyId, existing.homeowner, caller, true)) {
            case #ok(_) { true }
            case #err(#Unavailable(m)) { return #err(#Unavailable(m)) }
            case #err(_) { false }
          }
        };

        if not isHomeowner and not isContractor {
          Debug.print("job.verifyJob: unauthorized: " # caller.toText() # " job=" # jobId);
          countError("verifyJob");
          return #err(#NotAuthorized)
        };

        // R2: record whether the contractor signature comes from a verified
        // contractor profile — when the contractor signs now, or when the
        // homeowner completes a job whose contractor signed before R2.
        let attestNow : ?Bool = if existing.isDiy { null } else {
          let needed = isContractor
            or contractorAttest.get(jobId) == null;
          switch existing.contractor {
            case ?con {
              if not needed { null } else { switch (await contractorStatus(con)) {
                case null { null }
                case ?(_, isVer) { ?isVer }
              } }
            }
            case null { null }
          }
        };

        // Re-read fresh after the (conditional) await above — a concurrent
        // verifyJob call from the other party could have already recorded
        // its signature while this call was suspended waiting on
        // checkPropertyAuth. Building newHomeownerSigned/newContractorSigned
        // from the stale pre-await snapshot would let this write clobber the
        // other party's signature instead of combining with it.
        let existing2 = switch jobs.get(jobId) {
          case null { return #err(#NotFound) }
          case ?job { job }
        };
        if existing2.verified { return #err(#AlreadyVerified) };
        // The linked contractor may have changed while this call awaited.
        if existing2.contractor != existing.contractor { return #err(#InvalidInput("Job changed, retry")) };

        let newHomeownerSigned = existing2.homeownerSigned or isHomeowner;
        let newContractorSigned = existing2.contractorSigned or isContractor;

        // DIY: only homeowner signature needed.
        // Contractor: both signatures needed.
        let fullyVerified = if existing2.isDiy {
          newHomeownerSigned
        } else {
          newHomeownerSigned and newContractorSigned
        };

        let updated : Types.Job = {
          id = existing2.id;
          propertyId = existing2.propertyId;
          homeowner = existing2.homeowner;
          contractor = existing2.contractor;
          title = existing2.title;
          serviceType = existing2.serviceType;
          description = existing2.description;
          contractorName = existing2.contractorName;
          amount = existing2.amount;
          completedDate = existing2.completedDate;
          permitNumber = existing2.permitNumber;
          warrantyMonths = existing2.warrantyMonths;
          isDiy = existing2.isDiy;
          status = if fullyVerified { #Verified } else { existing2.status };
          verified = fullyVerified;
          homeownerSigned = newHomeownerSigned;
          contractorSigned = newContractorSigned;
          createdAt = existing2.createdAt;
          sourceQuoteId = existing2.sourceQuoteId
        };
        putJob(updated);
        switch attestNow {
          case ?ok {
            if isContractor or (fullyVerified and contractorAttest.get(jobId) == null) {
              contractorAttest.add(jobId, ok)
            }
          }
          case null {}
        };

        if isContractor and not existing2.contractorSigned and not newHomeownerSigned {
          notifyAwaitingSignature(updated)
        };
        if fullyVerified and isContractor {
          notifyJobVerified(updated)
        };
        if isHomeowner and not existing2.homeownerSigned and not newContractorSigned {
          switch existing2.contractor {
            case ?con { notifyAwaitingContractorSignature(updated, con) }
            case null {} // DIY, or no contractor linked yet — linkContractor notifies later
          }
        };

        if fullyVerified and not existing2.verified {
          switch existing2.contractor {
            case ?con { notifyReviewRequest(updated, con) }
            case null {}
          }
        };
        if fullyVerified and not existing2.isDiy {
          switch existing2.contractor {
            case ?con { await* reportReferralJob(updated, con) }
            case null {}
          }
        };

        // Notify contractor canister when job becomes fully verified
        if fullyVerified and Text.size(readContrCanisterId()) > 0 {
          switch existing2.contractor {
            case ?con {
              let svcText = serviceTypeText(existing2.serviceType);
              // The error is discarded, so its type is left open: a tag the
              // contractor canister adds can't make the reply undecodable.
              let contrActor = actor (readContrCanisterId()) : actor {
                recordJobVerified : (Principal, Text, Text, Principal) -> async { #ok : (); #err : Any }
              };
              // Await with try/catch so canister traps or network errors don't
              // propagate. #err results (e.g. #NotAuthorized) are valid values
              // and are simply discarded — job verification is already committed.
              try {
                ignore await contrActor.recordJobVerified(con, jobId, svcText, existing2.homeowner)
              } catch _e {}
            }
            case null {}
          }
        };

        #ok(updated)
      }
    }
  }

}
