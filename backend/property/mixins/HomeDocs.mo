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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  properties : Map.Map<Text, Types.Property>,
  checkAuthorized : (Text, Principal, Bool) -> Bool,
  dropGuide : Text -> Nat,
  houseGuides : Map.Map<Text, HouseGuide.HouseGuide>,
  blobToHex : Blob -> Text,
  guideLinksByProperty : Index.Index,
  guideLinks : Map.Map<Text, HouseGuide.GuideLink>,
  capsFor : Text -> async* Result.Result<Types.RecordCaps, Types.Error>,
  archReviews : Map.Map<Text, Hoa.ArchitecturalReview>,
  reviewsByProperty : Index.Index,
  specialAssessments : Map.Map<Text, Hoa.SpecialAssessment>,
  assessmentsByProperty : Index.Index,
  condoRecords : Map.Map<Text, Hoa.CondoRecord>,
  homeWarrantyPlans : Map.Map<Text, HomeFinance.Plan>,
  homeWarrantyClaims : Map.Map<Text, HomeFinance.Claim>,
  hwClaimsByProperty : Index.Index,
  hasFullControl : (Text, Principal) -> Bool,
  mortgageLoans : Map.Map<Text, HomeFinance.Loan>,
  readNotifierEntries : () -> [Principal],
  ownedBy : Principal -> Iter.Iter<Types.Property>,
  floodZones : Map.Map<Text, FloodZone.FloodZone>,
  isIdentityRelay : Principal -> Bool,
  propertyTaxYears : Map.Map<Text, [PropertyTax.Year]>,
  isAdmin : Principal -> Bool,
  guideLinkIndexes : [Index.Keyed<HouseGuide.GuideLink>],
  capReached : (Text, Types.RecordCaps) -> Types.Error,
  reviewIndexes : [Index.Keyed<Hoa.ArchitecturalReview>],
  assessmentIndexes : [Index.Keyed<Hoa.SpecialAssessment>],
  seesAccountNumbers : (Text, Principal) -> Bool,
  hwClaimIndexes : [Index.Keyed<HomeFinance.Claim>]
) {
  // ─── House guide (#725) ───────────────────────────────────────────────────

  private transient let DAY_NS : Int = 24 * 3600 * 1_000_000_000;

  /// #725: save the home's house guide, or clear it with null (which also
  /// ends every link to it). Needs write access to the home. Text is stored
  /// as typed, Wi-Fi passwords and alarm codes included.
  public shared (msg) func setHouseGuide(propertyId : Text, guide : ?Types.HouseGuideInput) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    switch guide {
      case null { ignore dropGuide(propertyId) }
      case ?raw {
        let g = HouseGuide.clean(raw);
        switch HouseGuide.validate(g) { case ?why { return #err(#InvalidInput(why)) } case null {} };
        houseGuides.add(propertyId, {
          wifiName = g.wifiName;
          wifiPassword = g.wifiPassword;
          alarm = g.alarm;
          trashDay = g.trashDay;
          recyclingDay = g.recyclingDay;
          waterShutoff = g.waterShutoff;
          gasShutoff = g.gasShutoff;
          electricPanel = g.electricPanel;
          contacts = g.contacts;
          notes = g.notes;
          photoIds = g.photoIds;
          updatedAt = Time.now()
        })
      }
    };
    #ok(())
  };

  /// #725: the home's house guide, or null. Anyone with a role on the home and admins.
  public query (msg) func getHouseGuide(propertyId : Text) : async Result.Result<?Types.HouseGuideRecord, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(houseGuides.get(propertyId))
  };

  /// #725: a link that shows the home's guide (and address) to anyone who has
  /// it, for 1 to 90 days. Needs write access and a saved guide; at most 10
  /// live links per home.
  public shared (msg) func createHouseGuideLink(propertyId : Text, name : Text, expiryDays : Nat) : async Result.Result<Types.HouseGuideLink, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let n = HouseGuide.cleanName(name);
    if n.size() > HouseGuide.MAX_LINK_NAME { return #err(#InvalidInput("Link name is over 60 characters")) };
    if expiryDays < 1 or expiryDays > HouseGuide.MAX_LINK_DAYS {
      return #err(#InvalidInput("A guide link lasts 1 to 90 days"))
    };
    if houseGuides.get(propertyId) == null { return #err(#InvalidInput("Write the house guide before sharing it")) };
    let token = blobToHex(await Random.blob());
    // Re-check after the await: the home may have changed hands meanwhile.
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if houseGuides.get(propertyId) == null { return #err(#InvalidInput("Write the house guide before sharing it")) };
    let now = Time.now();
    let all = Index.records(guideLinksByProperty, propertyId, guideLinks).toArray();
    let live = all.filter(func(l : HouseGuide.GuideLink) : Bool { HouseGuide.isLive(l, now) }).size();
    if live >= HouseGuide.MAX_LIVE_LINKS {
      return #err(#InvalidInput("This home already has 10 live guide links; revoke one first"))
    };
    // Keep only the newest dead (expired or revoked) links, so storage per
    // home stays bounded however many links are made and turned off.
    let dead = all
      .filter(func(l : HouseGuide.GuideLink) : Bool { not HouseGuide.isLive(l, now) })
      .sort(func(a : HouseGuide.GuideLink, b : HouseGuide.GuideLink) : Order.Order { Int.compare(b.createdAt, a.createdAt) });
    // The new link makes room for itself: keep at most MAX_DEAD_LINKS - 1 dead ones.
    var kept = 0;
    for l in dead.values() {
      kept += 1;
      if kept >= HouseGuide.MAX_DEAD_LINKS { Index.delete(guideLinks, guideLinkIndexes, l.token) }
    };
    let link : Types.HouseGuideLink = {
      token;
      propertyId;
      name = n;
      createdBy = msg.caller;
      createdAt = now;
      expiresAt = now + expiryDays * DAY_NS;
      revoked = false
    };
    Index.put(guideLinks, guideLinkIndexes, token, link);
    #ok(link)
  };

  /// #725: the home's guide links, newest first, live or not. Links are bearer
  /// tokens, so only those with write access to the home (and admins) see them.
  public query (msg) func listHouseGuideLinks(propertyId : Text) : async Result.Result<[Types.HouseGuideLink], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let list = Index.records(guideLinksByProperty, propertyId, guideLinks).toArray();
    #ok(list.sort(func(a : Types.HouseGuideLink, b : Types.HouseGuideLink) : Order.Order { Int.compare(b.createdAt, a.createdAt) }))
  };

  /// #725: end a guide link now. Needs write access to its home.
  public shared (msg) func revokeHouseGuideLink(token : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let link = switch guideLinks.get(token) { case null { return #err(#NotFound) } case ?l { l } };
    if not checkAuthorized(link.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    Index.put(guideLinks, guideLinkIndexes, token, { link with revoked = true });
    #ok(())
  };

  /// The live link for `token` and its home's guide, if any.
  private func liveGuide(token : Text) : ?(Types.HouseGuideLink, Types.HouseGuideRecord) {
    switch guideLinks.get(token) {
      case null { null }
      case ?link {
        if not HouseGuide.isLive(link, Time.now()) { return null };
        switch houseGuides.get(link.propertyId) { case null { null } case ?g { ?(link, g) } }
      }
    }
  };

  /// #725: what a guide link shows: the guide and the home's address. Anyone
  /// may call it; unknown, revoked and expired links are all #NotFound.
  public query func getSharedHouseGuide(token : Text) : async Result.Result<Types.SharedHouseGuide, Types.Error> {
    switch liveGuide(token) {
      case null { #err(#NotFound) }
      case ?(link, guide) {
        switch properties.get(link.propertyId) {
          case null { #err(#NotFound) }
          case ?p { #ok({ address = p.address; city = p.city; state = p.state; zipCode = p.zipCode; guide; expiresAt = link.expiresAt }) }
        }
      }
    }
  };

  /// #725: for the photo canister: true when `token` is a live link to the
  /// guide of `propertyId` and that guide shows `photoId`.
  public query func guideSharesPhoto(token : Text, propertyId : Text, photoId : Text) : async Bool {
    switch liveGuide(token) {
      case null { false }
      case ?(link, guide) {
        link.propertyId == propertyId and guide.photoIds.find(func(id : Text) : Bool { id == photoId }) != null
      }
    }
  };

  // ─── HOA and condo paperwork (#726) ───────────────────────────────────────

  /// #726: log an architectural review request to the association. Needs
  /// write access to the home; at most 100 per home. Nothing is sent to the
  /// association.
  public shared (msg) func addArchitecturalReview(propertyId : Text, input : Types.ReviewInput) : async Result.Result<Types.ArchitecturalReview, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let r = Hoa.cleanReview(input);
    switch Hoa.validateReview(r) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let caps = switch (await* capsFor(propertyId)) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let id = Uuid.fromBlob(await Random.blob());
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Index.ids(reviewsByProperty, propertyId).size() >= caps.reviews {
      return #err(capReached("This home already has " # caps.reviews.toText() # " review requests", caps))
    };
    let now = Time.now();
    let rec : Types.ArchitecturalReview = {
      id;
      propertyId;
      project = r.project;
      details = r.details;
      submittedDate = r.submittedDate;
      status = r.status;
      decisionDate = r.decisionDate;
      conditions = r.conditions;
      approvalDocId = r.approvalDocId;
      jobId = r.jobId;
      createdAt = now;
      updatedAt = now
    };
    Index.put(archReviews, reviewIndexes, id, rec);
    #ok(rec)
  };

  /// #726: change a review request (for example, record the decision).
  public shared (msg) func updateArchitecturalReview(reviewId : Text, input : Types.ReviewInput) : async Result.Result<Types.ArchitecturalReview, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch archReviews.get(reviewId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let r = Hoa.cleanReview(input);
    switch Hoa.validateReview(r) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let rec : Types.ArchitecturalReview = {
      existing with
      project = r.project;
      details = r.details;
      submittedDate = r.submittedDate;
      status = r.status;
      decisionDate = r.decisionDate;
      conditions = r.conditions;
      approvalDocId = r.approvalDocId;
      jobId = r.jobId;
      updatedAt = Time.now()
    };
    Index.put(archReviews, reviewIndexes, reviewId, rec);
    #ok(rec)
  };

  /// #726: delete a review request. Can't be undone.
  public shared (msg) func deleteArchitecturalReview(reviewId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch archReviews.get(reviewId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    Index.delete(archReviews, reviewIndexes, reviewId);
    #ok(())
  };

  /// #726: the home's review requests, newest first. Anyone with a role on the home and admins.
  public query (msg) func getArchitecturalReviews(propertyId : Text) : async Result.Result<[Types.ArchitecturalReview], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let list = Index.records(reviewsByProperty, propertyId, archReviews).toArray();
    #ok(list.sort(func(a : Types.ArchitecturalReview, b : Types.ArchitecturalReview) : Order.Order { Int.compare(b.createdAt, a.createdAt) }))
  };

  /// #726: record a special assessment (a dated cost). Needs write access; at most 100 per home.
  public shared (msg) func addSpecialAssessment(propertyId : Text, input : Types.AssessmentInput) : async Result.Result<Types.SpecialAssessment, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let a = Hoa.cleanAssessment(input);
    switch Hoa.validateAssessment(a) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let caps = switch (await* capsFor(propertyId)) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let id = Uuid.fromBlob(await Random.blob());
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Index.ids(assessmentsByProperty, propertyId).size() >= caps.assessments {
      return #err(capReached("This home already has " # caps.assessments.toText() # " special assessments", caps))
    };
    let now = Time.now();
    let rec : Types.SpecialAssessment = {
      id;
      propertyId;
      title = a.title;
      amountCents = a.amountCents;
      dueDate = a.dueDate;
      paidDate = a.paidDate;
      notes = a.notes;
      documentId = a.documentId;
      createdAt = now;
      updatedAt = now
    };
    Index.put(specialAssessments, assessmentIndexes, id, rec);
    #ok(rec)
  };

  /// #726: change a special assessment (for example, mark it paid).
  public shared (msg) func updateSpecialAssessment(assessmentId : Text, input : Types.AssessmentInput) : async Result.Result<Types.SpecialAssessment, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch specialAssessments.get(assessmentId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let a = Hoa.cleanAssessment(input);
    switch Hoa.validateAssessment(a) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let rec : Types.SpecialAssessment = {
      existing with
      title = a.title;
      amountCents = a.amountCents;
      dueDate = a.dueDate;
      paidDate = a.paidDate;
      notes = a.notes;
      documentId = a.documentId;
      updatedAt = Time.now()
    };
    Index.put(specialAssessments, assessmentIndexes, assessmentId, rec);
    #ok(rec)
  };

  /// #726: delete a special assessment. Can't be undone.
  public shared (msg) func deleteSpecialAssessment(assessmentId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch specialAssessments.get(assessmentId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    Index.delete(specialAssessments, assessmentIndexes, assessmentId);
    #ok(())
  };

  /// #726: the home's special assessments, latest due date first.
  public query (msg) func getSpecialAssessments(propertyId : Text) : async Result.Result<[Types.SpecialAssessment], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let list = Index.records(assessmentsByProperty, propertyId, specialAssessments).toArray();
    #ok(list.sort(func(a : Types.SpecialAssessment, b : Types.SpecialAssessment) : Order.Order {
      switch Text.compare(b.dueDate, a.dueDate) { case #equal { Int.compare(b.createdAt, a.createdAt) } case o { o } }
    }))
  };

  /// #726: save what the owner knows of the condo association's milestone
  /// inspection and reserve study, or clear it with null. Condo homes only;
  /// needs write access. HomeGentic doesn't check any of it.
  public shared (msg) func setCondoAssociationRecord(propertyId : Text, record : ?Types.CondoRecordInput) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let prop = switch properties.get(propertyId) { case null { return #err(#NotFound) } case ?p { p } };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    switch record {
      case null { condoRecords.remove(propertyId) }
      case ?raw {
        if prop.propertyType != #Condo {
          return #err(#InvalidInput("Milestone inspection and reserve study records are for condo homes"))
        };
        let c = Hoa.cleanCondo(raw);
        switch Hoa.validateCondo(c) { case ?why { return #err(#InvalidInput(why)) } case null {} };
        condoRecords.add(propertyId, {
          associationName = c.associationName;
          milestoneLastDate = c.milestoneLastDate;
          milestoneNextDue = c.milestoneNextDue;
          milestoneDocId = c.milestoneDocId;
          reserveStudyLastDate = c.reserveStudyLastDate;
          reserveStudyNextDue = c.reserveStudyNextDue;
          reserveStudyDocId = c.reserveStudyDocId;
          notes = c.notes;
          updatedAt = Time.now()
        })
      }
    };
    #ok(())
  };

  /// #726: the condo association record, or null. Anyone with a role on the home and admins.
  public query (msg) func getCondoAssociationRecord(propertyId : Text) : async Result.Result<?Types.CondoRecord, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(condoRecords.get(propertyId))
  };

  // ─── Home warranty plan (#719) ────────────────────────────────────────────

  /// #719: save the home warranty plan, or clear it with null. Needs write
  /// access. Records what the owner enters; nothing is checked with the company.
  public shared (msg) func setHomeWarrantyPlan(propertyId : Text, plan : ?Types.HomeWarrantyPlanInput) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    switch plan {
      case null { homeWarrantyPlans.remove(propertyId) }
      case ?raw {
        let p = HomeFinance.cleanPlan(raw);
        switch HomeFinance.validatePlan(p) { case ?why { return #err(#InvalidInput(why)) } case null {} };
        homeWarrantyPlans.add(propertyId, HomeFinance.toPlan(p, Time.now()))
      }
    };
    #ok(())
  };

  /// #719: the home warranty plan, or null. Anyone with a role on the home and admins.
  public query (msg) func getHomeWarrantyPlan(propertyId : Text) : async Result.Result<?Types.HomeWarrantyPlan, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let w = homeWarrantyPlans.get(propertyId);
    if seesAccountNumbers(propertyId, msg.caller) { #ok(w) }
    else { #ok(w.map(func(x : Types.HomeWarrantyPlan) : Types.HomeWarrantyPlan = { x with contractNumber = "" })) }
  };

  /// #719: log a claim filed with the home warranty company. Needs write
  /// access; at most 100 per home.
  public shared (msg) func addHomeWarrantyClaim(propertyId : Text, input : Types.HomeWarrantyClaimInput) : async Result.Result<Types.HomeWarrantyClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let c = HomeFinance.cleanClaim(input);
    switch HomeFinance.validateClaim(c) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let caps = switch (await* capsFor(propertyId)) { case #err(e) { return #err(e) } case #ok(x) { x } };
    let id = Uuid.fromBlob(await Random.blob());
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Index.ids(hwClaimsByProperty, propertyId).size() >= caps.warrantyClaims {
      return #err(capReached("This home already has " # caps.warrantyClaims.toText() # " home warranty claims", caps))
    };
    let now = Time.now();
    let rec : Types.HomeWarrantyClaim = {
      id;
      propertyId;
      dateFiled = c.dateFiled;
      issue = c.issue;
      claimNumber = c.claimNumber;
      jobId = c.jobId;
      serviceFeePaidCents = c.serviceFeePaidCents;
      outcome = c.outcome;
      outcomeNotes = c.outcomeNotes;
      createdAt = now;
      updatedAt = now
    };
    Index.put(homeWarrantyClaims, hwClaimIndexes, id, rec);
    #ok(rec)
  };

  /// #719: change a home warranty claim (for example, record the outcome).
  public shared (msg) func updateHomeWarrantyClaim(claimId : Text, input : Types.HomeWarrantyClaimInput) : async Result.Result<Types.HomeWarrantyClaim, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch homeWarrantyClaims.get(claimId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    let c = HomeFinance.cleanClaim(input);
    switch HomeFinance.validateClaim(c) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let rec : Types.HomeWarrantyClaim = {
      existing with
      dateFiled = c.dateFiled;
      issue = c.issue;
      claimNumber = c.claimNumber;
      jobId = c.jobId;
      serviceFeePaidCents = c.serviceFeePaidCents;
      outcome = c.outcome;
      outcomeNotes = c.outcomeNotes;
      updatedAt = Time.now()
    };
    Index.put(homeWarrantyClaims, hwClaimIndexes, claimId, rec);
    #ok(rec)
  };

  /// #719: delete a home warranty claim. Can't be undone.
  public shared (msg) func deleteHomeWarrantyClaim(claimId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let existing = switch homeWarrantyClaims.get(claimId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(existing.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    Index.delete(homeWarrantyClaims, hwClaimIndexes, claimId);
    #ok(())
  };

  /// #719: the home's warranty claims, latest filed first.
  public query (msg) func getHomeWarrantyClaims(propertyId : Text) : async Result.Result<[Types.HomeWarrantyClaim], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let list = Index.records(hwClaimsByProperty, propertyId, homeWarrantyClaims).toArray();
    #ok(list.sort(func(a : Types.HomeWarrantyClaim, b : Types.HomeWarrantyClaim) : Order.Order {
      switch Text.compare(b.dateFiled, a.dateFiled) { case #equal { Int.compare(b.createdAt, a.createdAt) } case o { o } }
    }))
  };

  // ─── Mortgage details (#722) ──────────────────────────────────────────────

  /// #722: save the owner's mortgage details, or clear them with null. Owner
  /// and co-owners only. A calculator's inputs; nothing goes to the lender.
  public shared (msg) func setMortgageLoan(propertyId : Text, loan : ?Types.MortgageLoanInput) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not hasFullControl(propertyId, msg.caller) { return #err(#NotAuthorized) };
    switch loan {
      case null { mortgageLoans.remove(propertyId) }
      case ?raw {
        let l = HomeFinance.cleanLoan(raw);
        switch HomeFinance.validateLoan(l) { case ?why { return #err(#InvalidInput(why)) } case null {} };
        mortgageLoans.add(propertyId, HomeFinance.toLoan(l, Time.now()))
      }
    };
    #ok(())
  };

  /// #722: the mortgage details, or null. Owner and co-owners only.
  public query (msg) func getMortgageLoan(propertyId : Text) : async Result.Result<?Types.MortgageLoan, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not hasFullControl(propertyId, msg.caller) { return #err(#NotAuthorized) };
    #ok(mortgageLoans.get(propertyId))
  };

  /// #719 / #722: for the weekly Home Pulse email, each of `owner`'s active
  /// homes with a home warranty renewal or a loan on record: the warranty
  /// company and renewal date, and the loan terms the PMI reminder needs (no
  /// lender, balance or value). Notifiers and admins only.
  public query (msg) func getPulseHomeFinance(owner : Principal) : async Result.Result<[Types.PulseHomeFinance], Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let out = List.empty<Types.PulseHomeFinance>();
    for p in ownedBy(owner) {
      if p.isActive {
        let warranty = switch homeWarrantyPlans.get(p.id) {
          case ?w { ?{ provider = w.provider; renewalDate = w.renewalDate } }
          case null { null }
        };
        let loan = switch mortgageLoans.get(p.id) { case ?l { ?HomeFinance.pulseLoan(l) } case null { null } };
        if warranty != null or loan != null { out.add({ propertyId = p.id; warranty; loan }) }
      }
    };
    #ok(out.toArray())
  };

  // ─── FEMA flood zone (#718) ───────────────────────────────────────────────

  /// #718: the flood zone FEMA's map showed for the address when it was last
  /// looked up, or null. Anyone with a role on the home and admins.
  public query (msg) func getFloodZone(propertyId : Text) : async Result.Result<?Types.FloodZoneRecord, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(floodZones.get(propertyId))
  };

  /// #718: the Worker (an identity relay) reads the address to look up, and
  /// any saved result, for `user`, who must have a role on the home.
  public query (msg) func relayFloodTarget(propertyId : Text, user : Principal) : async Result.Result<Types.FloodTarget, Types.Error> {
    if not isIdentityRelay(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let p = switch properties.get(propertyId) { case null { return #err(#NotFound) } case ?x { x } };
    if not checkAuthorized(propertyId, user, false) { return #err(#NotAuthorized) };
    #ok({ address = p.address; city = p.city; state = p.state; zipCode = p.zipCode; floodZone = floodZones.get(propertyId) })
  };

  /// #718: the Worker saves what FEMA's map shows for the address, for `user`,
  /// who must have a role on the home.
  public shared (msg) func relaySetFloodZone(propertyId : Text, user : Principal, input : Types.FloodZoneInput) : async Result.Result<Types.FloodZoneRecord, Types.Error> {
    if not isIdentityRelay(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, user, false) { return #err(#NotAuthorized) };
    switch FloodZone.validate(input) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let rec = FloodZone.toRecord(input, Time.now());
    floodZones.add(propertyId, rec);
    #ok(rec)
  };

  // ─── Property-tax years (#714) ────────────────────────────────────────────

  /// #714: save one tax year's values and exemption status, replacing that
  /// year if it's already saved. Owner and co-owners only; at most 60 years
  /// per home. Records what the owner enters; nothing is checked with the county.
  public shared (msg) func setPropertyTaxYear(propertyId : Text, input : Types.PropertyTaxYearInput) : async Result.Result<Types.PropertyTaxYear, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not hasFullControl(propertyId, msg.caller) { return #err(#NotAuthorized) };
    let y = PropertyTax.clean(input);
    switch PropertyTax.validate(y) { case ?why { return #err(#InvalidInput(why)) } case null {} };
    let existing = propertyTaxYears.get(propertyId) ?? [];
    let others = existing.filter(func(r : PropertyTax.Year) : Bool { r.year != y.year });
    if others.size() >= PropertyTax.MAX_YEARS {
      return #err(#InvalidInput("This home already has 60 tax years; delete an old one first"))
    };
    let rec = PropertyTax.toYear(y, Time.now());
    propertyTaxYears.add(propertyId, others.concat([rec]).sort(PropertyTax.newestFirst));
    #ok(rec)
  };

  /// #714: delete one saved tax year. Owner and co-owners only. Can't be undone.
  public shared (msg) func deletePropertyTaxYear(propertyId : Text, year : Nat) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not hasFullControl(propertyId, msg.caller) { return #err(#NotAuthorized) };
    let existing = propertyTaxYears.get(propertyId) ?? [];
    let kept = existing.filter(func(r : PropertyTax.Year) : Bool { r.year != year });
    if kept.size() == existing.size() { return #err(#NotFound) };
    if kept.size() == 0 { propertyTaxYears.remove(propertyId) } else { propertyTaxYears.add(propertyId, kept) };
    #ok(())
  };

  /// #714: the saved tax years, newest first. Owner and co-owners only.
  public query (msg) func getPropertyTaxYears(propertyId : Text) : async Result.Result<[Types.PropertyTaxYear], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not hasFullControl(propertyId, msg.caller) { return #err(#NotAuthorized) };
    #ok(propertyTaxYears.get(propertyId) ?? [])
  };

  /// #714: for the weekly Home Pulse email, each of `owner`'s active homes
  /// with tax years saved: the two newest years' exemption status and
  /// petition deadline (no values or notes). Notifiers and admins only.
  public query (msg) func getPulsePropertyTax(owner : Principal) : async Result.Result<[Types.PulsePropertyTax], Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let out = List.empty<Types.PulsePropertyTax>();
    for p in ownedBy(owner) {
      if p.isActive {
        switch propertyTaxYears.get(p.id) {
          case ?ys {
            let newest = ys.sliceToArray(0, Nat.min(ys.size(), PropertyTax.PULSE_YEARS));
            out.add({ propertyId = p.id; years = newest.map(PropertyTax.pulseYear) })
          }
          case null {}
        }
      }
    };
    #ok(out.toArray())
  }

}
