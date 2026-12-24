import Array "mo:core/Array";
import Debug "mo:core/Debug";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import List "mo:core/List";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Cycles "mo:core/Cycles";
import ServiceTypes "../../shared/ServiceType";
import ServiceSubtypes "../../shared/ServiceSubtype";
import Notify "../../shared/Notify";
import Index "../../shared/Index";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import ThresholdCost "../../shared/ThresholdCost";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import AgentKeys "../../shared/AgentKeys";
import Visits "../Visits";
import JobPayments "../JobPayments";
import Money "../../shared/Money";
import NotifyKinds "../../shared/NotifyKinds";
import SealedBidsMixin "../mixins/SealedBids";
import VetKeysMixin "../mixins/VetKeys";
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  requests : Map.Map<Text, Types.QuoteRequest>,
  isRequester : (Types.QuoteRequest, Principal) -> Bool,
  usageSummaries : Map.Map<Text, Types.UsageSummary>,
  quotesFor : Text -> Iter.Iter<Types.Quote>,
  isAdmin : Principal -> Bool,
  contractorStats : Principal -> async* Result.Result<?Types.ContractorStats, Types.Error>,
  contractorMatches : (Types.QuoteRequest, Types.ContractorStats) -> Bool
) {
  // ─── Usage sharing ───────────────────────────────────────────────────────────

  private transient let MAX_USAGE_MONTHS : Nat = 12;
  private transient let MAX_USAGE_MONTH_CENTS : Nat = 10_000_000; // $100k/month — anything above is a typo
  private transient let MAX_USAGE_AMOUNT : Float = 1_000_000_000.0;

  /// Utilities a contractor for this service type has a real use for.
  private func relevantUsage(t : Types.ServiceType) : [Types.UsageCategory] {
    switch t {
      case #HVAC or #Windows or #Insulation { [#Electric, #Gas] } // load sizing, efficiency
      case #Electrical or #Solar { [#Electric] } // panel/array sizing
      case #Plumbing or #Landscaping { [#Water] } // leaks, irrigation
      case #Pool { [#Water, #Electric] } // fill/leaks, pump
      case (#Roofing or #Painting or #Flooring or #Gutters or #GeneralHandyman or #Pest
            or #Concrete or #Fencing or #Foundation or #Drywall or #KitchenRemodel
            or #BathroomRemodel or #Other) { [] }
    }
  };

  private func validMonth(m : Text) : Bool {
    let cs = m.toArray();
    if cs.size() != 7 or cs[4] != '-' { return false };
    for i in [0, 1, 2, 3, 5, 6].values() {
      if cs[i] < '0' or cs[i] > '9' { return false }
    };
    // Digits checked above, so the wrapping ops can't wrap.
    let mm = Nat32.toNat((cs[5].toNat32() -% 48) *% 10 +% (cs[6].toNat32() -% 48));
    mm >= 1 and mm <= 12
  };

  private func validateUsage(r : Types.QuoteRequest, u : Types.UsageSummary) : Result.Result<(), Types.Error> {
    if Text.size(u.asOf) != 10 { return #err(#InvalidInput("asOf must be YYYY-MM-DD")) };
    if u.series.size() == 0 { return #err(#InvalidInput("usage summary has no series")) };
    let allowed = relevantUsage(r.serviceType);
    for (s, i) in u.series.values().zip(Nat.range(0, u.series.size())) {
      if Option.isNull(allowed.find(func(c) { c == s.category })) {
        return #err(#InvalidInput("category not relevant to this service type"))
      };
      for j in Nat.range(0, i) {
        if u.series[j].category == s.category { return #err(#InvalidInput("duplicate category")) }
      };
      if s.months.size() == 0 or s.months.size() > MAX_USAGE_MONTHS {
        return #err(#InvalidInput("each series needs 1–12 months"))
      };
      switch s.unit { case ?unit { if Text.size(unit) == 0 or Text.size(unit) > 16 { return #err(#InvalidInput("invalid unit")) } } case null {} };
      for (m, k) in s.months.values().zip(Nat.range(0, s.months.size())) {
        if not validMonth(m.month) { return #err(#InvalidInput("month must be YYYY-MM")) };
        for l in Nat.range(0, k) {
          if s.months[l].month == m.month { return #err(#InvalidInput("duplicate month")) }
        };
        if m.amountCents > MAX_USAGE_MONTH_CENTS { return #err(#InvalidInput("monthly amount out of range")) };
        switch m.usage {
          // Written so NaN fails too.
          case ?x { if not (x >= 0.0 and x <= MAX_USAGE_AMOUNT) { return #err(#InvalidInput("usage out of range")) } }
          case null {}
        }
      }
    };
    #ok(())
  };

  /// Attach (or replace) utility usage on the caller's own open request.
  public shared (msg) func attachUsageSummary(requestId : Text, summary : Types.UsageSummary) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?r {
        if not isRequester(r, msg.caller) { return #err(#NotAuthorized) };
        if r.status != #Open and r.status != #Quoted {
          return #err(#InvalidInput("request is no longer open"))
        };
        switch validateUsage(r, summary) { case #err(e) { return #err(e) } case _ {} };
        usageSummaries.add(requestId, summary);
        #ok(())
      }
    }
  };

  /// Stop sharing usage on the caller's request.
  public shared (msg) func removeUsageSummary(requestId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch requests.get(requestId) {
      case null { #err(#NotFound) }
      case ?r {
        if not isRequester(r, msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
        usageSummaries.remove(requestId);
        #ok(())
      }
    }
  };

  /// Usage attached to a request. Readable by the requester, admins, any
  /// contractor who has quoted on it, and — while it's open — registered
  /// contractors the request is visible to (zip + quality thresholds).
  /// Everyone else gets NotAuthorized; no summary is #ok(null).
  public shared (msg) func getUsageSummary(requestId : Text) : async Result.Result<?Types.UsageSummary, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let r = switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?r { r }
    };
    let quoted = Option.isSome(quotesFor(requestId).find(func(q : Types.Quote) : Bool {
      q.contractor == msg.caller
    }));
    if not isRequester(r, msg.caller) and not isAdmin(msg.caller) and not quoted {
      if r.status != #Open and r.status != #Quoted { return #err(#NotAuthorized) };
      if Text.size(canisterIds.contrCanisterId) == 0 { return #err(#NotAuthorized) }; // can't verify — fail closed
      switch (await* contractorStats(msg.caller)) {
        case #err(e) { return #err(e) }
        case #ok(null) { return #err(#NotAuthorized) }
        case #ok(?st) { if not contractorMatches(r, st) { return #err(#NotAuthorized) } }
      }
    };
    // Re-read after the await: the homeowner may have removed it meanwhile.
    #ok(usageSummaries.get(requestId))
  }

}
