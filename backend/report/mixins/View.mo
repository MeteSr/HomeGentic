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
import Types "../Types";

mixin (
  links : Map.Map<Text, Types.ShareLink>,
  effectiveVisibility : Types.ShareLink -> Types.VisibilityLevel,
  isExpired : Types.ShareLink -> Bool,
  billsSummaries : Map.Map<Text, Types.BillsSummary>,
  closeoutSummaries : Map.Map<Text, Types.CloseoutSummary>,
  snapshots : Map.Map<Text, Types.ReportSnapshot>,
  linksIndexes : [Index.Keyed<Types.ShareLink>],
  applyDisclosure : (Types.ReportSnapshot, Types.ShareLink) -> Types.ReportSnapshot
) {
  // ─── Core: View Report ────────────────────────────────────────────────────────

  /// Fetch the report snapshot for a share token.
  /// Increments view count; returns error if expired or revoked.
  /// L-1: #BuyerOnly links require a signed-in (non-anonymous) caller. There
  /// is no buyer allow-list yet, so this is "authenticated viewers only".
  public shared (msg) func getReport(token : Text) : async Result.Result<(Types.ShareLink, Types.ReportSnapshot), Types.Error> {
    switch links.get(token) {
      case null { #err(#NotFound) }
      case ?link {
        if not link.isActive { return #err(#Revoked) };
        if isExpired(link) { return #err(#Expired) };
        let visibility = effectiveVisibility(link);
        if visibility == #BuyerOnly and msg.caller.isAnonymous() { return #err(#NotAuthorized) };

        switch snapshots.get(link.snapshotId) {
          case null { #err(#NotFound) }
          case ?snap {
            // Increment view count
            let updated : Types.ShareLink = {
              token = link.token;
              snapshotId = link.snapshotId;
              propertyId = link.propertyId;
              createdBy = link.createdBy;
              expiresAt = link.expiresAt;
              visibility = link.visibility;
              viewCount = link.viewCount + 1;
              isActive = link.isActive;
              createdAt = link.createdAt;
              hideAmounts = link.hideAmounts; // preserve ?Bool as-is
              hideContractors = link.hideContractors;
              hidePermits = link.hidePermits;
              hideDescriptions = link.hideDescriptions
            };
            Index.put(links, linksIndexes, token, updated);
            // 14.2.3 — enforce disclosure flags on-chain before returning
            #ok(({ updated with visibility }, applyDisclosure(snap, updated)))
          }
        }
      }
    }
  };

  /// The cost summary attached to a report, if the owner included one. Same
  /// link checks as getReport; withheld when the link hides amounts.
  public query (msg) func getBillsSummary(token : Text) : async ?Types.BillsSummary {
    switch links.get(token) {
      case null { null }
      case ?link {
        if not link.isActive or isExpired(link) { return null };
        if effectiveVisibility(link) == #BuyerOnly and msg.caller.isAnonymous() { return null };
        if link.hideAmounts == ?true { return null };
        billsSummaries.get(link.snapshotId)
      }
    }
  };

  /// #716: the close-out summary of a report (permit counts by status, and
  /// larger contractor jobs with a final lien waiver on file), under the same
  /// rules as getReport. Permit counts are left out on a link that hides
  /// permits. Null for reports made before #716.
  public query (msg) func getReportCloseout(token : Text) : async ?Types.CloseoutView {
    switch links.get(token) {
      case null { null }
      case ?link {
        if not link.isActive or isExpired(link) { return null };
        if effectiveVisibility(link) == #BuyerOnly and msg.caller.isAnonymous() { return null };
        switch closeoutSummaries.get(link.snapshotId) {
          case null { null }
          case ?c { ?{
            permits = if link.hidePermits == ?true { null } else { ?c.permits };
            largeJobs = c.largeJobs;
            largeJobsWithWaiver = c.largeJobsWithWaiver;
            thresholdCents = c.thresholdCents
          } }
        }
      }
    }
  }

}
