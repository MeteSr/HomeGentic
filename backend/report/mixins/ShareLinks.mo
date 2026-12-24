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
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  linksByProperty : Index.Index,
  links : Map.Map<Text, Types.ShareLink>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  publicReportsOff : Map.Map<Principal, ()>,
  snapshotsByCreator : Index.Index,
  effectiveVisibility : Types.ShareLink -> Types.VisibilityLevel,
  isExpired : Types.ShareLink -> Bool,
  snapshots : Map.Map<Text, Types.ReportSnapshot>,
  isAdmin : Principal -> Bool,
  linksIndexes : [Index.Keyed<Types.ShareLink>],
  auditLog : (Text, ?Principal, Text) -> async (),
  riskProfiles : Map.Map<Text, Types.RiskProfile>
) {
  // ─── Share Link Management ────────────────────────────────────────────────────

  /// Returns true if the property has at least one active, non-expired share link
  /// with Public visibility. Called cross-canister by the listing canister to
  /// populate hasPublicReport in FSBO listings without exposing the full link list.
  public query func hasActivePublicShareLink(propertyId : Text) : async Bool {
    let now = Time.now();
    var found = false;
    for l in Index.records(linksByProperty, propertyId, links) {
      if l.isActive and effectiveVisibility(l) == #Public {
        switch l.expiresAt {
          case null { found := true }
          case ?exp { if now < exp { found := true } }
        }
      }
    };
    found
  };

  public query func findPublicReport(address : Text) : async ?Types.PublicReportMatch {
    if address.size() == 0 or address.size() > 300 { return null };
    let wanted = addressWords(address);
    if wanted.size() == 0 { return null };
    var best : ?(Int, Types.PublicReportMatch) = null;
    for link in links.values() {
      if link.isActive and not isExpired(link) and effectiveVisibility(link) == #Public {
        switch snapshots.get(link.snapshotId) {
          case null {}
          case ?snap {
            if streetMatches(wanted, snap.address, snap.zipCode) {
              let newer = switch best { case null { true } case ?(t, _) { link.createdAt > t } };
              if newer { best := ?(link.createdAt, {
                token = link.token;
                address = snap.address;
                city = snap.city;
                state = snap.state;
                zipCode = snap.zipCode;
                propertyType = snap.propertyType;
                yearBuilt = snap.yearBuilt;
                verificationLevel = snap.verificationLevel
              }) }
            }
          }
        }
      }
    };
    switch best { case null { null } case ?(_, m) { ?m } }
  };

  /// Lowercased words with punctuation dropped: "12 Main St., Apt 4" → ["12","main","st","apt","4"].
  private func addressWords(t : Text) : [Text] {
    var cleaned = "";
    for c in t.toLower().chars() {
      cleaned #= (if c.isAlphabetic() or c.isDigit() { c.toText() } else { " " })
    };
    cleaned.split(#char ' ').filter(func(w : Text) : Bool { w != "" }).toArray()
  };

  private func streetMatches(wanted : [Text], street : Text, zip : Text) : Bool {
    let streetWords = addressWords(street);
    if streetWords.size() == 0 or wanted.size() < streetWords.size() { return false };
    var i = 0;
    while i < streetWords.size() {
      if wanted[i] != streetWords[i] { return false };
      i += 1
    };
    // Any 5-digit word after the street line is taken as a ZIP.
    let zipWords = addressWords(zip);
    while i < wanted.size() {
      let w = wanted[i];
      if w.size() == 5 and w.chars().all(func(c : Char) : Bool { c.isDigit() }) {
        if zipWords.size() > 0 and w != zipWords[0] { return false }
      };
      i += 1
    };
    true
  };

  /// Settings → Privacy: whether anyone with a #Public link can view the
  /// caller's reports without signing in.
  public shared (msg) func setAllowPublicReports(allow : Bool) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    if allow { publicReportsOff.remove(msg.caller) } else { publicReportsOff.add(msg.caller, ()) };
    #ok(())
  };

  public query (msg) func getAllowPublicReports() : async Bool {
    not publicReportsOff.containsKey(msg.caller)
  };

  /// The caller's newest report snapshot for each of `propertyIds` (at most
  /// 100), for homes they generated a report on. A query, so it works in
  /// read-only ("Questions only") assistant sessions and doesn't count as a
  /// view the way getReport does.
  public query (msg) func getMyReports(propertyIds : [Text]) : async [Types.ReportSnapshot] {
    if msg.caller.isAnonymous() { return [] };
    let wanted = Map.empty<Text, ()>();
    for id in propertyIds.sliceToArray(0, Nat.min(propertyIds.size(), 100)).values() { wanted.add(id, ()) };
    let newest = Map.empty<Text, Types.ReportSnapshot>();
    for snap in Index.records(snapshotsByCreator, msg.caller.toText(), snapshots) {
      if wanted.containsKey(snap.propertyId) {
        switch newest.get(snap.propertyId) {
          case ?cur { if snap.generatedAt > cur.generatedAt { newest.add(snap.propertyId, snap) } }
          case null { newest.add(snap.propertyId, snap) }
        }
      }
    };
    newest.values().toArray()
  };

  /// List all share links the caller created for a property.
  public shared (msg) func listShareLinks(propertyId : Text) : async [Types.ShareLink] {
    Iter.toArray(Index.records(linksByProperty, propertyId, links).filter(func(l : Types.ShareLink) : Bool {
      l.createdBy == msg.caller
    }))
  };

  /// Revoke a share link. Only the creator or an admin can do this.
  public shared (msg) func revokeShareLink(token : Text) : async Result.Result<(), Types.Error> {
    switch links.get(token) {
      case null { #err(#NotFound) }
      case ?link {
        if link.createdBy != msg.caller and not isAdmin(msg.caller) {
          return #err(#NotAuthorized)
        };
        let revoked : Types.ShareLink = {
          token = link.token;
          snapshotId = link.snapshotId;
          propertyId = link.propertyId;
          createdBy = link.createdBy;
          expiresAt = link.expiresAt;
          visibility = link.visibility;
          viewCount = link.viewCount;
          isActive = false;
          createdAt = link.createdAt;
          hideAmounts = link.hideAmounts; // preserve ?Bool as-is
          hideContractors = link.hideContractors;
          hidePermits = link.hidePermits;
          hideDescriptions = link.hideDescriptions
        };
        Index.put(links, linksIndexes, token, revoked);
        try { await auditLog("ShareLinkRevoked", ?link.createdBy, "token=" # token # " caller=" # msg.caller.toText()) } catch _ { Debug.print("[report] fire-and-forget call failed") };
        #ok(())
      }
    }
  };

  /// SA-9 (security audit 2026-12-23): the property canister reports that the
  /// home changed hands at `at`. The share links and risk profiles made before
  /// then stop working: the new owner can't see or revoke them, and they show
  /// the home's record as the previous owner chose to. Returns how many ended.
  /// The property canister and admins only.
  public shared (msg) func propertyTransferred(propertyId : Text, at : Int) : async Result.Result<Nat, Types.Error> {
    if msg.caller.toText() != canisterIds.propCanisterId and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let theirs = Index.records(linksByProperty, propertyId, links)
      .filter(func(l : Types.ShareLink) : Bool { l.isActive and l.createdAt <= at }).toArray();
    for l in theirs.values() { Index.put(links, linksIndexes, l.token, { l with isActive = false }) };
    let profiles = riskProfiles.values()
      .filter(func(p : Types.RiskProfile) : Bool { p.propertyId == propertyId and p.generatedAt <= at })
      .map(func(p : Types.RiskProfile) : Text { p.token })
      .toArray();
    for token in profiles.values() { riskProfiles.remove(token) };
    #ok(theirs.size() + profiles.size())
  }

}
