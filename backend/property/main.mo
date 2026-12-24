/**
 * HomeGentic Property Canister
 *
 * Handles property registration, ownership verification, and tier-based limits.
 *
 * ── Verification lifecycle ─────────────────────────────────────────────────
 *
 *  #Unverified  ──► submitVerification()  ──► #PendingReview
 *                                                   │
 *                              admin verifyProperty()▼
 *                              ┌─────── #Basic  (utility bill)
 *                              └─────── #Premium (deed / tax record)
 *                              (rejected → back to #Unverified)
 *
 * ── Duplicate-address safeguard ───────────────────────────────────────────
 *
 *  When two users claim the same address:
 *   • First registrant gets a 7-day window to reach #Basic or #Premium.
 *   • If they verify in time  → second registration is rejected outright.
 *   • If 7 days pass without verification → anyone may register the address
 *     (no new exclusive window) and race to verify first.
 *   • Whoever verifies first becomes the canonical owner; the other is flagged.
 *
 * ── Value gates (enforced by Report canister) ─────────────────────────────
 *
 *  getVerificationLevel() is a query called cross-canister by the Report
 *  canister before issuing any share link.  Unverified and PendingReview
 *  properties cannot produce shareable reports.
 */

import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Timer "mo:core/Timer";
import Index "../shared/Index";
import Uuid "../shared/Uuid";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Insurance "Insurance";
import HouseGuide "HouseGuide";
import Hoa "Hoa";
import HomeFinance "HomeFinance";
import FloodZone "FloodZone";
import Handover "Handover";
import MoveIn "MoveIn";
import SystemYears "SystemYears";
import PropertyTax "PropertyTax";
import Succession "Succession";
import Notify "../shared/Notify";
import Dates "../shared/Dates";
import Types "Types";
import RoomsMixin "mixins/Rooms";
import TransferMixin "mixins/Transfer";
import ManagersMixin "mixins/Managers";
import OqlMixin "mixins/Oql";
import InsuranceRecordsMixin "mixins/InsuranceRecords";
import HomeDocsMixin "mixins/HomeDocs";
import SuccessorMixin "mixins/Successor";
import MoveInMixin "mixins/MoveIn";
import RegistrationMixin "mixins/Registration";
import VerificationMixin "mixins/Verification";
import QueriesMixin "mixins/Queries";
import AdminMixin "mixins/Admin";
import AccountDeletionMixin "mixins/AccountDeletion";
import BulkImportMixin "mixins/BulkImport";

actor Property {

  // ─── Constants ────────────────────────────────────────────────────────────

  /// Nanoseconds in 7 days — the conflict resolution window.
  private transient let SEVEN_DAYS_NS : Int = 7 * 24 * 3600 * 1_000_000_000;
  /// Nanoseconds in 90 days — the property transfer link expiry window.
  private transient let NINETY_DAYS_NS : Int = 90 * 24 * 3600 * 1_000_000_000;

  /// M-5: storage caps for caller-supplied collections.
  private transient let MAX_ROOMS_PER_PROPERTY : Nat = 100;
  private transient let MAX_FIXTURES_PER_ROOM : Nat = 100;
  private transient let MAX_NOTIFS_PER_PROPERTY : Nat = 200;
  private transient let MAX_APPROVALS_PER_PROPERTY : Nat = 200;
  private transient let MAX_DESCRIPTION_CHARS : Nat = 1000;

  // ─── Types ────────────────────────────────────────────────────────────────

  public type PropertyType = Types.PropertyType;

  public type VerificationLevel = Types.VerificationLevel;

  public type SubscriptionTier = Types.SubscriptionTier;

  public type Property = Types.Property;

  public type PulseProperty = Types.PulseProperty;

  public type HurricaneDeductible = Types.HurricaneDeductible;

  public type InsurancePolicyInput = Types.InsurancePolicyInput;

  public type InsurancePolicy = Types.InsurancePolicy;

  public type PulseInsurance = Types.PulseInsurance;

  public type PulseAppliance = Types.PulseAppliance;

  public type ClaimStatus = Types.ClaimStatus;
  public type ClaimInput = Types.ClaimInput;
  public type ClaimLogEntry = Types.ClaimLogEntry;
  public type InsuranceClaim = Types.InsuranceClaim;
  public type InventoryItemInput = Types.InventoryItemInput;
  public type InventoryItem = Types.InventoryItem;
  public type GuideContact = Types.GuideContact;
  public type HouseGuideInput = Types.HouseGuideInput;
  public type HouseGuideRecord = Types.HouseGuideRecord;
  public type HouseGuideLink = Types.HouseGuideLink;
  public type SharedHouseGuide = Types.SharedHouseGuide;
  public type ReviewStatus = Types.ReviewStatus;
  public type ReviewInput = Types.ReviewInput;
  public type ArchitecturalReview = Types.ArchitecturalReview;
  public type AssessmentInput = Types.AssessmentInput;
  public type SpecialAssessment = Types.SpecialAssessment;
  public type CondoRecordInput = Types.CondoRecordInput;
  public type CondoRecord = Types.CondoRecord;
  public type HomeWarrantyPlanInput = Types.HomeWarrantyPlanInput;
  public type HomeWarrantyPlan = Types.HomeWarrantyPlan;
  public type WarrantyClaimOutcome = Types.WarrantyClaimOutcome;
  public type HomeWarrantyClaimInput = Types.HomeWarrantyClaimInput;
  public type HomeWarrantyClaim = Types.HomeWarrantyClaim;
  public type MortgageLoanInput = Types.MortgageLoanInput;
  public type MortgageLoan = Types.MortgageLoan;
  public type PulseHomeFinance = Types.PulseHomeFinance;
  public type FloodZoneStatus = Types.FloodZoneStatus;
  public type FloodZoneInput = Types.FloodZoneInput;
  public type FloodZoneRecord = Types.FloodZoneRecord;
  public type FloodTarget = Types.FloodTarget;
  public type MoveInTaskUrgency = Types.MoveInTaskUrgency;
  public type TaxExemption = Types.TaxExemption;
  public type PropertyTaxYearInput = Types.PropertyTaxYearInput;
  public type PropertyTaxYear = Types.PropertyTaxYear;
  public type PulsePropertyTax = Types.PulsePropertyTax;
  public type MoveInTaskInput = Types.MoveInTaskInput;
  public type MoveInTask = Types.MoveInTask;
  public type MoveInPlan = Types.MoveInPlan;
  public type SystemYear = Types.SystemYear;
  public type PulseSetup = Types.PulseSetup;
  public type SuccessorInput = Types.SuccessorInput;
  public type Successor = Types.Successor;
  public type SuccessionProofKind = Types.SuccessionProofKind;
  public type SuccessionClaimInput = Types.SuccessionClaimInput;
  public type SuccessionClaimStatus = Types.SuccessionClaimStatus;
  public type SuccessionClaim = Types.SuccessionClaim;
  public type SuccessionProof = Types.SuccessionProof;
  public type SuccessionInvite = Types.SuccessionInvite;
  public type SuccessionReview = Types.SuccessionReview;
  public type SuccessionNotice = Types.SuccessionNotice;

  public type RegisterPropertyArgs = Types.RegisterPropertyArgs;

  public type Metrics = Types.Metrics;

  public type VerifyStatus = Types.VerifyStatus;

  public type BulkImportError = Types.BulkImportError;

  public type BulkImportResult = Types.BulkImportResult;

  public type Error = Types.Error;

  // ─── Delegated Management Types ──────────────────────────────────────────

  public type ManagerRole = Types.ManagerRole;

  public type AccessRole = Types.AccessRole;

  public type PropertyManager = Types.PropertyManager;

  public type ManagerInvite = Types.ManagerInvite;

  public type OwnerNotification = Types.OwnerNotification;

  public type ApprovalStatus = Types.ApprovalStatus;

  public type PendingApprovalRequest = Types.PendingApprovalRequest;

  // ─── Ownership History Types ──────────────────────────────────────────────

  public type TransferRecord = Types.TransferRecord;

  public type PendingTransfer = Types.PendingTransfer;

  // ─── Room / Fixture types (merged from room canister) ────────────────────

  public type Fixture = Types.Fixture;

  public type RoomRecord = Types.RoomRecord;

  public type CreateRoomArgs = Types.CreateRoomArgs;

  public type UpdateRoomArgs = Types.UpdateRoomArgs;

  public type AddFixtureArgs = Types.AddFixtureArgs;

  public type RoomMetrics = Types.RoomMetrics;

  // ─── Stable State ─────────────────────────────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  private var admins : [Principal];
  private var adminInitialized : Bool;
  private var trustedCanisterEntries : [Principal];
  /// The voice Worker's principal: may only record Stripe Identity results
  /// (relayMarkIdentityCleared), for the property owner Stripe verified.
  private var identityRelayEntries : [Principal];
  /// The notification relay's principal: may read the minimal property
  /// summaries the weekly Home Pulse email needs (getPulseProperties).
  private var notifierEntries : [Principal];
  /// H-20: Bootstrap nonce — must be set via setBootstrapNonce() before the
  /// first addAdmin() call. Consumed on first successful use.
  private var bootstrapNonce : ?Text;
  private var auditCanisterId : ?Principal;
  /// Payment canister ID — set post-deploy via setPaymentCanisterId().
  /// When set, registerProperty() cross-calls getTierForPrincipal(); without it every
  /// caller is treated as #Free (fail closed).
  private var payCanisterId : Text;
  /// Job canister ID — set post-deploy via setJobCanisterId(). Used by
  /// getJobPropertyAddresses() to confirm the caller is a party to a job
  /// before revealing that job's street address. Unset = fail closed.
  private var jobCanisterId : ?Principal;
  /// Listing canister ID — set post-deploy via setListingCanisterId(). A
  /// claimed transfer tells it to take the seller's FSBO listing down (M-6).
  private var listingCanisterId : Text;
  /// S-6 (security audit 2026-11-30): told of each sale, so the seller stops
  /// reading the home's quote requests, visits and payments. Set with
  /// setQuoteCanisterId (and re-read from PUBLIC_CANISTER_ID:quote).
  private var quoteCanisterId : Text;
  /// Photo canister ID (setPhotoCanisterId / PUBLIC_CANISTER_ID:photo). M-1
  /// (security audit 2026-11-10): a hand-over tells it to keep the previous
  /// household's personal papers private to them (photo.propertyTransferred).
  /// A succession doesn't: the heir inherits them.
  private var photoCanisterId : Text;
  /// Told when a home changes hands (security audit 2026-12-23): bills drops
  /// the seller's recurring costs (SA-3), report ends the previous owner's
  /// links (SA-9). setBillsCanisterId, setReportCanisterId and
  /// PUBLIC_CANISTER_ID:bills / :report.
  private var billsCanisterId : Text;
  private var reportCanisterId : Text;

  private var transferCounter : Nat;

  // Room state
  private var roomCounter : Nat;
  private var fixtureCounter : Nat;

  // ─── Stable State ────────────────────────────────────────────────────────

  private let errsByMethod : Map.Map<Text, Nat>;

  private func countError(method : Text) {
    let prev = errsByMethod.get(method).get(0);
    errsByMethod.add(method, prev + 1)
  };

  private let properties : Map.Map<Text, Property>;
  /// Address key → property ID.
  private let addressIdx : Map.Map<Text, Text>;
  /// M-8: address key → when the current run of unverified claims on that
  /// address began. The 7-day exclusive window is measured from here, so a
  /// lapsed unverified claim can't be renewed by re-registering from a fresh
  /// principal. Absent for addresses claimed before this field existed
  /// (falls back to the indexed property's createdAt).
  private let addressClaimSince : Map.Map<Text, Int>;
  /// Transfer history keyed by transferCounter (Nat).
  private let transfers : Map.Map<Nat, TransferRecord>;
  private let pendingTransfers : Map.Map<Text, PendingTransfer>;
  /// token (Text) → propertyId (Text) — secondary index for O(1) claim lookup.
  private let tokenIndex : Map.Map<Text, Text>;
  private let rooms : Map.Map<Text, RoomRecord>;
  /// #711: propertyId → the home's insurance policy (setInsurancePolicy). A
  /// side map, since a new field on Property (stored in a Map) is not
  /// stable-compatible. Dropped when the home changes hands (claimTransfer)
  /// or its owner deletes their data.
  private let insurancePolicies : Map.Map<Text, InsurancePolicy>;

  // Secondary indexes (transient, rebuilt on every upgrade). Writes to
  // `properties` / `rooms` go through putProperty / putRoom / Index.delete.
  private transient let propertiesByOwner = Index.empty();
  private transient let propertyIndexes : [Index.Keyed<Property>] = Index.indexed(properties, [
    (propertiesByOwner, func(p : Property) : ?Text { ?p.owner.toText() }),
  ]);
  private transient let roomsByProperty = Index.empty();
  private transient let roomIndexes : [Index.Keyed<RoomRecord>] = Index.indexed(rooms, [
    (roomsByProperty, func(r : RoomRecord) : ?Text { ?r.propertyId }),
  ]);

  /// #711 claim kit: claimId → the household's record of an insurance claim
  /// on the home. Indexed by property (transient, rebuilt on upgrade). Dropped
  /// with the policy on claimTransfer and deleteMyData.
  private let insuranceClaims : Map.Map<Text, InsuranceClaim>;
  private transient let claimsByProperty = Index.empty();
  private transient let claimIndexes : [Index.Keyed<InsuranceClaim>] = Index.indexed(insuranceClaims, [
    (claimsByProperty, func(c : InsuranceClaim) : ?Text { ?c.propertyId }),
  ]);
  private func putClaim(c : InsuranceClaim) { Index.put(insuranceClaims, claimIndexes, c.id, c) };
  /// Removes every claim on a property; returns how many.
  private func dropClaims(propertyId : Text) : Nat {
    let ids = Index.ids(claimsByProperty, propertyId).toArray();
    for id in ids.values() { Index.delete(insuranceClaims, claimIndexes, id) };
    ids.size()
  };

  /// #711 contents inventory: itemId → one thing in the home and its value.
  /// Indexed by property (transient). Dropped on claimTransfer and deleteMyData.
  private let inventoryItems : Map.Map<Text, InventoryItem>;
  private transient let inventoryByProperty = Index.empty();
  private transient let inventoryIndexes : [Index.Keyed<InventoryItem>] = Index.indexed(inventoryItems, [
    (inventoryByProperty, func(i : InventoryItem) : ?Text { ?i.propertyId }),
  ]);
  private func putItem(i : InventoryItem) { Index.put(inventoryItems, inventoryIndexes, i.id, i) };
  private func dropInventory(propertyId : Text) : Nat {
    let ids = Index.ids(inventoryByProperty, propertyId).toArray();
    for id in ids.values() { Index.delete(inventoryItems, inventoryIndexes, id) };
    ids.size()
  };

  /// #725 house guide: propertyId → the guide the household wrote for
  /// sitters and guests. Dropped (with its links) on claimTransfer and
  /// deleteMyData: Wi-Fi and alarm details are the seller's.
  private let houseGuides : Map.Map<Text, HouseGuide.HouseGuide>;
  /// #725: token → a link that shares one home's guide. Indexed by property.
  private let guideLinks : Map.Map<Text, HouseGuide.GuideLink>;
  private transient let guideLinksByProperty = Index.empty();
  private transient let guideLinkIndexes : [Index.Keyed<HouseGuide.GuideLink>] = Index.indexed(guideLinks, [
    (guideLinksByProperty, func(l : HouseGuide.GuideLink) : ?Text { ?l.propertyId }),
  ]);
  /// Removes a home's guide and every link to it; returns how many records.
  private func dropGuide(propertyId : Text) : Nat {
    var n = 0;
    if houseGuides.get(propertyId) != null { houseGuides.remove(propertyId); n += 1 };
    let tokens = Index.ids(guideLinksByProperty, propertyId).toArray();
    for t in tokens.values() { Index.delete(guideLinks, guideLinkIndexes, t) };
    n + tokens.size()
  };

  /// #726 HOA paperwork: review requests and special assessments by id,
  /// indexed by property, and propertyId → the condo association record.
  /// These stay with the home when it changes hands (an approval runs with
  /// the property); deleteMyData drops them.
  private let archReviews : Map.Map<Text, Hoa.ArchitecturalReview>;
  private transient let reviewsByProperty = Index.empty();
  private transient let reviewIndexes : [Index.Keyed<Hoa.ArchitecturalReview>] = Index.indexed(archReviews, [
    (reviewsByProperty, func(r : Hoa.ArchitecturalReview) : ?Text { ?r.propertyId }),
  ]);
  private let specialAssessments : Map.Map<Text, Hoa.SpecialAssessment>;
  private transient let assessmentsByProperty = Index.empty();
  private transient let assessmentIndexes : [Index.Keyed<Hoa.SpecialAssessment>] = Index.indexed(specialAssessments, [
    (assessmentsByProperty, func(a : Hoa.SpecialAssessment) : ?Text { ?a.propertyId }),
  ]);
  private let condoRecords : Map.Map<Text, Hoa.CondoRecord>;
  private func dropHoa(propertyId : Text) : Nat {
    let r = Index.ids(reviewsByProperty, propertyId).toArray();
    for id in r.values() { Index.delete(archReviews, reviewIndexes, id) };
    let a = Index.ids(assessmentsByProperty, propertyId).toArray();
    for id in a.values() { Index.delete(specialAssessments, assessmentIndexes, id) };
    var n = r.size() + a.size();
    if condoRecords.get(propertyId) != null { condoRecords.remove(propertyId); n += 1 };
    n
  };

  /// #719: propertyId → the home warranty plan (service contract), and
  /// claimId → a claim filed under it, indexed by property. The plan is the
  /// seller's contract, so it goes on claimTransfer; the claim history stays
  /// with the home like its jobs. deleteMyData drops both.
  private let homeWarrantyPlans : Map.Map<Text, HomeFinance.Plan>;
  private let homeWarrantyClaims : Map.Map<Text, HomeFinance.Claim>;
  private transient let hwClaimsByProperty = Index.empty();
  private transient let hwClaimIndexes : [Index.Keyed<HomeFinance.Claim>] = Index.indexed(homeWarrantyClaims, [
    (hwClaimsByProperty, func(c : HomeFinance.Claim) : ?Text { ?c.propertyId }),
  ]);
  private func dropWarrantyClaims(propertyId : Text) : Nat {
    let ids = Index.ids(hwClaimsByProperty, propertyId).toArray();
    for id in ids.values() { Index.delete(homeWarrantyClaims, hwClaimIndexes, id) };
    ids.size()
  };

  /// #722: propertyId → the owner's mortgage details. Owner and co-owners
  /// only. Dropped on claimTransfer and deleteMyData.
  private let mortgageLoans : Map.Map<Text, HomeFinance.Loan>;

  /// #718: propertyId → the FEMA flood zone the Worker last read for the
  /// address. It describes the land, so it stays on claimTransfer;
  /// deleteMyData drops it with the home.
  private let floodZones : Map.Map<Text, FloodZone.FloodZone>;

  /// #714: propertyId → the owner's property-tax years, newest first, one
  /// per tax year. Owner and co-owners only (the exemption is the owner's).
  /// Dropped on claimTransfer and deleteMyData.
  private let propertyTaxYears : Map.Map<Text, [PropertyTax.Year]>;

  /// #712: propertyId → the household's move-in plan (steps done, tasks from
  /// the purchase inspection). A buyer gets a fresh one on claimTransfer (the
  /// seller's goes); deleteMyData drops it.
  private let moveInPlans : Map.Map<Text, MoveIn.Plan>;
  /// Next move-in task id ("mt-<n>").
  private var moveInTaskCounter : Nat;

  /// propertyId → the year each main system was installed, as the household
  /// says. These are facts about the house, so they stay with it when it is
  /// sold; deleteMyData drops them with the home.
  private let systemYears : Map.Map<Text, [SystemYears.SystemYear]>;

  /// #724: propertyId → the successor the owner named, and the successor
  /// link's token → propertyId. Owner only. Dropped when the home changes
  /// hands (a new owner names their own) and on deleteMyData.
  private let successors : Map.Map<Text, Succession.Successor>;
  private let successorTokenIdx : Map.Map<Text, Text>;
  /// #724: claimId → claim (resolved ones kept as the claimant's record),
  /// propertyId → its one open claim, and claimId → the proof file, held
  /// only while the claim is open.
  private let successionClaims : Map.Map<Text, Succession.Claim>;
  private let openClaimByProperty : Map.Map<Text, Text>;
  private let successionProofs : Map.Map<Text, Succession.Proof>;
  private var successionClaimCounter : Nat;

  /// Push/email outbox read by the notification relay (shared/Notify.mo).
  /// #724 waiting-period notices: succession_claim_opened / _approved /
  /// _rejected / _cancelled; refId is the claim id, summary the address.
  private let notifyLog : Map.Map<Nat, Notify.Event>;
  private var notifyLatestSeq : Nat;

  /// SA-7 (security audit 2026-12-23): calls other canisters still have to be
  /// told about, in the order the changes happened. See Handover.mo.
  private let owedCalls : Map.Map<Nat, Handover.Owed>;
  private var owedCounter : Nat;
  /// Calls being made right now, so a retry can't make one twice.
  private transient let owedInFlight = Set.empty<Nat>();
  /// The retry timer and when it fires. Timers don't survive an upgrade, so
  /// the end of the actor sets it again.
  private transient var owedTimer : ?(Timer.TimerId, Int) = null;

  private func putProperty(p : Property) { Index.put(properties, propertyIndexes, p.id, p) };
  private func putRoom(r : RoomRecord) { Index.put(rooms, roomIndexes, r.id, r) };

  /// An owner's properties (active and inactive).
  private func ownedBy(owner : Principal) : Iter.Iter<Property> {
    Index.records(propertiesByOwner, owner.toText(), properties)
  };

  // ─── Manager delegation state ────────────────────────────────────────────
  /// propertyId → [PropertyManager]
  private let managersMap : Map.Map<Text, [PropertyManager]>;
  /// token → ManagerInvite (pending invites)
  private let managerInvites : Map.Map<Text, ManagerInvite>;
  /// token → propertyId (fast invite lookup)
  private let managerTokenIdx : Map.Map<Text, Text>;
  /// propertyId → [token] — lets the owner list/cancel their own pending invites.
  private let propertyInvitesIdx : Map.Map<Text, [Text]>;
  /// propertyId → [OwnerNotification]
  private let ownerNotifs : Map.Map<Text, [OwnerNotification]>;
  private var notifCounter : Nat;
  /// propertyId → [PendingApprovalRequest]
  private let approvalsMap : Map.Map<Text, [PendingApprovalRequest]>;
  private var approvalCounter : Nat;

  // ─── Private Helpers ──────────────────────────────────────────────────────

  /// Convert a Blob to a lowercase hex string.
  private func blobToHex(b : Blob) : Text {
    let hex = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'];
    let bytes = b.toArray();
    var result = "";
    for byte in bytes.values() {
      let n = byte.toNat();
      result := result # hex[n / 16].toText() # hex[n % 16].toText()
    };
    result
  };

  /// Generate a cryptographically random property ID: an RFC 4122 version-4
  /// UUID (lowercase 8-4-4-4-12 hex) from IC randomness — unguessable and
  /// non-sequential. Properties registered before this change keep their
  /// legacy "PROP_<hex>" IDs; both forms are opaque Text everywhere.
  private func nextPropertyId() : async Text {
    Uuid.fromBlob(await Random.blob())
  };

  /// Returns true if `caller` is the property owner OR an authorised manager.
  /// When `requireWrite` is true, a #Viewer manager is not sufficient.
  private func checkAuthorized(propertyId : Text, caller : Principal, requireWrite : Bool) : Bool {
    switch properties.get(propertyId) {
      case null { false }
      case ?prop {
        if prop.owner == caller { return true };
        let mgrs = switch managersMap.get(propertyId) {
          case null { [] }
          case ?list { list }
        };
        for m in mgrs.values() {
          if m.principal == caller {
            if requireWrite { return m.role == #Manager or m.role == #CoOwner };
            return true
          }
        };
        false
      }
    }
  };

  /// Append a notification to the owner's queue for the given property.
  /// Removes a consumed/cancelled/expired invite from all three indexes.
  private func dropInvite(propertyId : Text, token : Text) {
    managerInvites.remove(token);
    managerTokenIdx.remove(token);
    let existingTokens = switch propertyInvitesIdx.get(propertyId) {
      case null { [] }
      case ?list { list }
    };
    propertyInvitesIdx.add(
      propertyId,
      existingTokens.filter(func(t) { t != token })
    )
  };

  private func pushNotification(propertyId : Text, managerP : Principal, managerN : Text, desc : Text) {
    notifCounter += 1;
    let notif : OwnerNotification = {
      id = notifCounter;
      managerPrincipal = managerP;
      managerName = managerN;
      description = desc;
      timestamp = Time.now();
      seen = false
    };
    let existing = switch ownerNotifs.get(propertyId) {
      case null { [] }
      case ?list { list }
    };
    // M-5: keep only the newest MAX_NOTIFS_PER_PROPERTY entries.
    let kept = if existing.size() >= MAX_NOTIFS_PER_PROPERTY {
      existing.sliceToArray((existing.size() + 1 - MAX_NOTIFS_PER_PROPERTY : Int), existing.size())
    } else { existing };
    ownerNotifs.add(propertyId, kept.concat([notif]))
  };

  /// M-3: drops every delegated grant on a property — managers, pending
  /// invites, approval requests and owner notifications. Called when
  /// ownership changes hands so the previous owner's delegates (including an
  /// alt principal the seller invited) lose access.
  private func clearDelegatedAccess(propertyId : Text) {
    managersMap.remove(propertyId);
    let tokens = switch propertyInvitesIdx.get(propertyId) {
      case null { [] }
      case ?list { list }
    };
    for t in tokens.values() {
      managerInvites.remove(t);
      managerTokenIdx.remove(t)
    };
    propertyInvitesIdx.remove(propertyId);
    approvalsMap.remove(propertyId);
    ownerNotifs.remove(propertyId)
  };

  /// D-1/H-5: true when `caller` may see a property's verification PII
  /// (legal names, Stripe Identity session ID, document hash, competing
  /// claim): the owner, a delegated manager, an admin or a trusted canister.
  private func canSeePrivate(p : Property, caller : Principal) : Bool {
    p.owner == caller or isAdmin(caller) or isTrustedCanister(caller)
      or checkAuthorized(p.id, caller, false)
  };

  /// D-1/H-5: a property with identity and verification evidence blanked.
  /// The street address stays — this is the view for token holders (a buyer
  /// with a transfer link, an invitee with a manager-invite link) who need to
  /// see which home they are accepting. Strangers get publicView instead.
  private func redactProperty(p : Property) : Property {
    {
      p with
      verificationDocHash = null;
      verificationMethod = null;
      identitySessionId = null;
      identityVerifiedAt = null;
      nameOnId = null;
      nameOnDocument = null;
      contestedWithId = null;
      conflictWindowEndsAt = null
    }
  };

  /// The view for a caller with no relationship to the property: also blanks
  /// the street address. City, state, ZIP, type, year built and size stay
  /// public (coarse, non-identifying on their own; FSBO / report pages use
  /// them). Token holders and job contractors get the address through
  /// getPropertyByTransferToken / getPropertyByManagerInviteToken /
  /// getJobPropertyAddresses.
  private func publicView(p : Property) : Property {
    { redactProperty(p) with address = "" }
  };

  private func viewFor(p : Property, caller : Principal) : Property {
    if canSeePrivate(p, caller) { p } else { publicView(p) }
  };

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;
  /// In-flight guard for registerProperty: caller principal → true while a registration is live.
  private transient let inFlightRegistrations = Map.empty<Text, Bool>();
  /// Admin-adjustable rate limit — default 30/min.
  private var maxUpdatesPerMin : Nat;
  // ── Ingress inspection ────────────────────────────────────────────────────
  /// Reject anonymous callers, zero-byte payloads and oversized arguments
  /// before execution (shared/Inspect.mo, cycle-drain CD-5). Only
  /// `openSuccessionClaim` (#724, carries the proof document) may send up to
  /// MAX_UPLOAD_ARG_BYTES; everything else is capped at MAX_ARG_BYTES. Every
  /// public method is listed: the compiler rejects an inspect that misses one,
  /// so a new method has to be added here. Each method keeps its own checks.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addArchitecturalReview : Any;
      #addFixture : Any;
      #addHomeWarrantyClaim : Any;
      #addIdentityRelay : Any;
      #addInsuranceClaimLog : Any;
      #addInventoryItem : Any;
      #addMoveInTasks : Any;
      #addNotifier : Any;
      #addSpecialAssessment : Any;
      #addTrustedCanister : Any;
      #bulkRegisterProperties : Any;
      #cancelManagerInvite : Any;
      #cancelSuccessionClaim : Any;
      #cancelTransfer : Any;
      #claimManagerRole : Any;
      #claimTransfer : Any;
      #completeSuccessionClaim : Any;
      #createHouseGuideLink : Any;
      #createInsuranceClaim : Any;
      #createRoom : Any;
      #deleteArchitecturalReview : Any;
      #deleteHomeWarrantyClaim : Any;
      #deleteInsuranceClaim : Any;
      #deleteInventoryItem : Any;
      #deleteMoveInTask : Any;
      #deleteMyData : Any;
      #deletePropertyTaxYear : Any;
      #deleteRoom : Any;
      #deleteSpecialAssessment : Any;
      #dismissNotifications : Any;
      #endMoveInPlan : Any;
      #execute : Any;
      #findPropertiesByAddress : Any;
      #getAccessRole : Any;
      #getAccessRoles : Any;
      #getApiDoc : Any;
      #getApprovals : Any;
      #getArchitecturalReviews : Any;
      #getCondoAssociationRecord : Any;
      #getFloodZone : Any;
      #getHomeWarrantyClaims : Any;
      #getHomeWarrantyPlan : Any;
      #getHouseGuide : Any;
      #getInsuranceClaims : Any;
      #getInsurancePolicy : Any;
      #getInventory : Any;
      #getJobPropertyAddresses : Any;
      #getManagerInviteByToken : Any;
      #getMetrics : Any;
      #getMortgageLoan : Any;
      #getMoveInPlan : Any;
      #getMyManagedProperties : Any;
      #getMyProperties : Any;
      #getMySuccessionClaims : Any;
      #getNotificationEvents : Any;
      #getOpenSuccessionClaim : Any;
      #getOwnerNotifications : Any;
      #getOwnershipHistory : Any;
      #getPendingInvitesForProperty : Any;
      #getPendingTransfer : Any;
      #getPendingTransferByToken : Any;
      #getPendingVerifications : Any;
      #getPropertiesByOwner : Any;
      #getProperty : Any;
      #getPropertyAddress : Any;
      #getPropertyByManagerInviteToken : Any;
      #getPropertyByTransferToken : Any;
      #getPropertyLimitForTier : Any;
      #getPropertyManagers : Any;
      #getPropertyOwner : Any;
      #getPropertyTaxYears : Any;
      #getPropertyYearBuilt : Any;
      #getPulseAppliances : Any;
      #getPulseHomeFinance : Any;
      #getPulseInsurance : Any;
      #getPulseProperties : Any;
      #getPulsePropertyTax : Any;
      #getPulseSetup : Any;
      #getRoom : Any;
      #getRoomMetrics : Any;
      #getRoomsByProperty : Any;
      #getSharedHouseGuide : Any;
      #getSpecialAssessments : Any;
      #getSuccessionInvite : Any;
      #getSuccessionNotice : Any;
      #getSuccessionProof : Any;
      #getSuccessor : Any;
      #getSystemYears : Any;
      #getTrustedCanisters : Any;
      #getVerificationLevel : Any;
      #getVerifyStatus : Any;
      #guideSharesPhoto : Any;
      #initiateTransfer : Any;
      #inviteManager : Any;
      #isAdminPrincipal : Any;
      #isAuthorized : Any;
      #listHouseGuideLinks : Any;
      #listIdentityRelays : Any;
      #listSuccessionClaimsForReview : Any;
      #markIdentityCleared : Any;
      #openSuccessionClaim : Any;
      #pause : Any;
      #recordManagerActivity : Any;
      #registerProperty : Any;
      #relayFloodTarget : Any;
      #relayMarkIdentityCleared : Any;
      #relaySetFloodZone : Any;
      #removeAdmin : Any;
      #removeFixture : Any;
      #removeIdentityRelay : Any;
      #removeManager : Any;
      #removeNotifier : Any;
      #removeSuccessor : Any;
      #removeTrustedCanister : Any;
      #requestApproval : Any;
      #resignAsManager : Any;
      #respondToApproval : Any;
      #reviewSuccessionClaim : Any;
      #revokeHouseGuideLink : Any;
      #schema : Any;
      #setAuditCanisterId : Any;
      #setBillsCanisterId : Any;
      #setBootstrapNonce : Any;
      #setCondoAssociationRecord : Any;
      #setHomeWarrantyPlan : Any;
      #setHouseGuide : Any;
      #setInsurancePolicy : Any;
      #setJobCanisterId : Any;
      #setListingCanisterId : Any;
      #setMortgageLoan : Any;
      #setMoveInStep : Any;
      #setPaymentCanisterId : Any;
      #setPhotoCanisterId : Any;
      #setPropertyTaxYear : Any;
      #setQuoteCanisterId : Any;
      #setReportCanisterId : Any;
      #setSuccessor : Any;
      #setSystemYears : Any;
      #setUpdateRateLimit : Any;
      #startMoveInPlan : Any;
      #submitVerification : Any;
      #unpause : Any;
      #updateArchitecturalReview : Any;
      #updateFixture : Any;
      #updateHomeWarrantyClaim : Any;
      #updateInsuranceClaim : Any;
      #updateInventoryItem : Any;
      #updateManagerRole : Any;
      #updateRoom : Any;
      #updateSpecialAssessment : Any;
      #verifyProperty : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    switch msg {
      case (#getPropertyLimitForTier _ or #getMyProperties _ or #getPropertiesByOwner _
        or #getProperty _ or #getVerificationLevel _ or #getPropertyYearBuilt _
        or #getPropertyAddress _ or #getPropertyOwner _ or #findPropertiesByAddress _
        or #isAdminPrincipal _ or #getVerifyStatus _ or #listIdentityRelays _
        or #getPendingTransfer _ or #getPendingTransferByToken _
        or #getPropertyByTransferToken _ or #getOwnershipHistory _
        or #getPendingInvitesForProperty _ or #getMyManagedProperties _
        or #getPropertyManagers _ or #getManagerInviteByToken _
        or #getPropertyByManagerInviteToken _ or #getOwnerNotifications _ or #getApprovals _
        or #isAuthorized _ or #getAccessRole _ or #getAccessRoles _ or #schema _ or #execute _
        or #getTrustedCanisters _ or #getPulseProperties _ or #getPulseInsurance _
        or #getPulseAppliances _ or #getInsuranceClaims _ or #getInventory _
        or #getInsurancePolicy _ or #getHouseGuide _ or #listHouseGuideLinks _
        or #getSharedHouseGuide _ or #guideSharesPhoto _ or #getArchitecturalReviews _
        or #getSpecialAssessments _ or #getCondoAssociationRecord _ or #getHomeWarrantyPlan _
        or #getHomeWarrantyClaims _ or #getMortgageLoan _ or #getPulseHomeFinance _
        or #getFloodZone _ or #relayFloodTarget _ or #getPropertyTaxYears _
        or #getPulsePropertyTax _ or #getSuccessor _ or #getSuccessionInvite _
        or #getOpenSuccessionClaim _ or #getMySuccessionClaims _
        or #listSuccessionClaimsForReview _ or #getSuccessionProof _ or #getSuccessionNotice _
        or #getNotificationEvents _ or #getSystemYears _ or #getPulseSetup _ or #getMoveInPlan _
        or #getMetrics _ or #getRoom _ or #getRoomsByProperty _ or #getRoomMetrics _
        or #getApiDoc _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case #openSuccessionClaim(_) { Inspect.MAX_UPLOAD_ARG_BYTES }
      case (#registerProperty _ or #submitVerification _ or #verifyProperty _
        or #getJobPropertyAddresses _ or #recordManagerActivity _ or #requestApproval _
        or #setInsurancePolicy _ or #createInsuranceClaim _ or #updateInsuranceClaim _
        or #addInsuranceClaimLog _ or #addInventoryItem _ or #updateInventoryItem _
        or #setHouseGuide _ or #addArchitecturalReview _ or #updateArchitecturalReview _
        or #addSpecialAssessment _ or #updateSpecialAssessment _ or #setCondoAssociationRecord _
        or #setHomeWarrantyPlan _ or #addHomeWarrantyClaim _ or #updateHomeWarrantyClaim _
        or #setMortgageLoan _ or #relaySetFloodZone _ or #setPropertyTaxYear _
        or #setSuccessor _ or #reviewSuccessionClaim _ or #setSystemYears _ or #addMoveInTasks _
        or #bulkRegisterProperties _ or #createRoom _ or #updateRoom _ or #addFixture _
        or #updateFixture _) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isAdmin(caller) or isTrustedCanister(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isAdmin(caller) or isTrustedCanister(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(admins, caller)
  };

  private func isTrustedCanister(p : Principal) : Bool {
    Admin.contains(trustedCanisterEntries, p)
  };

  private func isIdentityRelay(p : Principal) : Bool {
    Admin.contains(identityRelayEntries, p)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  private func countOwnerProperties(owner : Principal) : Nat {
    var n = 0;
    for p in ownedBy(owner) {
      if p.isActive { n += 1 }
    };
    n
  };

  /// The caller's active home at address key `key`, if they have one.
  private func ownedAt(owner : Principal, key : Text) : ?Property {
    for p in ownedBy(owner) {
      if p.isActive and addressKey(p.address, p.city, p.state, p.zipCode) == key { return ?p }
    };
    null
  };

  /// Produces a stable address key for duplicate detection: the four address
  /// components, each trimmed, lowercased and with runs of whitespace
  /// collapsed, joined with pipes. "12 Main St" and " 12  main st" collide.
  private func addressKey(address : Text, city : Text, state : Text, zip : Text) : Text {
    normalisePart(address) # "|" # normalisePart(city) # "|" # normalisePart(state) # "|" # normalisePart(zip)
  };

  private func normalisePart(t : Text) : Text {
    let words = t.toLower().split(#predicate(Char.isWhitespace)).filter(func(w) { w != "" });
    words.join(" ")
  };

  private func isVerified(level : VerificationLevel) : Bool {
    switch level {
      case #Basic or #Premium { true }
      case _ { false }
    }
  };

  // ─── Tier Limits ──────────────────────────────────────────────────────────

  // #Pro is the single homeowner plan ($59/year).
  public query func getPropertyLimitForTier(tier : SubscriptionTier) : async Nat {
    switch tier {
      case #Free { 1 }
      case #Pro { 20 }
      case #ContractorFree { 0 } // contractors don't own properties
      case #ContractorPro { 0 } // 0 = unlimited (ContractorPro)
    }
  };

  // ─── Validation Helpers ───────────────────────────────────────────────────

  /// Accepts 5-digit ("12345") or ZIP+4 ("12345-6789") formats.
  private func validateZipCode(zip : Text) : Bool {
    let size = Text.size(zip);
    if size != 5 and size != 10 { return false };
    var i = 0;
    for c in zip.chars() {
      if i < 5 and (c < '0' or c > '9') { return false };
      if i == 5 and c != '-' { return false };
      if i > 5 and (c < '0' or c > '9') { return false };
      i += 1
    };
    true
  };

  /// Accepts exactly 2 uppercase US state letters (e.g. "TX", "CA").
  private func validateStateCode(state : Text) : Bool {
    if Text.size(state) != 2 { return false };
    for c in state.chars() {
      if c < 'A' or c > 'Z' { return false }
    };
    true
  };

  /// M-8: why `caller` may not register the address `key` right now, or null
  /// when they may. A verified claim blocks outright; an unverified claim by
  /// someone else blocks until 7 days after the address's unverified claims
  /// began (addressClaimSince) — re-registering from a fresh principal does
  /// not restart that window.
  private func addressConflict(key : Text, caller : Principal) : ?Error {
    switch addressIdx.get(key) {
      case null { null }
      case ?existingId {
        switch properties.get(existingId) {
          case null { null } // stale index entry — harmless, overwritten on write
          case ?existing {
            if existing.owner == caller { return null }; // idempotent re-registration
            if isVerified(existing.verificationLevel) { return ?#DuplicateAddress };
            let windowEnd : Int = claimStart(key, existing.createdAt) + SEVEN_DAYS_NS;
            if Time.now() < windowEnd { ?#AddressConflict(windowEnd) } else { null }
          }
        }
      }
    }
  };

  /// When the current run of unverified claims on `key` began. Falls back to
  /// the indexed unverified property's createdAt (claims made before
  /// addressClaimSince existed), else `dflt`.
  private func claimStart(key : Text, dflt : Int) : Int {
    switch addressClaimSince.get(key) {
      case ?t { t }
      case null {
        switch addressIdx.get(key) {
          case null { dflt }
          case ?id {
            switch properties.get(id) {
              case ?p { if isVerified(p.verificationLevel) or p.createdAt > dflt { dflt } else { p.createdAt } }
              case null { dflt }
            }
          }
        }
      }
    }
  };

  public type AddressMatch = Types.AddressMatch;
  public type JobPropertyAddress = Types.JobPropertyAddress;
  /// Hands a home record to `to`: the new owner, the transfer history entry,
  /// and, on a sale, everything that was the previous household's dropped
  /// (an heir keeps it). Shared by
  /// claimTransfer (sale) and completeSuccessionClaim (#724). Synchronous;
  /// what the other canisters must be told is queued here with the move
  /// itself, and settleOwed tells them.
  private func moveRecord(prop : Property, to : Principal, txHash : Text, now : Int, sale : Bool) : Property {
    let propertyId = prop.id;
    // M-6 (2026-10-28 audit): the seller's ID check and ownership
    // evidence are about the seller, not the buyer.
    let updated : Property = {
      prop with
      owner = to;
      updatedAt = now;
      identityVerified = null;
      identityVerifiedAt = null;
      identitySessionId = null;
      nameOnId = null;
      nameOnDocument = null;
      verificationDocHash = null
    };
    putProperty(updated);

    // M-3: the previous owner's delegates (managers, co-owners,
    // pending invites) must not keep access to the buyer's home.
    for m in (managersMap.get(propertyId) ?? []).values() {
      owe(propertyId, now, #JobAccess({ who = m.principal; allowed = false }))
    };
    clearDelegatedAccess(propertyId);
    // A buyer starts clean; an heir taking over by succession inherits the
    // household's own records too (Mete, 2026-11-10).
    if sale {
      // #711: the seller's insurance policy and claims aren't the buyer's.
      insurancePolicies.remove(propertyId);
      ignore dropClaims(propertyId);
      ignore dropInventory(propertyId);
      // #725: the seller's house guide (Wi-Fi, alarm) and its links.
      ignore dropGuide(propertyId);
      // #719 / #722: the seller's home warranty contract and mortgage.
      homeWarrantyPlans.remove(propertyId);
      mortgageLoans.remove(propertyId);
      // #714: the seller's tax years and exemption status.
      propertyTaxYears.remove(propertyId)
    };
    // #712: a fresh move-in plan for the buyer; the seller's goes.
    moveInPlans.add(propertyId, MoveIn.fresh(now));
    // #724: the new owner names their own successor; an open claim on the
    // previous owner's record ends (completeSuccessionClaim marks its own
    // claim Completed after this).
    dropSuccessor(propertyId);
    ignore cancelOpenClaim(propertyId, prop.owner, now);

    // Append immutable record to ownership history. L-3: take a
    // fresh key per claim so two claims never share a record slot.
    transferCounter += 1;
    transfers.add(transferCounter, {
      propertyId;
      from = prop.owner;
      to;
      timestamp = now;
      txHash
    });

    // A transfer link that's still out stops working.
    switch pendingTransfers.get(propertyId) {
      case ?pt { tokenIndex.remove(pt.token); pendingTransfers.remove(propertyId) }
      case null {}
    };
    oweHandover(prop, to, now, sale);
    updated
  };

  /// Queues what the other canisters must be told about a hand-over. Called in
  /// the same message as the move, so neither happens without the other.
  private func oweHandover(prop : Property, to : Principal, now : Int, sale : Bool) {
    let from = prop.owner;
    // A sale only: an heir taking over by succession inherits the household's
    // papers, records and recurring costs (Mete, 2026-11-10).
    if sale {
      // M-1 (2026-11-10): closing, title, insurance and other personal papers.
      owe(prop.id, now, #SealPhotos);
      // X-8 (2026-11-11), S-6 (2026-11-30): the seller stops reading the
      // home's jobs and quote records.
      owe(prop.id, now, #JobsSold({ from; to }));
      owe(prop.id, now, #QuotesSold({ from; to }));
      // SA-3 (2026-12-23): the seller's mortgage, insurance and tax entries.
      owe(prop.id, now, #BillsSold)
    } else {
      // An heir who was a manager of the home lost that role in the move.
      owe(prop.id, now, #JobAccess({ who = to; allowed = true }))
    };
    // SA-9 (2026-12-23): links the previous owner shared.
    owe(prop.id, now, #ReportsEnd);
    owe(prop.id, now, #ListingEnds({ to }));
    // A year of Pro for the new owner when the home's ownership was
    // verified. payment.grantHandoffYear decides eligibility (once per
    // person, once a year per home, no paid plan running).
    if prop.verificationLevel == #Basic or prop.verificationLevel == #Premium {
      owe(prop.id, now, #HandoffYear({ to }))
    }
  };

  private func owe(propertyId : Text, now : Int, call : Handover.Call) {
    owedCounter += 1;
    owedCalls.add(owedCounter, Handover.owed(propertyId, now, call))
  };

  /// Makes one owed call. True once the callee has taken it; false, or a
  /// rejected call, leaves it owed.
  private func tell(o : Handover.Owed) : async* Bool {
    let taken = func(r : { #ok : Any; #err : Any }) : Bool { switch r { case #ok(_) { true } case #err(_) { false } } };
    switch o.call {
      case #SealPhotos {
        if photoCanisterId == "" { return false };
        let photo : actor { propertyTransferred : shared (Text, ?Int) -> async { #ok : Any; #err : Any } } = actor (photoCanisterId);
        taken(await photo.propertyTransferred(o.propertyId, ?o.at))
      }
      case #JobsSold({ from; to }) {
        let ?jid = jobCanisterId else return false;
        let job : actor { propertyTransferred : shared (Text, Principal, Principal) -> async { #ok : Any; #err : Any } } = actor (jid.toText());
        taken(await job.propertyTransferred(o.propertyId, from, to))
      }
      case #JobAccess({ who; allowed }) {
        let ?jid = jobCanisterId else return false;
        let job : actor { accessChanged : shared (Text, Principal, Bool) -> async { #ok : Any; #err : Any } } = actor (jid.toText());
        taken(await job.accessChanged(o.propertyId, who, allowed))
      }
      case #QuotesSold({ from; to }) {
        if quoteCanisterId == "" { return false };
        let quote : actor { propertyTransferred : shared (Text, Principal, Principal) -> async { #ok : Any; #err : Any } } = actor (quoteCanisterId);
        taken(await quote.propertyTransferred(o.propertyId, from, to))
      }
      case #BillsSold {
        if billsCanisterId == "" { return false };
        let bills : actor { propertyTransferred : shared (Text, Int) -> async { #ok : Any; #err : Any } } = actor (billsCanisterId);
        taken(await bills.propertyTransferred(o.propertyId, o.at))
      }
      case #ReportsEnd {
        if reportCanisterId == "" { return false };
        let report : actor { propertyTransferred : shared (Text, Int) -> async { #ok : Any; #err : Any } } = actor (reportCanisterId);
        taken(await report.propertyTransferred(o.propertyId, o.at))
      }
      case #ListingEnds({ to }) {
        if listingCanisterId == "" { return false };
        let listing : actor { propertyTransferred : shared (Text, ?Principal) -> async { #ok : Any; #err : Any } } = actor (listingCanisterId);
        taken(await listing.propertyTransferred(o.propertyId, ?to))
      }
      case #HandoffYear({ to }) {
        if payCanisterId == "" { return false };
        let pay : actor { grantHandoffYear : shared (Principal, Text) -> async { #ok : Any; #err : Any } } = actor (payCanisterId);
        // Any answer settles it: a refusal is payment's decision.
        ignore await pay.grantHandoffYear(to, o.propertyId);
        true
      }
    }
  };

  /// Makes the owed calls about `only`, or every one that's due. A change to
  /// a home stands whatever the other canisters answer: a call that fails
  /// waits for the retry timer, and so do the later ones in its lane.
  private func settleOwed<system>(only : ?Text) : async* () {
    let waiting = Set.empty<Text>();
    for key in owedCalls.keys().toArray().values() {
      switch owedCalls.get(key) {
        case ?o { if only == null or only == ?o.propertyId {
          let lane = Handover.lane(o);
          let due = only != null or o.nextTryAt <= Time.now();
          if waiting.contains(lane) or not due or owedInFlight.contains(key) {
            waiting.add(lane)
          } else {
            owedInFlight.add(key);
            let taken = try { await* tell(o) } catch _ { false } finally { owedInFlight.remove(key) };
            if taken {
              owedCalls.remove(key)
            } else {
              waiting.add(lane);
              owedCalls.add(key, Handover.later(o, Time.now()))
            }
          }
        } }
        case _ {}
      }
    };
    scheduleOwed<system>()
  };

  /// Sets the retry timer for the next owed call. Nothing owed, no timer, so
  /// it costs nothing while every canister answers.
  private func scheduleOwed<system>() {
    let ?due = Handover.nextDue(owedCalls.values()) else return;
    switch owedTimer {
      case ?(id, at) { if at <= due { return }; Timer.cancelTimer(id) }
      case null {}
    };
    let wait = Int.max(due - Time.now(), 60_000_000_000);
    owedTimer := ?(Timer.setTimer<system>(#nanoseconds(Int.abs(wait)), retryOwed), due)
  };

  private func retryOwed() : async () {
    owedTimer := null;
    await* settleOwed<system>(null)
  };

  private func accessRoleOf(propertyId : Text, principal : Principal) : ?AccessRole {
    switch properties.get(propertyId) {
      case null { null }
      case ?prop {
        if prop.owner == principal { return ?#Owner };
        let mgrs = switch managersMap.get(propertyId) {
          case null { [] }
          case ?list { list }
        };
        for m in mgrs.values() {
          if m.principal == principal {
            return ?(switch m.role {
              case #CoOwner { #CoOwner }
              case #Manager { #Manager }
              case #Viewer { #Viewer }
            })
          }
        };
        ?#NoAccess
      }
    }
  };

  /// X-5 (security review 2026-11-11, L-3 of 11-10): policy, contract and
  /// serial numbers are for people who can change the home's records (owner,
  /// co-owner, manager) and admins. A Viewer reads those records with the
  /// numbers blanked, in the getters and in OQL alike.
  private func seesAccountNumbers(propertyId : Text, caller : Principal) : Bool {
    isAdmin(caller) or checkAuthorized(propertyId, caller, true)
  };

  type RecordCaps = Types.RecordCaps;
  private func auditLog(action : Text, subject : ?Principal, detail : Text) : async () {
    await* Canisters.auditLog(auditCanisterId, "property", action, subject, detail)
  };

  private func capsForTier(t : Canisters.Tier) : RecordCaps {
    switch t {
      case #Pro or #ContractorPro {
        {
          free = false;
          claims = Insurance.MAX_CLAIMS_PER_PROPERTY;
          claimLog = Insurance.MAX_LOG_ENTRIES;
          inventory = Insurance.MAX_INVENTORY_ITEMS;
          reviews = Hoa.MAX_REVIEWS_PER_PROPERTY;
          assessments = Hoa.MAX_ASSESSMENTS_PER_PROPERTY;
          warrantyClaims = HomeFinance.MAX_CLAIMS_PER_PROPERTY
        }
      }
      case #Free or #ContractorFree {
        { free = true; claims = 10; claimLog = 50; inventory = 100; reviews = 25; assessments = 25; warrantyClaims = 25 }
      }
    }
  };

  /// The caps for `propertyId`, from its owner's plan (a manager adds under
  /// the owner's plan). Free when payment isn't wired (fail closed);
  /// #Unavailable when it didn't answer.
  private func capsFor(propertyId : Text) : async* Result.Result<RecordCaps, Error> {
    let owner = switch properties.get(propertyId) { case ?p { p.owner } case null { return #err(#NotFound) } };
    if payCanisterId == "" { return #ok(capsForTier(#Free)) };
    switch (await* Canisters.tierOf(payCanisterId, owner)) {
      case #ok(t) { #ok(capsForTier(t)) }
      case #err(e) { #err(e) }
    }
  };

  /// The refusal when a home is at a cap: what to do about it.
  private func capReached(what : Text, caps : RecordCaps) : Error {
    #InvalidInput(what # (if caps.free { "; delete an old one first, or upgrade to Pro ($59/year) for more" } else { "; delete an old one first" }))
  };

  /// Owner or co-owner: the people who see the mortgage (bills canister's rule too).
  private func hasFullControl(propertyId : Text, caller : Principal) : Bool {
    switch properties.get(propertyId) {
      case null { false }
      case ?prop {
        if prop.owner == caller { return true };
        let mgrs = switch managersMap.get(propertyId) { case null { [] } case ?list { list } };
        mgrs.find(func(m : PropertyManager) : Bool { m.principal == caller and m.role == #CoOwner }) != null
      }
    }
  };

  private func household(propertyId : Text, owner : Principal) : [Principal] {
    let mgrs = managersMap.get(propertyId) ?? [];
    [owner].concat(mgrs.filter(func(m : PropertyManager) : Bool { m.role == #CoOwner }).map(func(m : PropertyManager) : Principal { m.principal }))
  };

  private func notify(kind : Text, recipient : Principal, refId : Text, summary : Text) {
    notifyLatestSeq := Notify.record(notifyLog, notifyLatestSeq, kind, ?recipient, refId, summary)
  };

  private func addressOf(propertyId : Text) : Text {
    switch properties.get(propertyId) { case ?p { p.address } case null { "" } }
  };

  private func dropSuccessor(propertyId : Text) {
    switch successors.get(propertyId) {
      case ?s { successorTokenIdx.remove(s.token); successors.remove(propertyId) }
      case null {}
    }
  };

  /// Ends a claim: new status, proof deleted, no longer the home's open claim.
  private func closeClaim(c : SuccessionClaim, status : SuccessionClaimStatus) : SuccessionClaim {
    let closed = { c with status };
    successionClaims.add(c.id, closed);
    successionProofs.remove(c.id);
    if openClaimByProperty.get(c.propertyId) == ?c.id { openClaimByProperty.remove(c.propertyId) };
    closed
  };

  /// Cancels the home's open claim, if any, and tells the claimant.
  private func cancelOpenClaim(propertyId : Text, by : Principal, now : Int) : ?SuccessionClaim {
    switch openClaimByProperty.get(propertyId) {
      case null { null }
      case ?id {
        switch successionClaims.get(id) {
          case null { openClaimByProperty.remove(propertyId); null }
          case ?c {
            let closed = closeClaim(c, #Cancelled({ at = now; by }));
            if by != c.claimant { notify("succession_claim_cancelled", c.claimant, c.id, addressOf(propertyId)) };
            ?closed
          }
        }
      }
    }
  };

  /// Removes every claim `pick` selects, with its proof and open slot.
  private func dropSuccessionClaims(pick : SuccessionClaim -> Bool) : Nat {
    let gone = successionClaims.values().filter(pick).toArray();
    for c in gone.values() {
      successionClaims.remove(c.id);
      successionProofs.remove(c.id);
      if openClaimByProperty.get(c.propertyId) == ?c.id { openClaimByProperty.remove(c.propertyId) }
    };
    gone.size()
  };

  private func currentYear() : Nat = Dates.yearOf(Time.now());

  // ─── Metrics ──────────────────────────────────────────────────────────────

  public query func getMetrics() : async Metrics {
    var verified = 0;
    var pendingReview = 0;
    var unverified = 0;

    for p in properties.values() {
      if p.isActive {
        switch p.verificationLevel {
          case #Unverified { unverified += 1 }
          case #PendingReview { pendingReview += 1 }
          case #Basic or #Premium { verified += 1 }
        }
      }
    };

    {
      totalProperties = properties.size();
      verifiedProperties = verified;
      pendingReviewProperties = pendingReview;
      unverifiedProperties = unverified;
      isPaused;
      errorsByMethod = errsByMethod.entries().toArray()
    }
  };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    auditCanisterId := Canisters.envPrincipal<system>("audit", auditCanisterId);
    payCanisterId := Canisters.envId<system>("payment", payCanisterId);
    jobCanisterId := Canisters.envPrincipal<system>("job", jobCanisterId);
    listingCanisterId := Canisters.envId<system>("listing", listingCanisterId);
    quoteCanisterId := Canisters.envId<system>("quote", quoteCanisterId);
    photoCanisterId := Canisters.envId<system>("photo", photoCanisterId);
    billsCanisterId := Canisters.envId<system>("bills", billsCanisterId);
    reportCanisterId := Canisters.envId<system>("report", reportCanisterId)
  };
  func readRoomCounter() : Nat { roomCounter };
  func writeRoomCounter(v : Nat) { roomCounter := v };
  func readFixtureCounter() : Nat { fixtureCounter };
  func writeFixtureCounter(v : Nat) { fixtureCounter := v };
  include RoomsMixin(
    readRoomCounter,
    writeRoomCounter,
    readFixtureCounter,
    writeFixtureCounter,
    requireActive,
    checkAuthorized,
    roomsByProperty,
    putRoom,
    rooms,
    MAX_ROOMS_PER_PROPERTY,
    isAdmin,
    roomIndexes,
    MAX_FIXTURES_PER_ROOM,
    isTrustedCanister
  );
  include TransferMixin(
    requireActive,
    properties,
    tokenIndex,
    pendingTransfers,
    transfers,
    blobToHex,
    NINETY_DAYS_NS,
    moveRecord,
    isAdmin,
    redactProperty,
    hasFullControl,
    settleOwed,
    isTrustedCanister
  );
  func readPayCanisterId() : Text { payCanisterId };
  func readJobCanisterId() : ?Principal { jobCanisterId };
  func readApprovalCounter() : Nat { approvalCounter };
  func writeApprovalCounter(v : Nat) { approvalCounter := v };
  include ManagersMixin(
    requireActive,
    readPayCanisterId,
    properties,
    managerInvites,
    managersMap,
    owe,
    settleOwed,
    readJobCanisterId,
    checkAuthorized,
    MAX_DESCRIPTION_CHARS,
    pushNotification,
    approvalsMap,
    isAdmin,
    accessRoleOf,
    propertyInvitesIdx,
    dropInvite,
    redactProperty,
    ownerNotifs,
    MAX_APPROVALS_PER_PROPERTY,
    readApprovalCounter,
    writeApprovalCounter,
    isTrustedCanister,
    managerTokenIdx,
    blobToHex,
    NINETY_DAYS_NS
  );
  include OqlMixin(
    roomsByProperty,
    insurancePolicies,
    claimsByProperty,
    inventoryByProperty,
    homeWarrantyPlans,
    hwClaimsByProperty,
    mortgageLoans,
    propertyTaxYears,
    assessmentsByProperty,
    reviewsByProperty,
    floodZones,
    moveInPlans,
    ownedBy,
    properties,
    rooms,
    insuranceClaims,
    inventoryItems,
    homeWarrantyClaims,
    specialAssessments,
    archReviews,
    accessRoleOf
  );
  include InsuranceRecordsMixin(
    requireActive,
    properties,
    checkAuthorized,
    insurancePolicies,
    insuranceClaims,
    capsFor,
    putClaim,
    claimsByProperty,
    rooms,
    inventoryItems,
    inventoryByProperty,
    capReached,
    claimIndexes,
    isAdmin,
    putItem,
    inventoryIndexes,
    seesAccountNumbers
  );
  func readNotifierEntries() : [Principal] { notifierEntries };
  include HomeDocsMixin(
    requireActive,
    properties,
    checkAuthorized,
    dropGuide,
    houseGuides,
    blobToHex,
    guideLinksByProperty,
    guideLinks,
    capsFor,
    archReviews,
    reviewsByProperty,
    specialAssessments,
    assessmentsByProperty,
    condoRecords,
    homeWarrantyPlans,
    homeWarrantyClaims,
    hwClaimsByProperty,
    hasFullControl,
    mortgageLoans,
    readNotifierEntries,
    ownedBy,
    floodZones,
    isIdentityRelay,
    propertyTaxYears,
    isAdmin,
    guideLinkIndexes,
    capReached,
    reviewIndexes,
    assessmentIndexes,
    seesAccountNumbers,
    hwClaimIndexes
  );
  func readSuccessionClaimCounter() : Nat { successionClaimCounter };
  func writeSuccessionClaimCounter(v : Nat) { successionClaimCounter := v };
  func readNotifyLatestSeq() : Nat { notifyLatestSeq };
  include SuccessorMixin(
    properties,
    successorTokenIdx,
    hasFullControl,
    openClaimByProperty,
    successionClaims,
    isAdmin,
    successionProofs,
    readNotifierEntries,
    notifyLog,
    requireActive,
    dropSuccessor,
    blobToHex,
    successors,
    readSuccessionClaimCounter,
    writeSuccessionClaimCounter,
    closeClaim,
    addressOf,
    moveRecord,
    household,
    readNotifyLatestSeq,
    redactProperty,
    notify,
    auditLog,
    settleOwed
  );
  func readMoveInTaskCounter() : Nat { moveInTaskCounter };
  func writeMoveInTaskCounter(v : Nat) { moveInTaskCounter := v };
  func readIsPaused() : Bool { isPaused };
  func writeIsPaused(v : Bool) { isPaused := v };
  func readPauseExpiryNs() : ?Int { pauseExpiryNs };
  func writePauseExpiryNs(v : ?Int) { pauseExpiryNs := v };
  include MoveInMixin(
    requireActive,
    properties,
    checkAuthorized,
    moveInPlans,
    systemYears,
    readNotifierEntries,
    ownedBy,
    readMoveInTaskCounter,
    writeMoveInTaskCounter,
    isAdmin,
    readIsPaused,
    writeIsPaused,
    readPauseExpiryNs,
    writePauseExpiryNs,
    auditLog,
    currentYear,
    houseGuides
  );
  include RegistrationMixin(
    addressKey,
    nextPropertyId,
    requireActive,
    validateStateCode,
    validateZipCode,
    ownedAt,
    addressConflict,
    inFlightRegistrations,
    claimStart,
    countError,
    addressIdx,
    properties,
    readPayCanisterId,
    countOwnerProperties,
    putProperty,
    addressClaimSince,
    isVerified,
    notify
  );
  include VerificationMixin(
    requireActive,
    properties,
    isAdmin,
    isVerified,
    SEVEN_DAYS_NS,
    putProperty,
    countError,
    addressKey,
    addressIdx,
    notify,
    auditLog
  );
  func readAdmins() : [Principal] { admins };
  func readIdentityRelayEntries() : [Principal] { identityRelayEntries };
  func writeIdentityRelayEntries(v : [Principal]) { identityRelayEntries := v };
  include QueriesMixin(
    ownedBy,
    isAdmin,
    properties,
    addressIdx,
    readAdmins,
    isIdentityRelay,
    readIdentityRelayEntries,
    writeIdentityRelayEntries,
    auditLog,
    isTrustedCanister,
    viewFor,
    checkAuthorized,
    claimStart,
    putProperty,
    addressKey,
    SEVEN_DAYS_NS
  );
  func writePayCanisterId(v : Text) { payCanisterId := v };
  func writeJobCanisterId(v : ?Principal) { jobCanisterId := v };
  func readQuoteCanisterId() : Text { quoteCanisterId };
  func writeQuoteCanisterId(v : Text) { quoteCanisterId := v };
  func readListingCanisterId() : Text { listingCanisterId };
  func writeListingCanisterId(v : Text) { listingCanisterId := v };
  func readPhotoCanisterId() : Text { photoCanisterId };
  func writePhotoCanisterId(v : Text) { photoCanisterId := v };
  func readBillsCanisterId() : Text { billsCanisterId };
  func writeBillsCanisterId(v : Text) { billsCanisterId := v };
  func readReportCanisterId() : Text { reportCanisterId };
  func writeReportCanisterId(v : Text) { reportCanisterId := v };
  func readMaxUpdatesPerMin() : Nat { maxUpdatesPerMin };
  func writeMaxUpdatesPerMin(v : Nat) { maxUpdatesPerMin := v };
  func readAdminInitialized() : Bool { adminInitialized };
  func writeAdminInitialized(v : Bool) { adminInitialized := v };
  func writeAdmins(v : [Principal]) { admins := v };
  func readAuditCanisterId() : ?Principal { auditCanisterId };
  func writeAuditCanisterId(v : ?Principal) { auditCanisterId := v };
  func readTrustedCanisterEntries() : [Principal] { trustedCanisterEntries };
  func writeTrustedCanisterEntries(v : [Principal]) { trustedCanisterEntries := v };
  func writeNotifierEntries(v : [Principal]) { notifierEntries := v };
  func readBootstrapNonce() : ?Text { bootstrapNonce };
  func writeBootstrapNonce(v : ?Text) { bootstrapNonce := v };
  include AdminMixin(
    isAdmin,
    readPayCanisterId,
    writePayCanisterId,
    readJobCanisterId,
    writeJobCanisterId,
    readQuoteCanisterId,
    writeQuoteCanisterId,
    readListingCanisterId,
    writeListingCanisterId,
    readPhotoCanisterId,
    writePhotoCanisterId,
    readBillsCanisterId,
    writeBillsCanisterId,
    readReportCanisterId,
    writeReportCanisterId,
    readMaxUpdatesPerMin,
    writeMaxUpdatesPerMin,
    readAdminInitialized,
    writeAdminInitialized,
    readAdmins,
    writeAdmins,
    auditLog,
    readAuditCanisterId,
    writeAuditCanisterId,
    readTrustedCanisterEntries,
    writeTrustedCanisterEntries,
    readNotifierEntries,
    writeNotifierEntries,
    ownedBy,
    readBootstrapNonce,
    writeBootstrapNonce,
    insurancePolicies,
    roomsByProperty,
    rooms
  );
  include AccountDeletionMixin(
    ownedBy,
    managersMap,
    transfers,
    requireActive,
    inFlightRegistrations,
    addressKey,
    dropSuccessionClaims,
    owe,
    scheduleOwed,
    updateCallLimits,
    roomsByProperty,
    rooms,
    clearDelegatedAccess,
    insurancePolicies,
    dropClaims,
    dropInventory,
    dropGuide,
    dropHoa,
    homeWarrantyPlans,
    dropWarrantyClaims,
    mortgageLoans,
    floodZones,
    propertyTaxYears,
    moveInPlans,
    systemYears,
    successors,
    pendingTransfers,
    properties,
    addressIdx,
    roomIndexes,
    dropSuccessor,
    tokenIndex,
    propertyIndexes,
    isVerified,
    addressClaimSince
  );
  include BulkImportMixin(
    readIsPaused,
    isAdmin,
    addressKey,
    addressIdx,
    nextPropertyId,
    properties,
    putProperty
  );
  syncCanisterIds<system>();
  scheduleOwed<system>()
}
