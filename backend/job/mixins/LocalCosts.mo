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
import InvitesMixin "../mixins/Invites";
import ProposalsMixin "../mixins/Proposals";
import EmailInboxMixin "../mixins/EmailInbox";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  settings : Types.Settings,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  propertyOwner : Text -> async* Result.Result<Principal, Types.Error>,
  costShares : Map.Map<Text, Types.CostShare>,
  sharesByOwner : Index.Index,
  jobsByProperty : Index.Index,
  sharesByZip : Index.Index,
  jobsByHomeowner : Index.Index,
  jobs : Map.Map<Text, Types.Job>,
  isTrustedCanister : Principal -> Bool,
  shareIndexes : [Index.Keyed<Types.CostShare>],
  contractorAttest : Map.Map<Text, Bool>,
  sharesByZip3 : Index.Index,
  notifyLog : Map.Map<Nat, Notify.Event>,
  isAdmin : Principal -> Bool,
  soldHome : (Text, Principal) -> Bool,
  jobIndexes : [Index.Keyed<Types.Job>],
  costCategories : Map.Map<Text, Types.CostCategory>,
  dropCloseout : Text -> (),
  inviteTokens : Map.Map<Text, Types.InviteToken>,
  forgetInbox : Principal -> (),
  forgetCalendarFeed : Principal -> Bool,
  errsByMethod : Map.Map<Text, Nat>
) {
  // ─── Verified local costs ───────────────────────────────────────────────────
  // Owners choose, home by home, to share their finished job costs. Anyone can
  // then read an anonymous price range for a trade near a ZIP, built from
  // those homes' dual-signed jobs (rules in LocalCosts.mo).

  /// Turn sharing of one home's finished job costs on or off. The home's
  /// owner only (not co-owners or managers).
  public shared (msg) func setCostSharing(propertyId : Text, share : Bool) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if propertyId.size() == 0 or propertyId.size() > 100 { return #err(#InvalidInput("invalid propertyId")) };
    if canisterIds.propCanisterId == "" { return #err(#Unavailable(Canisters.unavailable("property"))) };
    switch (await* propertyOwner(propertyId)) {
      case #err(e) { return #err(e) }
      case #ok(owner) { if owner != msg.caller { return #err(#NotAuthorized) } }
    };
    if not share {
      Index.delete(costShares, shareIndexes, propertyId);
      return #ok(())
    };
    let propActor : actor { getPropertyAddress : shared query Text -> async ?Text } = actor (canisterIds.propCanisterId);
    let address = try { await propActor.getPropertyAddress(propertyId) }
                  catch _ { return #err(#Unavailable(Canisters.unavailable("property"))) };
    let zip = switch address {
      case null { return #err(#NotFound) }
      case ?a { switch LocalCosts.zipOfAddress(a) {
        case ?z { z }
        case null { return #err(#InvalidInput("This home's ZIP code isn't a 5-digit U.S. ZIP, so its costs can't be grouped by area.")) }
      } }
    };
    Index.put(costShares, shareIndexes, propertyId, { owner = msg.caller; zip; since = Time.now() });
    #ok(())
  };

  /// The caller's homes that share their finished job costs.
  public query (msg) func getMyCostSharing() : async [Text] {
    Index.ids(sharesByOwner, msg.caller.toText()).toArray()
  };

  /// One sharing home's newest job of `svc` that counts toward the range:
  /// finished in the window, recorded by the owner who shares it, signed by
  /// the homeowner and by a contractor HomeGentic has verified (attestation
  /// ?true), not DIY. (amount, contractor), or null.
  private func newestSharedJob(propertyId : Text, owner : Principal, svc : Types.ServiceType, cutoff : Int) : ?(Nat, Principal) {
    var best : ?(Int, Nat, Principal) = null;
    for j in Index.records(jobsByProperty, propertyId, jobs) {
      switch j.contractor {
        case ?c {
          let counts = j.serviceType == svc and j.homeowner == owner and not j.isDiy
            and j.verified and j.homeownerSigned and j.contractorSigned and j.amount > 0
            and j.completedDate >= cutoff and contractorAttest.get(j.id) == ?true;
          let newer = switch best { case ?(t, _, _) { j.completedDate > t } case null { true } };
          if counts and newer { best := ?(j.completedDate, j.amount, c) }
        }
        case null {}
      }
    };
    switch best { case ?(_, amount, c) { ?(amount, c) } case null { null } }
  };

  /// Anonymous price range for `serviceType` near `zip`, from the newest
  /// qualifying job at each sharing home in that ZIP, widening to the ZIP's
  /// first three digits when the ZIP alone has too few homes or contractors.
  /// Null when neither has enough (LocalCosts.MIN_HOMES / MIN_CONTRACTORS).
  public query func getVerifiedLocalCosts(serviceType : Text, zip : Text) : async ?Types.VerifiedCosts {
    let svc = switch ServiceTypes.fromText(serviceType) { case ?s { s } case null { return null } };
    let z = switch LocalCosts.zip5(zip) { case ?z { z } case null { return null } };
    let cutoff = Time.now() - LocalCosts.WINDOW_NS;
    let tries : [(Index.Index, Text, Text)] = [
      (sharesByZip, z, z),
      (sharesByZip3, Text.fromIter(z.chars().take(3)), Text.fromIter(z.chars().take(3)) # "xx"),
    ];
    for (ix, key, area) in tries.values() {
      let amounts = List.empty<Nat>();
      let contractors = Map.empty<Text, ()>();
      for propertyId in Index.ids(ix, key) {
        switch costShares.get(propertyId) {
          case ?s {
            switch newestSharedJob(propertyId, s.owner, svc, cutoff) {
              case ?(amount, c) { amounts.add(amount); contractors.add(c.toText(), ()) }
              case null {}
            }
          }
          case null {}
        }
      };
      switch LocalCosts.stats(amounts.toArray(), contractors.size(), area) {
        case ?st { return ?st }
        case null {}
      }
    };
    null
  };

  private func forgetCostSharing(owner : Principal) {
    for id in Index.ids(sharesByOwner, owner.toText()).toArray().values() {
      Index.delete(costShares, shareIndexes, id)
    }
  };

  /// Account deletion: removes the jobs the caller logged on homes they own,
  /// and everything else this canister holds for them. Returns how many jobs
  /// were removed.
  ///
  /// SA-2 (security audit 2026-12-23): a job is part of its home's history, so
  /// one on a home the caller sold, or logged as a manager of someone else's,
  /// stays with that home. When the property canister can't say whose a home
  /// is, nothing is removed and the caller tries again.
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };

    let othersHomes = Set.empty<Text>();
    let asked = Set.empty<Text>();
    for j in Index.records(jobsByHomeowner, msg.caller.toText(), jobs).toArray().values() {
      if not asked.contains(j.propertyId) {
        asked.add(j.propertyId);
        if canisterIds.propCanisterId == "" {
          if soldHome(j.propertyId, msg.caller) { othersHomes.add(j.propertyId) }
        } else {
          switch (await* Canisters.ownerOf(canisterIds.propCanisterId, j.propertyId)) {
            case #ok(?owner) { if owner != msg.caller { othersHomes.add(j.propertyId) } }
            case #ok(null) {} // the home's record is gone, so no one else needs the job
            case #err(e) { return #err(e) }
          }
        }
      }
    };

    // Only homes asked about: a job logged on another one meanwhile stays.
    let ids = Index.records(jobsByHomeowner, msg.caller.toText(), jobs)
      .filter(func(j : Types.Job) : Bool { asked.contains(j.propertyId) and not othersHomes.contains(j.propertyId) })
      .map(func(j : Types.Job) : Text { j.id })
      .toArray();
    let idSet = Map.empty<Text, ()>();
    for id in ids.values() {
      Index.delete(jobs, jobIndexes, id);
      contractorAttest.remove(id);
      costCategories.remove(id);
      dropCloseout(id);
      idSet.add(id, ())
    };

    // CD-6: invite tokens only exist for jobs, so a caller with no jobs
    // skips the scan (notifyLog is capped at Notify.MAX_EVENTS).
    if ids.size() > 0 {
      let tokens = inviteTokens.entries()
        .filter(func((_, t)) = idSet.containsKey(t.jobId))
        .map(func((k, _)) = k)
        .toArray();
      for k in tokens.values() { inviteTokens.remove(k) }
    };

    let events = notifyLog.entries()
      .filter(func((_, e)) = idSet.containsKey(e.refId) or e.recipient == ?msg.caller)
      .map(func((seq, _)) = seq)
      .toArray();
    for seq in events.values() { notifyLog.remove(seq) };
    forgetInbox(msg.caller);
    ignore forgetCalendarFeed(msg.caller);
    forgetCostSharing(msg.caller);

    #ok(ids.size())
  };

  /// Returns all jobs that were sourced via a HomeGentic quote request.
  /// H-17: Admin-only — this view exposes quote IDs and referral attribution.
  public shared (msg) func getReferralJobs() : async Result.Result<[Types.Job], Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let result = jobs.values().toArray().filter(
      func(j : Types.Job) : Bool {
        switch j.sourceQuoteId {
          case null { false }
          case ?qid { Text.size(qid) > 0 }
        }
      }
    );
    #ok(result)
  };

  /// Whether `homeowner` has a job with `contractor` (logged by either side;
  /// a proposal counts once the homeowner approves it), for the
  /// contractor canister's getContractorEmail. Trusted canisters only, so it
  /// can't be used to probe who hired whom.
  public query (msg) func hasJobWithContractor(homeowner : Principal, contractor : Principal) : async Bool {
    if not isTrustedCanister(msg.caller) and not isAdmin(msg.caller) { return false };
    Option.isSome(Index.records(jobsByHomeowner, homeowner.toText(), jobs).find(
      // A proposal the homeowner hasn't approved (or turned down) doesn't count.
      func(j : Types.Job) : Bool {
        j.contractor == ?contractor and j.status != #PendingHomeownerApproval and j.status != #RejectedByHomeowner
      }
    ))
  };

  public query func getMetrics() : async Types.Metrics {
    var pending = 0;
    var completed = 0;
    var verified = 0;
    var diy = 0;

    for j in jobs.values() {
      if j.isDiy { diy += 1 };
      switch j.status {
        case #Pending { pending += 1 }
        case #Completed { completed += 1 }
        case #Verified { verified += 1 }
        case #PendingHomeownerApproval { pending += 1 }
        case _ {}
      }
    };

    {
      totalJobs = jobs.size();
      pendingJobs = pending;
      completedJobs = completed;
      verifiedJobs = verified;
      diyJobs = diy;
      isPaused = settings.isPaused;
      errorsByMethod = errsByMethod.entries().toArray()
    }
  };

  /// A guide for AI assistants and other integrators to how this canister
  /// behaves: units, auth, what can't be undone, fees (service-discoverability
  /// skill, Layer 3; read through ICP MCP). Text in ./ApiDoc.mo.
  public query func getApiDoc() : async Text { ApiDoc.text() }

}
