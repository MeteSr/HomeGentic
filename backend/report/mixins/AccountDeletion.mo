import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Cycles "mo:core/Cycles";
import Debug "mo:core/Debug";
import Error "mo:core/Error";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import ServiceTypes "../../shared/ServiceType";
import ServiceSubtypes "../../shared/ServiceSubtype";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import ThresholdCost "../../shared/ThresholdCost";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import GenerateMixin "../mixins/Generate";
import ViewMixin "../mixins/View";
import ShareLinksMixin "../mixins/ShareLinks";
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  snapshotsByCreator : Index.Index,
  linksByCreator : Index.Index,
  linksBySnapshot : Index.Index,
  links : Map.Map<Text, Types.ShareLink>,
  snapshots : Map.Map<Text, Types.ReportSnapshot>,
  billsSummaries : Map.Map<Text, Types.BillsSummary>,
  closeoutSummaries : Map.Map<Text, Types.CloseoutSummary>,
  reportScores : Map.Map<Text, Nat>,
  attestations : Map.Map<Text, Types.Attestation>,
  publicReportsOff : Map.Map<Principal, ()>,
  linksIndexes : [Index.Keyed<Types.ShareLink>]
) {
  // ─── Account Deletion ─────────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller.
  /// Returns how many records were removed.
  ///
  /// Deletes every snapshot the caller generated and every share link the
  /// caller created, plus any link pointing at a deleted snapshot (so shared
  /// URLs stop resolving) and the bills summaries keyed by those snapshots.
  /// Certificates and risk profiles are keyed by property and record no
  /// issuer, so they are not attributable to a caller and are kept.
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    let caller = msg.caller;

    // CD-6: by index, not a scan of every snapshot and link.
    let snapIds = Index.ids(snapshotsByCreator, caller.toText()).toArray();
    let tokenSet = Map.empty<Text, ()>();
    for t in Index.ids(linksByCreator, caller.toText()) { tokenSet.add(t, ()) };
    for id in snapIds.values() {
      for t in Index.ids(linksBySnapshot, id) { tokenSet.add(t, ()) }
    };
    let linkTokens = tokenSet.keys().toArray();

    var removed = 0;
    for t in linkTokens.values() {
      Index.delete(links, linksIndexes, t);
      removed += 1
    };
    for id in snapIds.values() {
      snapshots.remove(id);
      Index.remove(snapshotsByCreator, caller.toText(), id);
      billsSummaries.remove(id);
      closeoutSummaries.remove(id);
      reportScores.remove(id);
      attestations.remove("report:" # id);
      removed += 1
    };
    if publicReportsOff.containsKey(caller) { publicReportsOff.remove(caller); removed += 1 };
    #ok(removed)
  }

}
