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
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  properties : Map.Map<Text, Types.Property>,
  checkAuthorized : (Text, Principal, Bool) -> Bool,
  moveInPlans : Map.Map<Text, MoveIn.Plan>,
  systemYears : Map.Map<Text, [SystemYears.SystemYear]>,
  readNotifierEntries : () -> [Principal],
  ownedBy : Principal -> Iter.Iter<Types.Property>,
  readMoveInTaskCounter : () -> Nat,
  writeMoveInTaskCounter : Nat -> (),
  isAdmin : Principal -> Bool,
  readIsPaused : () -> Bool,
  writeIsPaused : Bool -> (),
  readPauseExpiryNs : () -> ?Int,
  writePauseExpiryNs : ?Int -> (),
  auditLog : (Text, ?Principal, Text) -> async (),
  currentYear : () -> Nat,
  houseGuides : Map.Map<Text, HouseGuide.HouseGuide>
) {
  // ─── Move-in plan (#712) ──────────────────────────────────────────────────

  /// The plan on a home the caller can change, or the error to return.
  private func writablePlan(propertyId : Text, caller : Principal) : Result.Result<MoveIn.Plan, Types.Error> {
    switch requireActive(caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, caller, true) { return #err(#NotAuthorized) };
    switch moveInPlans.get(propertyId) { case null { #err(#NotFound) } case ?p { #ok(p) } }
  };

  /// #712: start a move-in plan on the home, or return the one it has. Needs
  /// write access. A buyer who claims a home gets one without asking.
  public shared (msg) func startMoveInPlan(propertyId : Text) : async Result.Result<Types.MoveInPlan, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    switch moveInPlans.get(propertyId) {
      case ?p { #ok(p) }
      case null {
        let p = MoveIn.fresh(Time.now());
        moveInPlans.add(propertyId, p);
        #ok(p)
      }
    }
  };

  // ─── System install years ─────────────────────────────────────────────────

  /// Replace the year each main system was installed (an empty list clears
  /// them). Needs write access. Each year must fall between the year the
  /// house was built and this year; a system appears at most once.
  public shared (msg) func setSystemYears(propertyId : Text, years : [Types.SystemYear]) : async Result.Result<[Types.SystemYear], Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let p = switch properties.get(propertyId) { case null { return #err(#NotFound) } case ?p { p } };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    switch SystemYears.validate(years, p.yearBuilt, currentYear()) {
      case ?why { return #err(#InvalidInput(why)) }
      case null {}
    };
    if years.size() == 0 { systemYears.remove(propertyId) } else { systemYears.add(propertyId, years) };
    #ok(years)
  };

  /// The system install years saved on the home ([] when none). Anyone with
  /// a role on the home and admins.
  public query (msg) func getSystemYears(propertyId : Text) : async Result.Result<[Types.SystemYear], Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(systemYears.get(propertyId) ?? [])
  };

  /// First-week emails and the Home Pulse: when each of `owner`'s active
  /// homes was added, its system install years, and whether the house guide
  /// says where the water shutoff is (not what it says). Notifiers and admins only.
  public query (msg) func getPulseSetup(owner : Principal) : async Result.Result<[Types.PulseSetup], Types.Error> {
    if not Admin.contains(readNotifierEntries(), msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(ownedBy(owner).filter(func(p : Types.Property) : Bool { p.isActive }).map(func(p : Types.Property) : Types.PulseSetup {
      {
        propertyId = p.id;
        addedAt = p.createdAt;
        systemYears = systemYears.get(p.id) ?? [];
        hasShutoffs = switch houseGuides.get(p.id) { case ?g { g.waterShutoff != "" } case null { false } }
      }
    }).toArray())
  };

  /// #712: the home's move-in plan, or null. Anyone with a role on the home and admins.
  public query (msg) func getMoveInPlan(propertyId : Text) : async Result.Result<?Types.MoveInPlan, Types.Error> {
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, false) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok(moveInPlans.get(propertyId))
  };

  /// #712: mark a step (or a task, by its id) done or not done.
  public shared (msg) func setMoveInStep(propertyId : Text, stepId : Text, done : Bool) : async Result.Result<Types.MoveInPlan, Types.Error> {
    if not MoveIn.isStepId(stepId) { return #err(#InvalidInput("That step doesn't exist")) };
    let plan = switch writablePlan(propertyId, msg.caller) { case #err(e) { return #err(e) } case #ok(p) { p } };
    if done and plan.doneSteps.size() >= MoveIn.MAX_DONE and plan.doneSteps.find(func s = s == stepId) == null {
      return #err(#InvalidInput("This plan has too many finished steps"))
    };
    let next = MoveIn.mark(plan, stepId, done, Time.now());
    moveInPlans.add(propertyId, next);
    #ok(next)
  };

  /// #712: add tasks the owner reviewed (usually from the purchase
  /// inspection). 1 to 25 per call, at most 60 on a plan.
  public shared (msg) func addMoveInTasks(propertyId : Text, inputs : [Types.MoveInTaskInput]) : async Result.Result<Types.MoveInPlan, Types.Error> {
    let plan = switch writablePlan(propertyId, msg.caller) { case #err(e) { return #err(e) } case #ok(p) { p } };
    if inputs.size() == 0 { return #err(#InvalidInput("Choose at least one task to add")) };
    if inputs.size() > MoveIn.MAX_TASKS_PER_CALL { return #err(#InvalidInput("Add up to 25 tasks at a time")) };
    if plan.tasks.size() + inputs.size() > MoveIn.MAX_TASKS {
      return #err(#InvalidInput("A move-in plan can hold up to 60 tasks; delete some first"))
    };
    let cleaned = inputs.map(MoveIn.clean);
    for t in cleaned.values() {
      switch MoveIn.validate(t) { case ?why { return #err(#InvalidInput(why)) } case null {} }
    };
    let now = Time.now();
    let added = cleaned.map(func(t : MoveIn.TaskInput) : MoveIn.Task {
      writeMoveInTaskCounter(readMoveInTaskCounter() + 1);
      { id = "mt-" # readMoveInTaskCounter().toText(); title = t.title; detail = t.detail; area = t.area; urgency = t.urgency; createdAt = now }
    });
    let next = { plan with tasks = plan.tasks.concat(added); updatedAt = now };
    moveInPlans.add(propertyId, next);
    #ok(next)
  };

  /// #712: delete a task from the plan (and its tick).
  public shared (msg) func deleteMoveInTask(propertyId : Text, taskId : Text) : async Result.Result<Types.MoveInPlan, Types.Error> {
    let plan = switch writablePlan(propertyId, msg.caller) { case #err(e) { return #err(e) } case #ok(p) { p } };
    if plan.tasks.find(func(t : MoveIn.Task) : Bool { t.id == taskId }) == null { return #err(#NotFound) };
    let now = Time.now();
    let next = MoveIn.mark({ plan with tasks = plan.tasks.filter(func(t : MoveIn.Task) : Bool { t.id != taskId }) }, taskId, false, now);
    moveInPlans.add(propertyId, next);
    #ok(next)
  };

  /// #712: end the move-in plan (removes it). Needs write access.
  public shared (msg) func endMoveInPlan(propertyId : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if properties.get(propertyId) == null { return #err(#NotFound) };
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    moveInPlans.remove(propertyId);
    #ok(())
  };

  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIsPaused(true);
    writePauseExpiryNs(Admin.pauseExpiry(durationSeconds, Time.now()));
    try { await auditLog("CanisterPaused", null, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func unpause() : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeIsPaused(false);
    writePauseExpiryNs(null);
    try { await auditLog("CanisterUnpaused", null, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[property] fire-and-forget call failed") };
    #ok(())
  }

}
