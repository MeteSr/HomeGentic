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
import Types "../Types";

mixin (
  settings : Types.Settings,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  requests : Map.Map<Text, Types.QuoteRequest>,
  managementCanister : actor { vetkd_public_key : Types.VetKdPublicKeyRequest -> async Types.VetKdPublicKeyResponse; vetkd_derive_key : Types.VetKdDeriveKeyRequest -> async Types.VetKdDeriveKeyResponse },
  sealedBidsByRequest : Map.Map<Text, [Text]>,
  IBE_CONTEXT : Blob,
  authorize : (Text, Principal, Principal, Bool) -> async* Result.Result<(), Types.Error>,
  vetkdDeriveCycles : () -> Nat,
  revealsByRequest : Map.Map<Text, (Nat, Int)>,
  revealsByHomeowner : Map.Map<Principal, (Nat, Int)>,
  revealBudget : ThresholdCost.DailyBudget,
  bidIdentity : Text -> Blob,
  sealedBids : Map.Map<Text, Types.SealedBid>,
  REVEAL_DAY_NS : Int,
  MAX_REVEALS_PER_DAY_TOTAL : Nat,
  MAX_REVEALS_PER_REQUEST_PER_DAY : Nat,
  MAX_REVEALS_PER_HOMEOWNER_PER_DAY : Nat
) {
  // ─── vetKeys Public Methods ───────────────────────────────────────────────────

  /// Returns the canister's BLS12-381 IBE public key for the sealed-bid context.
  /// Contractors call this before encrypting bid amounts with @dfinity/vetkeys.
  /// vetkd_public_key requires no cycles.
  public func getIbePublicKey() : async Blob {
    switch ibePublicKeyCache {
      case ?(name, key) { if name == settings.vetkdKeyName { return key } }
      case null {}
    };
    let name = settings.vetkdKeyName;
    let response = await managementCanister.vetkd_public_key({
      canister_id = null;
      context = IBE_CONTEXT;
      key_id = { curve = #bls12_381_g2; name }
    });
    ibePublicKeyCache := ?(name, response.public_key);
    response.public_key
  };

  /// The public key is fixed for a key name and context, so it is fetched once
  /// per key and upgrade instead of one management call per request.
  private transient var ibePublicKeyCache : ?(Text, Blob) = null;

  /// Derive the homeowner's IBE private key (encrypted to their transport public key)
  /// and return it together with all sealed bids for a request.
  ///
  /// Only the request's homeowner may call this; the bid window must have closed.
  /// The frontend decrypts `encryptedKey` using the transport secret key → VetKey,
  /// then decrypts each bid's ciphertext with IbeCiphertext.deserialize().decrypt(vetKey).
  ///
  /// Costs one vetkd_derive_key fee per call (~26B cycles on key_1).
  public shared (msg) func revealBidsEncrypted(
    requestId : Text,
    transportPublicKey : Blob
  ) : async Result.Result<Types.SealedBidReveal, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    // Capture caller before any await — required for vetKeys security.
    let caller = msg.caller;

    switch requests.get(requestId) {
      case null { return #err(#NotFound) }
      case ?req {
        switch (await* authorize(req.propertyId, req.homeowner, caller, true)) { case #err(e) { return #err(e) } case #ok(_) {} };

        // Bid window must be closed before reveal
        switch req.closeAt {
          case ?closeAt {
            if Time.now() < closeAt {
              return #err(#InvalidInput("Bid window has not yet closed"))
            }
          }
          case null {
            return #err(#InvalidInput("This request does not use sealed bids"))
          }
        };

        // CD-17: no bids, nothing to open, so no key (and no fee). The
        // frontend opens no key when there are no bids.
        let bidIds = switch sealedBidsByRequest.get(requestId) {
          case null { [] }
          case ?xs { xs }
        };
        if bidIds.size() == 0 { return #ok({ encryptedKey = ""; bids = [] }) };

        // CD-3: cycles floor, then the per-request and canister-wide caps.
        // Checked after the auth await, so a stranger can't use up a
        // homeowner's reveals; nothing below awaits before the derive.
        if not ThresholdCost.affordable(Cycles.balance(), vetkdDeriveCycles()) {
          return #err(#Unavailable("Revealing bids is unavailable right now. Please try again later."))
        };
        let now = Time.now();
        let nextCount : (Nat, Int) = switch revealsByRequest.get(requestId) {
          case ?(n, start) {
            if now - start < REVEAL_DAY_NS {
              if n >= MAX_REVEALS_PER_REQUEST_PER_DAY {
                return #err(#InvalidInput("You've opened these bids " # n.toText() # " times today. Please try again tomorrow."))
              };
              (n + 1, start)
            } else { (1, now) }
          }
          case null { (1, now) }
        };
        // CD-17: per homeowner (the request's, so a manager's reveals count
        // against the home's account).
        let nextOwnerCount : (Nat, Int) = switch revealsByHomeowner.get(req.homeowner) {
          case ?(n, start) {
            if now - start < REVEAL_DAY_NS {
              if n >= MAX_REVEALS_PER_HOMEOWNER_PER_DAY {
                return #err(#InvalidInput("You've opened bids " # n.toText() # " times today. Please try again tomorrow."))
              };
              (n + 1, start)
            } else { (1, now) }
          }
          case null { (1, now) }
        };
        if not ThresholdCost.take(revealBudget, now, MAX_REVEALS_PER_DAY_TOTAL) {
          return #err(#InvalidInput("Revealing bids is busy today. Please try again tomorrow."))
        };
        revealsByRequest.add(requestId, nextCount);
        revealsByHomeowner.add(req.homeowner, nextOwnerCount);

        // Derive the homeowner's IBE private key encrypted to their transport key.
        // L1: derive for the request's identity, not the caller's principal —
        // the key opens this request's bids only, and works for a delegated
        // manager as well as the homeowner.
        let deriveResponse = await (with cycles = vetkdDeriveCycles()) managementCanister.vetkd_derive_key({
          input = bidIdentity(requestId);
          context = IBE_CONTEXT;
          transport_public_key = transportPublicKey;
          key_id = { curve = #bls12_381_g2; name = settings.vetkdKeyName }
        });

        // Collect all sealed bids for this request (bidIds read above; no
        // bid can arrive after closeAt).
        var bidList : [Types.SealedBid] = [];
        for bidId in bidIds.values() {
          switch sealedBids.get(bidId) {
            case null {}
            case ?b { bidList := bidList.concat([b]) }
          }
        };

        #ok({
          encryptedKey = deriveResponse.encrypted_key;
          bids = bidList
        })
      }
    }
  }

}
