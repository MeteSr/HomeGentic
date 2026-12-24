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
import Types "../Types";

mixin (
  fetchProperty : Text -> async { #ok : Types.PropFacts; #missing; #unavailable },
  certs : Map.Map<Text, Types.CertRecord>,
  jsonStr : Text -> Text,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  MAX_CERT_PAYLOAD_CHARS : Nat,
  isAdmin : Principal -> Bool,
  readRiskJobCanisterId : () -> Text,
  readMarketCanisterId : () -> Text,
  levelText : { #Unverified; #PendingReview; #Basic; #Premium } -> Text,
  attest : (Text, Text) -> async* (),
  propertySlotFull : (Map.Map<Text, (Nat, Int)>, Text, Nat) -> Bool,
  consumePropertySlot : (Map.Map<Text, (Nat, Int)>, Text, Nat) -> Bool,
  selfPrincipal : () -> Principal,
  certWindowByProperty : Map.Map<Text, (Nat, Int)>,
  MAX_CERTS_PER_PROPERTY_DAY : Nat
) {
  // ─── Score Certificate API (4.2.1) ───────────────────────────────────────────

  /// Issue an on-chain score certificate.
  ///
  /// H-4/J-2/R2: owner (or admin) only. Everything stored is read on-chain:
  /// property facts and the verification level from the property canister,
  /// verified-job facts from job.getCertificationData, and the score from
  /// market.computePropertyScore (which reads the job canister itself). The
  /// caller's `payload` is ignored apart from the size check — it stays in the
  /// signature for Candid compatibility. Jobs whose contractor signature came
  /// from an unverified contractor profile are excluded by the job canister.
  ///
  /// Stored JSON (v3):
  ///   {"v":3,"propertyId","address","city","state","zipCode",
  ///    "verificationLevel","verifiedJobCount","verifiedKeySystems",
  ///    "meetsStructural","score":<nat>|null,"certified"(score>=88 and
  ///    meetsStructural),"issuedAt"(ms)}
  /// v2 certificates (score only under "selfReported") stay readable as-is.
  public shared (msg) func issueCert(propertyId : Text, payload : Text) : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(propertyId) == 0 or Text.size(propertyId) > 100 { return #err(#InvalidInput("invalid propertyId")) };
    if Text.size(payload) > MAX_CERT_PAYLOAD_CHARS { return #err(#InvalidInput("payload too large")) };
    // CD-13: refuse a property already at today's limit before the three
    // inter-canister calls and raw_rand below. Checked again after them.
    if not isAdmin(msg.caller) and propertySlotFull(certWindowByProperty, propertyId, MAX_CERTS_PER_PROPERTY_DAY) {
      return #err(#InvalidInput("Certificate limit reached for this property; try again tomorrow"))
    };

    let prop = switch (await fetchProperty(propertyId)) {
      case #missing { return #err(if isAdmin(msg.caller) { #NotFound } else { #NotAuthorized }) }
      case #unavailable { return #err(#Unavailable(Canisters.unavailable("property"))) }
      case #ok(p) { p }
    };
    if prop.owner != msg.caller and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    // M-3: like generateReport, only verified homes get a signed certificate.
    // Allow-list the verified levels (reviewing-motoko T1): a level added
    // later stays unsigned until it is listed here.
    switch prop.verificationLevel { case #Basic or #Premium {} case _ { return #err(#UnverifiedProperty) } };

    if Text.size(readRiskJobCanisterId()) == 0 { return #err(#Unavailable("Certificates are unavailable right now. Please try again later.")) };
    if Text.size(readMarketCanisterId()) == 0 { return #err(#Unavailable("Certificates are unavailable right now. Please try again later.")) };
    let jobActor = actor (readRiskJobCanisterId()) : actor {
      getCertificationData : query (Text) -> async {
        verifiedJobCount : Nat;
        verifiedKeySystems : [Text];
        meetsStructural : Bool
      }
    };
    let cert = try { await jobActor.getCertificationData(propertyId) } catch _ {
      return #err(#Unavailable("Could not load job history; try again later"))
    };
    let marketActor = actor (readMarketCanisterId()) : actor {
      computePropertyScore : (Text) -> async ?Nat
    };
    let score : ?Nat = try { await marketActor.computePropertyScore(propertyId) } catch _ {
      return #err(#Unavailable("Could not compute the score; try again later"))
    };

    let certId = Uuid.fromBlob(await Random.blob());
    let now = Time.now();
    // State checks after the awaits (TOCTOU).
    if certs.get(certId) != null { return #err(#InvalidInput("ID collision, retry")) };
    if not isAdmin(msg.caller) and not consumePropertySlot(certWindowByProperty, propertyId, MAX_CERTS_PER_PROPERTY_DAY) {
      return #err(#InvalidInput("Certificate limit reached for this property; try again tomorrow"))
    };

    var systems = "";
    for k in cert.verifiedKeySystems.values() {
      systems #= (if systems == "" { "" } else { "," }) # jsonStr(k)
    };
    let certified = switch score { case ?n { n >= 88 and cert.meetsStructural } case null { false } };
    let json = "{\"v\":3"
      # ",\"propertyId\":" # jsonStr(propertyId)
      # ",\"address\":" # jsonStr(prop.address)
      # ",\"city\":" # jsonStr(prop.city)
      # ",\"state\":" # jsonStr(prop.state)
      # ",\"zipCode\":" # jsonStr(prop.zipCode)
      # ",\"verificationLevel\":" # jsonStr(levelText(prop.verificationLevel))
      # ",\"verifiedJobCount\":" # cert.verifiedJobCount.toText()
      # ",\"verifiedKeySystems\":[" # systems # "]"
      # ",\"meetsStructural\":" # (if cert.meetsStructural { "true" } else { "false" })
      # ",\"score\":" # (switch score { case ?n { n.toText() } case null { "null" } })
      # ",\"certified\":" # (if certified { "true" } else { "false" })
      # ",\"issuedAt\":" # Int.toText(now / 1_000_000)
      # "}";

    let record : Types.CertRecord = {
      id = certId;
      propertyId;
      payload = json;
      issuedAt = now
    };
    certs.add(certId, record);
    await* attest(
      "cert:" # certId,
      "{\"type\":\"homegentic.scoreCertificate\",\"v\":1"
      # ",\"issuer\":" # jsonStr(selfPrincipal().toText())
      # ",\"certId\":" # jsonStr(certId)
      # ",\"certificate\":" # json # "}"
    );
    #ok(certId)
  };

  /// Verify a cert by id. Returns the stored payload (JSON) or null. For v3
  /// certificates every field, including the score, was computed on-chain.
  /// Public query — no authentication required; safe for lenders to call.
  public query func verifyCert(certId : Text) : async ?Text {
    switch certs.get(certId) {
      case null { null }
      case ?r { ?r.payload }
    }
  }

}
