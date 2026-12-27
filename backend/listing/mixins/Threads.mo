import Array "mo:core/Array";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Debug "mo:core/Debug";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Random "mo:core/Random";
import Index "../../shared/Index";
import Notify "../../shared/Notify";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import BidRequestsMixin "../mixins/BidRequests";
import PhotoReviewMixin "../mixins/PhotoReview";
import ProposalsMixin "../mixins/Proposals";
import AwardMixin "../mixins/Award";
import Types "../Types";

mixin (
  requests : Map.Map<Text, Types.ListingBidRequest>,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  proposals : Map.Map<Text, Types.ListingProposal>,
  scrubText : Text -> (Text, [Text]),
  threads : Map.Map<Text, [Types.Message]>,
  nextMessageId : () -> Text,
  MAX_THREAD_MESSAGES : Nat
) {
  // ─── Anonymous message thread (H4) — scrub before persistence, always ──────
  // A thread is between the seller and one bidding agent. Admins neither read
  // nor post (PT-1, security review 2026-12-27): sellers and agents talk terms
  // here, and the people who run HomeGentic may also bid.

  private func isSellerOf(requestId : Text, caller : Principal) : Bool {
    switch requests.get(requestId) {
      case null { false }
      case ?req { req.homeowner == caller }
    }
  };

  public shared (msg) func postMessage(proposalId : Text, rawBody : Text, authorRole : Types.MessageRole) : async Result.Result<Types.Message, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if Text.size(rawBody) == 0 { return #err(#InvalidInput("message cannot be empty")) };
    if Text.size(rawBody) > 2000 { return #err(#InvalidInput("message exceeds 2000 characters")) };
    switch proposals.get(proposalId) {
      case null { #err(#NotFound) }
      case ?p {
        let authorized = switch authorRole {
          case #agent { p.agentId == msg.caller }
          case #seller { isSellerOf(p.requestId, msg.caller) }
        };
        if not authorized { return #err(#NotAuthorized) };

        let (scrubbed, redactions) = scrubText(rawBody);
        let m : Types.Message = {
          id = nextMessageId();
          proposalId;
          authorRole;
          scrubbedBody = scrubbed;
          redactions;
          sentAt = Time.now()
        };
        let existing = switch threads.get(proposalId) { case null { [] } case ?ms { ms } };
        if existing.size() >= MAX_THREAD_MESSAGES { return #err(#InvalidInput("thread message limit reached")) };
        threads.add(proposalId, existing.concat([m]));
        #ok(m)
      }
    }
  };

  public query (msg) func getThread(proposalId : Text) : async Result.Result<[Types.Message], Types.Error> {
    switch proposals.get(proposalId) {
      case null { #err(#NotFound) }
      case ?p {
        let authorized = p.agentId == msg.caller or isSellerOf(p.requestId, msg.caller);
        if not authorized { return #err(#NotAuthorized) };
        #ok(switch threads.get(proposalId) { case null { [] } case ?ms { ms } })
      }
    }
  }

}
