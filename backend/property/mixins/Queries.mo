import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Debug "mo:core/Debug";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Order "mo:core/Order";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Timer "mo:core/Timer";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import Insurance "../Insurance";
import HouseGuide "../HouseGuide";
import Hoa "../Hoa";
import HomeFinance "../HomeFinance";
import FloodZone "../FloodZone";
import Handover "../Handover";
import MoveIn "../MoveIn";
import SystemYears "../SystemYears";
import PropertyTax "../PropertyTax";
import Succession "../Succession";
import Notify "../../shared/Notify";
import Runtime "mo:core/Runtime";
import Oql "../../shared/Oql";
import Dates "../../shared/Dates";
import PropertyOql "../PropertyOql";
import RoomsMixin "../mixins/Rooms";
import TransferMixin "../mixins/Transfer";
import ManagersMixin "../mixins/Managers";
import OqlMixin "../mixins/Oql";
import InsuranceRecordsMixin "../mixins/InsuranceRecords";
import HomeDocsMixin "../mixins/HomeDocs";
import SuccessorMixin "../mixins/Successor";
import MoveInMixin "../mixins/MoveIn";
import RegistrationMixin "../mixins/Registration";
import VerificationMixin "../mixins/Verification";
import Types "../Types";

mixin (
  ownedBy : Principal -> Iter.Iter<Types.Property>,
  isAdmin : Principal -> Bool,
  properties : Map.Map<Text, Types.Property>,
  addressIdx : Map.Map<Text, Text>,
  readAdmins : () -> [Principal],
  isIdentityRelay : Principal -> Bool,
  readIdentityRelayEntries : () -> [Principal],
  writeIdentityRelayEntries : [Principal] -> (),
  auditLog : (Text, ?Principal, Text) -> async (),
  isTrustedCanister : Principal -> Bool,
  viewFor : (Types.Property, Principal) -> Types.Property,
  checkAuthorized : (Text, Principal, Bool) -> Bool,
  claimStart : (Text, Int) -> Int,
  putProperty : Types.Property -> (),
  addressKey : (Text, Text, Text, Text) -> Text,
  SEVEN_DAYS_NS : Int
) {
  // ─── Queries ──────────────────────────────────────────────────────────────

  public query (msg) func getMyProperties() : async [Types.Property] {
    let caller = msg.caller;
    ownedBy(caller).filter(func(p : Types.Property) : Bool { p.isActive }).toArray(

    )
  };

  /// Active properties owned by `owner`.
  /// D-1/H-5: only `owner` themself, an admin or a trusted canister may list
  /// them; anyone else gets []. (This used to be public, which mapped any
  /// principal to their home addresses, legal names and Stripe session IDs.)
  public query (msg) func getPropertiesByOwner(owner : Principal) : async [Types.Property] {
    if msg.caller != owner and not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) { return [] };
    ownedBy(owner).filter(func(p : Types.Property) : Bool { p.isActive }).toArray(

    )
  };

  /// D-1/H-5: the owner, a delegated manager, an admin or a trusted canister
  /// gets the full record; anyone else gets the public view with identity and
  /// verification evidence blanked (see redactProperty).
  public query (msg) func getProperty(id : Text) : async Result.Result<Types.Property, Types.Error> {
    switch properties.get(id) {
      case null { #err(#NotFound) }
      case ?p { #ok(viewFor(p, msg.caller)) }
    }
  };

  /// Returns the verification level of a property as a Text string, or null
  /// if the property does not exist.
  ///
  /// Called cross-canister by the Report canister before issuing share links.
  /// Returns Text rather than VerificationLevel to keep the inter-canister
  /// interface simple and stable as new variants are added.
  public query func getVerificationLevel(id : Text) : async ?Text {
    switch properties.get(id) {
      case null { null }
      case ?p {
        ?(switch p.verificationLevel {
          case #Unverified { "Unverified" }
          case #PendingReview { "PendingReview" }
          case #Basic { "Basic" }
          case #Premium { "Premium" }
        })
      }
    }
  };

  /// Returns the year a property was built, or null if not found.
  /// Called cross-canister by the market canister's computePropertyScore.
  public query func getPropertyYearBuilt(id : Text) : async ?Nat {
    switch properties.get(id) {
      case null { null }
      case ?p { ?p.yearBuilt }
    }
  };

  /// The property's full street address ("12 Elm St, Austin, TX 78701"), or
  /// null if not found. Called by job.createInviteToken so the address on a
  /// contractor's sign link comes from the record, not from what the
  /// homeowner typed. Addresses are already public (claim pages show them).
  public query func getPropertyAddress(id : Text) : async ?Text {
    switch properties.get(id) {
      case null { null }
      case ?p { ?(p.address # ", " # p.city # ", " # p.state # " " # p.zipCode) }
    }
  };

  /// Returns the owner Principal of a property, or null if not found.
  /// Called cross-canister by the Job canister (14.2.1) to verify that
  /// the homeowner stored on a sensor device actually owns the property
  /// before auto-creating a sensor-triggered job.
  public query func getPropertyOwner(id : Text) : async ?Principal {
    switch properties.get(id) {
      case null { null }
      case ?p { ?p.owner }
    }
  };

  /// Properties whose street address matches `search`, for a contractor who
  /// knows the job's address but not the property id (the voice agent's
  /// propose_job tool). Only the property that holds each address (the one in
  /// addressIdx: verified wins, else the newest claim) is a candidate, so a
  /// stale or competing claim never receives the proposal. `search` must start
  /// with the street address; a city or ZIP after it narrows the matches.
  /// Spelling of common street words is ignored ("Street" = "St", "N." = "N").
  /// Addresses are already public (claim pages show them), and an id already
  /// maps to its owner through getPropertyOwner. Anonymous callers get [].
  public query (msg) func findPropertiesByAddress(search : Text) : async [Types.AddressMatch] {
    if msg.caller.isAnonymous() or search.size() > 300 { return [] };
    let q = canonAddress(search);
    if q == "" { return [] };
    let streetHits = List.empty<(Types.Property, Text)>(); // property, text after the street
    for id in addressIdx.values() {
      switch properties.get(id) {
        case ?p {
          let street = canonAddress(p.address);
          if p.isActive and street != "" {
            if q == street { streetHits.add((p, "")) }
            else { switch q.stripStart(#text (street # " ")) {
              case ?rest { streetHits.add((p, rest)) }
              case null {}
            } }
          }
        }
        case null {}
      }
    };
    // Keep the hits whose city or ZIP appears after the street, unless the
    // query names neither (then every street match stays a candidate).
    let narrowed = streetHits.filter(func((p, rest) : (Types.Property, Text)) : Bool {
      if rest == "" { return true };
      let padded = " " # rest # " ";
      let city = canonAddress(p.city);
      let zip = canonAddress(p.zipCode);
      (city != "" and padded.contains(#text (" " # city # " "))) or
      (zip != "" and padded.contains(#text (" " # zip # " ")))
    });
    let hits = if narrowed.isEmpty() {
      // The text after the street named a place no hit is in: no match,
      // unless that text is just a unit ("apt 4"), which records don't hold.
      streetHits.filter(func((_, rest) : (Types.Property, Text)) : Bool { isUnitOnly(rest) })
    } else { narrowed };
    let out = List.empty<Types.AddressMatch>();
    for (p, _) in hits.values() {
      if out.size() < 5 {
        out.add({ id = p.id; owner = p.owner; address = p.address # ", " # p.city # ", " # p.state # " " # p.zipCode })
      }
    };
    out.toArray()
  };

  /// Lowercase, punctuation to spaces, single spaces, and common street
  /// words in their USPS short form, so "12 N. Elm Street" = "12 n elm st".
  private func canonAddress(t : Text) : Text {
    let spaced = t.toLower().map(func(c : Char) : Char { if c.isAlphabetic() or c.isDigit() { c } else { ' ' } });
    let words = spaced.split(#predicate(Char.isWhitespace)).filter(func(w : Text) : Bool { w != "" }).map(shortStreetWord);
    words.join(" ")
  };

  private func shortStreetWord(w : Text) : Text {
    switch w {
      case "street" { "st" } case "avenue" { "ave" } case "av" { "ave" }
      case "road" { "rd" } case "drive" { "dr" } case "lane" { "ln" }
      case "boulevard" { "blvd" } case "court" { "ct" } case "place" { "pl" }
      case "circle" { "cir" } case "terrace" { "ter" } case "parkway" { "pkwy" }
      case "highway" { "hwy" } case "trail" { "trl" } case "square" { "sq" }
      case "north" { "n" } case "south" { "s" } case "east" { "e" }
      case "west" { "w" } case "northeast" { "ne" } case "northwest" { "nw" }
      case "southeast" { "se" } case "southwest" { "sw" } case "apartment" { "apt" }
      case "suite" { "ste" } case "unit" { "unit" }
      case _ { w }
    }
  };

  /// True when `rest` is only a unit designator such as "apt 4" or "unit 2b".
  private func isUnitOnly(rest : Text) : Bool {
    let words = rest.split(#char ' ').toArray();
    words.size() == 2 and (words[0] == "apt" or words[0] == "ste" or words[0] == "unit")
  };

  /// Returns all properties currently awaiting admin verification review.
  /// H-12: Admin-only — these records contain legal names, Stripe session IDs,
  /// and document hashes that must not be exposed to arbitrary callers.
  public shared (msg) func getPendingVerifications() : async Result.Result<[Types.Property], Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let pending = Iter.toArray(
      properties.values().filter(func(p : Types.Property) : Bool {
        p.verificationLevel == #PendingReview and p.isActive
      })
    );
    #ok(pending)
  };

  /// Returns true if the given principal is an admin.
  public query func isAdminPrincipal(p : Principal) : async Bool {
    Admin.contains(readAdmins(), p)
  };

  /// Returns the aggregated verification status for the v2 verify flow.
  /// Only the property owner or an authorised manager may call this.
  public query (msg) func getVerifyStatus(
    propertyId : Text
  ) : async Result.Result<Types.VerifyStatus, Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?p {
        if not checkAuthorized(propertyId, msg.caller, false) { return #err(#NotAuthorized) };
        #ok({
          propertyId = p.id;
          address = p.address;
          city = p.city;
          state = p.state;
          verificationLevel = p.verificationLevel;
          claimStartedAt = p.createdAt;
          // The window addressConflict actually enforces: 7 days from when
          // the address's unverified claims began.
          claimWindowEndsAt = claimStart(addressKey(p.address, p.city, p.state, p.zipCode), p.createdAt) + SEVEN_DAYS_NS;
          identityVerified = switch p.identityVerified { case ?v { v } case null { false } };
          identityVerifiedAt = p.identityVerifiedAt;
          identitySessionId = p.identitySessionId;
          nameOnId = p.nameOnId;
          verificationDocHash = p.verificationDocHash;
          verificationMethod = p.verificationMethod;
          nameOnDocument = p.nameOnDocument;
          contestedWithId = p.contestedWithId;
          conflictWindowEndsAt = p.conflictWindowEndsAt
        })
      }
    }
  };

  /// Called by the backend webhook handler after Stripe Identity confirms verification.
  /// Admin or trusted canister only.
  public shared (msg) func markIdentityCleared(
    propertyId : Text,
    sessionId : Text,
    name : Text
  ) : async Result.Result<Types.Property, Types.Error> {
    if not isAdmin(msg.caller) and not isTrustedCanister(msg.caller) { return #err(#NotAuthorized) };
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?existing {
        let now = Time.now();
        let updated : Types.Property = {
          existing with
          identityVerified = ?true;
          identityVerifiedAt = ?now;
          identitySessionId = ?sessionId;
          nameOnId = ?name;
          updatedAt = now
        };
        putProperty(updated);
        #ok(updated)
      }
    }
  };

  /// Stripe Identity webhook path. The Worker (an identity relay) passes the
  /// principal Stripe's verification session was created for; the result is
  /// recorded only if that principal still owns the property, so a relay can
  /// never clear identity on someone else's claim.
  public shared (msg) func relayMarkIdentityCleared(
    propertyId : Text,
    owner : Principal,
    sessionId : Text,
    name : Text
  ) : async Result.Result<(), Types.Error> {
    if not isIdentityRelay(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if not sessionId.startsWith(#text "vs_") or sessionId.size() > 255 { return #err(#InvalidInput("invalid verification session id")) };
    if name.size() > 200 { return #err(#InvalidInput("name too long")) };
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?existing {
        if existing.owner != owner { return #err(#NotAuthorized) };
        let now = Time.now();
        putProperty({
          existing with
          identityVerified = ?true;
          identityVerifiedAt = ?now;
          identitySessionId = ?sessionId;
          nameOnId = ?name;
          updatedAt = now
        });
        #ok(())
      }
    }
  };

  public shared (msg) func addIdentityRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if p.isAnonymous() { return #err(#InvalidInput("anonymous principal")) };
    writeIdentityRelayEntries(Admin.add(readIdentityRelayEntries(), p));
    try { await auditLog("IdentityRelayAdded", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func removeIdentityRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIdentityRelayEntries(Admin.remove(readIdentityRelayEntries(), p));
    try { await auditLog("IdentityRelayRemoved", ?p, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    #ok(())
  };

  public query (msg) func listIdentityRelays() : async [Principal] {
    if not isAdmin(msg.caller) { return [] };
    readIdentityRelayEntries()
  }

}
