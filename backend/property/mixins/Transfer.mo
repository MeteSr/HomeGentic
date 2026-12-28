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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  properties : Map.Map<Text, Types.Property>,
  tokenIndex : Map.Map<Text, Text>,
  pendingTransfers : Map.Map<Text, Types.PendingTransfer>,
  transfers : Map.Map<Nat, Types.TransferRecord>,
  blobToHex : Blob -> Text,
  NINETY_DAYS_NS : Int,
  moveRecord : (Types.Property, Principal, Text, Int, Bool) -> Types.Property,
  isAdmin : Principal -> Bool,
  redactProperty : Types.Property -> Types.Property,
  hasFullControl : (Text, Principal) -> Bool,
  settleOwed : <system>?Text -> async* (),
  isTrustedCanister : Principal -> Bool,
  transfersByProperty : Index.Index
) {
  // ─── Ownership Transfer (Option B — bearer-token link) ───────────────────
  //
  //  Flow:
  //   1. Seller calls initiateTransfer(propertyId).
  //      Returns a PendingTransfer containing a unique token.
  //      Seller embeds the token in a URL: /transfer/claim/<token>
  //   2. Buyer opens the URL (no prior HomeGentic account required to preview).
  //      Buyer calls claimTransfer(token) after signing in.
  //      Ownership is transferred on-chain; transfer is recorded in history.
  //   3. Seller (or admin) can call cancelTransfer(propertyId) at any time
  //      before the token is claimed.
  //
  //  Tokens expire after NINETY_DAYS_NS from creation.

  /// Step 1: seller generates a bearer token for this property.
  /// Overwrites any existing pending transfer (idempotent for re-sharing).
  public shared (msg) func initiateTransfer(
    propertyId : Text
  ) : async Result.Result<Types.PendingTransfer, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };

    // Fetch randomness before any state read/write so everything from the
    // ownership check through the map writes below executes as one atomic
    // step with no reentrancy window — awaiting *between* the check and the
    // write would let two concurrent calls both pass the check first.
    let randBytes = await Random.blob();

    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };

        let now = Time.now();
        // Cryptographically random, unguessable bearer token. This used to be
        // derived from the timestamp plus a shared counter, which is
        // predictable enough to brute-force — possession of this token is
        // sole authorization for the transfer (see claimTransfer below), so
        // it must not be guessable.
        let token : Text = blobToHex(randBytes);

        // Remove previous token from secondary index if one existed
        switch pendingTransfers.get(propertyId) {
          case ?old { tokenIndex.remove(old.token) }
          case null {}
        };

        let pending : Types.PendingTransfer = {
          propertyId;
          from = msg.caller;
          token;
          initiatedAt = now;
          expiresAt = now + NINETY_DAYS_NS
        };
        pendingTransfers.add(propertyId, pending);
        tokenIndex.add(token, propertyId);
        #ok(pending)
      }
    }
  };

  /// Step 2: any authenticated principal with the token claims the property.
  /// The token acts as a bearer credential — possession equals authorization.
  public shared (msg) func claimTransfer(
    token : Text
  ) : async Result.Result<Types.Property, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };

    switch tokenIndex.get(token) {
      case null { #err(#NotFound) }
      case ?propertyId {
        switch pendingTransfers.get(propertyId) {
          case null { #err(#NotFound) }
          case ?pending {
            if pending.token != token { return #err(#NotFound) };

            if Time.now() > pending.expiresAt {
              // Expired — clean up and surface a clear error
              pendingTransfers.remove(propertyId);
              tokenIndex.remove(token);
              return #err(#InvalidInput("Transfer link has expired. Ask the seller to generate a new one."))
            };

            if pending.from == msg.caller {
              return #err(#InvalidInput("Cannot claim your own property transfer."))
            };

            switch properties.get(propertyId) {
              case null { #err(#NotFound) }
              case ?prop {
                let updated = moveRecord(prop, msg.caller, "", Time.now(), true);
                await* settleOwed<system>(?propertyId);
                #ok(updated)
              }
            }
          }
        }
      }
    }
  };

  /// Seller (or admin) cancels a pending transfer and invalidates the token.
  public shared (msg) func cancelTransfer(
    propertyId : Text
  ) : async Result.Result<(), Types.Error> {
    switch pendingTransfers.get(propertyId) {
      case null { #err(#NotFound) }
      case ?pending {
        if pending.from != msg.caller and not isAdmin(msg.caller) {
          return #err(#NotAuthorized)
        };
        tokenIndex.remove(pending.token);
        pendingTransfers.remove(propertyId);
        #ok(())
      }
    }
  };

  /// Returns the pending transfer for a property, if any.
  /// C-1: the record carries the bearer claim token, so only the current
  /// owner (who created it) or an admin may read it; everyone else gets null.
  public query (msg) func getPendingTransfer(propertyId : Text) : async ?Types.PendingTransfer {
    switch properties.get(propertyId) {
      case null { null }
      case ?prop {
        if prop.owner != msg.caller and not isAdmin(msg.caller) { return null };
        pendingTransfers.get(propertyId)
      }
    }
  };

  /// Looks up a pending transfer by its bearer token.
  /// Used by the claim page to display property details before the buyer logs in.
  public query func getPendingTransferByToken(token : Text) : async ?Types.PendingTransfer {
    switch tokenIndex.get(token) {
      case null { null }
      case ?propertyId { pendingTransfers.get(propertyId) }
    }
  };

  /// The property behind a live transfer link, for the claim page. The token
  /// is the credential: the buyer sees the street address of the home they
  /// are about to accept, with identity/verification evidence blanked.
  /// Returns null for an unknown or expired token.
  public query func getPropertyByTransferToken(token : Text) : async ?Types.Property {
    switch tokenIndex.get(token) {
      case null { null }
      case ?propertyId {
        switch pendingTransfers.get(propertyId) {
          case null { null }
          case ?pt {
            if pt.token != token or Time.now() > pt.expiresAt { return null };
            switch properties.get(propertyId) {
              case null { null }
              case ?p { ?redactProperty(p) }
            }
          }
        }
      }
    }
  };

  /// A property's ownership history, sorted by timestamp ascending (oldest
  /// first). For the current owner and co-owners, admins and canisters
  /// (X-6, security review 2026-11-11); empty for anyone else.
  public query (msg) func getOwnershipHistory(propertyId : Text) : async [Types.TransferRecord] {
    if not (hasFullControl(propertyId, msg.caller) or isAdmin(msg.caller) or isTrustedCanister(msg.caller) or msg.caller.isCanister()) { return [] };
    let filtered = Iter.toArray(
      Index.ids(transfersByProperty, propertyId).filterMap(func(k : Text) : ?Types.TransferRecord {
        switch Nat.fromText(k) { case ?n { transfers.get(n) } case null { null } }
      })
    );
    // Sort ascending by timestamp
    filtered.sort(func(a, b) {
      if a.timestamp < b.timestamp { #less }
      else if a.timestamp > b.timestamp { #greater }
      else { #equal }
    })
  }

}
