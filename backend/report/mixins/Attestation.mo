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
import AccountDeletionMixin "../mixins/AccountDeletion";
import AdminMixin "../mixins/Admin";
import RiskProfileMixin "../mixins/RiskProfile";
import ScoreCertificateMixin "../mixins/ScoreCertificate";
import Types "../Types";

mixin (
  links : Map.Map<Text, Types.ShareLink>,
  attestations : Map.Map<Text, Types.Attestation>,
  attestPublicKeys : Map.Map<Text, Blob>,
  isAdmin : Principal -> Bool,
  attestPublicKey : Text -> async* Blob,
  readAttestKeyName : () -> Text,
  writeAttestKeyName : Text -> (),
  snapshots : Map.Map<Text, Types.ReportSnapshot>,
  isExpired : Types.ShareLink -> Bool,
  effectiveVisibility : Types.ShareLink -> Types.VisibilityLevel,
  reportScores : Map.Map<Text, Nat>,
  readIsPaused : () -> Bool
) {
  // ─── Attestation API ─────────────────────────────────────────────────────────

  /// The signed statement for a share link, under the same checks as
  /// getReport (active, unexpired, signed-in viewer for #BuyerOnly). Null when
  /// the link can't be viewed or the report was never signed.
  public query (msg) func getReportAttestation(token : Text) : async ?Types.Attestation {
    switch links.get(token) {
      case null { null }
      case ?link {
        if not link.isActive or isExpired(link) { return null };
        if effectiveVisibility(link) == #BuyerOnly and msg.caller.isAnonymous() { return null };
        attestations.get("report:" # link.snapshotId)
      }
    }
  };

  /// The on-chain score stored with a report (same checks as getReport).
  public query (msg) func getReportScore(token : Text) : async ?Nat {
    switch links.get(token) {
      case null { null }
      case ?link {
        if not link.isActive or isExpired(link) { return null };
        if effectiveVisibility(link) == #BuyerOnly and msg.caller.isAnonymous() { return null };
        reportScores.get(link.snapshotId)
      }
    }
  };

  /// The signed statement for a score certificate. Public, like verifyCert.
  public query func getCertAttestation(certId : Text) : async ?Types.Attestation {
    attestations.get("cert:" # certId)
  };

  /// The key this canister signs with now, once it has been fetched (first
  /// signature, or refreshAttestationKey). Published on /verify-record.
  public query func getAttestationKey() : async ?{ keyName : Text; publicKey : Blob } {
    switch attestPublicKeys.get(readAttestKeyName()) {
      case ?publicKey { ?{ keyName = readAttestKeyName(); publicKey } }
      case null { null }
    }
  };

  /// Fetch and cache the current key's public key. Admin only (deploy.sh).
  public shared (msg) func refreshAttestationKey() : async Result.Result<Blob, Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    try { #ok(await* attestPublicKey(readAttestKeyName())) } catch e { #err(#Unavailable(e.message())) }
  };

  /// Select the threshold signing key ("key_1" on mainnet). Admin only.
  /// Existing attestations keep the key they were signed with.
  public shared (msg) func setAttestationKeyName(name : Text) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if name != "key_1" and name != "test_key_1" and name != "dfx_test_key" {
      return #err(#InvalidInput("unknown signing key name"))
    };
    writeAttestKeyName(name);
    #ok(())
  };

  public query func getMetrics() : async Types.Metrics {
    var active = 0;
    var views = 0;
    for l in links.values() {
      if l.isActive and not isExpired(l) { active += 1 };
      views += l.viewCount
    };
    {
      totalReports = snapshots.size();
      totalShareLinks = links.size();
      activeLinks = active;
      totalViews = views;
      isPaused = readIsPaused()
    }
  };

  /// A guide for AI assistants and other integrators to how this canister
  /// behaves: units, auth, what can't be undone, fees (service-discoverability
  /// skill, Layer 3; read through ICP MCP). Text in ./ApiDoc.mo.
  public query func getApiDoc() : async Text { ApiDoc.text() }

}
