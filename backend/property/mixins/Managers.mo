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
import Types "../Types";

mixin (
  canisterIds : Types.CanisterIds,
  counters : Types.Counters,
  requireActive : Principal -> Result.Result<(), Types.Error>,
  properties : Map.Map<Text, Types.Property>,
  managerInvites : Map.Map<Text, Types.ManagerInvite>,
  managersMap : Map.Map<Text, [Types.PropertyManager]>,
  setManagers : (Text, [Types.PropertyManager]) -> (),
  homesByManager : Index.Index,
  owe : (Text, Int, Handover.Call) -> (),
  settleOwed : <system>?Text -> async* (),
  checkAuthorized : (Text, Principal, Bool) -> Bool,
  MAX_DESCRIPTION_CHARS : Nat,
  pushNotification : (Text, Principal, Text, Text) -> (),
  approvalsMap : Map.Map<Text, [Types.PendingApprovalRequest]>,
  isAdmin : Principal -> Bool,
  accessRoleOf : (Text, Principal) -> ?Types.AccessRole,
  propertyInvitesIdx : Map.Map<Text, [Text]>,
  dropInvite : (Text, Text) -> (),
  redactProperty : Types.Property -> Types.Property,
  ownerNotifs : Map.Map<Text, [Types.OwnerNotification]>,
  MAX_APPROVALS_PER_PROPERTY : Nat,
  isTrustedCanister : Principal -> Bool,
  managerTokenIdx : Map.Map<Text, Text>,
  blobToHex : Blob -> Text,
  NINETY_DAYS_NS : Int
) {
  // ─── Delegated Management ─────────────────────────────────────────────────
  //
  //  Flow:
  //   1. Owner calls inviteManager(propertyId, role, displayName).
  //      Returns a ManagerInvite with a bearer token.
  //      Owner shares the URL /manage/claim/<token> with the invitee.
  //   2. Invitee opens the URL, logs in, calls claimManagerRole(token).
  //      They are added to the property's managers list with the chosen role.
  //   3. Owner can later updateManagerRole(), removeManager(), or the manager
  //      can call resignAsManager().
  //   4. When a Manager-role user performs a significant write action, the
  //      frontend calls recordManagerActivity() to notify the owner.

  /// Step 1: owner generates a bearer-token invite for a manager.
  /// Overwrites any existing pending invite for the same property+role combination.
  public shared (msg) func inviteManager(
    propertyId : Text,
    role : Types.ManagerRole,
    displayName : Text,
    spendLimitCents : ?Nat
  ) : async Result.Result<Types.ManagerInvite, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };

    // Fetch randomness alongside the tier-gate check below (both awaits
    // happen before any property-specific read/write), so the ownership
    // check through the map writes further down still executes as one
    // atomic step with no new reentrancy window.
    let randBytes = await Random.blob();

    // ── Tier gate ────────────────────────────────────────────────────────────
    // Shared access (People) is Pro/Premium-only — mirrors the tier lookup in
    // registerProperty(). Existing managers/invites from before this gate keep
    // working; only granting a *new* invite is blocked on Free/Basic.
    let callerTier : Types.SubscriptionTier = if canisterIds.payCanisterId != "" {
      switch (await* Canisters.tierOf(canisterIds.payCanisterId, msg.caller)) {
        case #ok(t) { t }
        case #err(e) { return #err(e) } // payment didn't answer: #Unavailable
      }
    } else {
      #Free // payment canister not wired: no tier source, fail closed
    };
    switch callerTier {
      case #Pro {}
      case _ { return #err(#InvalidInput("Shared access is a Pro feature. Subscribe to Pro ($59/year) to invite a manager or viewer.")) }
    };

    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        if Text.size(displayName) == 0 { return #err(#InvalidInput("Display name is required.")) };

        let existingTokens = switch propertyInvitesIdx.get(propertyId) {
          case null { [] }
          case ?list { list }
        };
        // Drop any prior pending invite for this same role — only one pending
        // invite per role per property at a time.
        var keptTokens : [Text] = [];
        for t in existingTokens.values() {
          switch managerInvites.get(t) {
            case null {}
            case ?inv {
              if inv.role == role {
                managerInvites.remove(t);
                managerTokenIdx.remove(t)
              } else {
                keptTokens := keptTokens.concat([t])
              }
            }
          }
        };

        let now = Time.now();
        // Cryptographically random, unguessable bearer token — see the note
        // above initiateTransfer's token for why timestamp+counter isn't safe
        // here (possession of this token grants manager access to the property).
        let token : Text = "m-" # blobToHex(randBytes);

        let invite : Types.ManagerInvite = {
          propertyId;
          token;
          role;
          displayName;
          invitedBy = msg.caller;
          createdAt = now;
          expiresAt = now + NINETY_DAYS_NS;
          spendLimitCents
        };
        managerInvites.add(token, invite);
        managerTokenIdx.add(token, propertyId);
        propertyInvitesIdx.add(propertyId, keptTokens.concat([token]));
        #ok(invite)
      }
    }
  };

  /// Owner cancels a pending (not yet claimed) invite before it's accepted.
  public shared (msg) func cancelManagerInvite(
    propertyId : Text,
    token : Text
  ) : async Result.Result<(), Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        switch managerInvites.get(token) {
          case null { #err(#NotFound) }
          case ?invite {
            if invite.propertyId != propertyId { return #err(#NotFound) };
            dropInvite(propertyId, token);
            #ok(())
          }
        }
      }
    }
  };

  /// Owner lists all pending (not yet claimed) invites for a property,
  /// including ones past their expiry — the frontend shows those as expired
  /// rather than hiding them, so the owner knows to re-invite.
  public query (msg) func getPendingInvitesForProperty(
    propertyId : Text
  ) : async Result.Result<[Types.ManagerInvite], Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let tokens = switch propertyInvitesIdx.get(propertyId) {
          case null { [] }
          case ?list { list }
        };
        var invites : [Types.ManagerInvite] = [];
        for t in tokens.values() {
          switch managerInvites.get(t) {
            case null {}
            case ?inv { invites := invites.concat([inv]) }
          }
        };
        #ok(invites)
      }
    }
  };

  /// Step 2: invitee claims manager access using the bearer token.
  public shared (msg) func claimManagerRole(
    token : Text
  ) : async Result.Result<{ propertyId : Text; role : Types.ManagerRole }, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };

    switch managerInvites.get(token) {
      case null { #err(#NotFound) }
      case ?invite {
        if Time.now() > invite.expiresAt {
          dropInvite(invite.propertyId, token);
          return #err(#InvalidInput("Invite link has expired."))
        };
        switch properties.get(invite.propertyId) {
          case null { #err(#NotFound) }
          case ?prop {
            if prop.owner == msg.caller {
              return #err(#InvalidInput("You already own this property."))
            };
            // Prevent duplicates — remove existing entry for this principal if any
            let existing = switch managersMap.get(invite.propertyId) {
              case null { [] }
              case ?list { list }
            };
            let filtered = existing.filter(func(m) {
              m.principal != msg.caller
            });
            let newMgr : Types.PropertyManager = {
              principal = msg.caller;
              role = invite.role;
              displayName = invite.displayName;
              addedAt = Time.now();
              spendLimitCents = invite.spendLimitCents
            };
            setManagers(invite.propertyId, filtered.concat([newMgr]));
            // Consume the token
            dropInvite(invite.propertyId, token);
            // SA-8: someone removed earlier and invited back reads the jobs
            // they logged on the home again.
            owe(invite.propertyId, Time.now(), #JobAccess({ who = msg.caller; allowed = true }));
            await* settleOwed<system>(?invite.propertyId);
            #ok({ propertyId = invite.propertyId; role = invite.role })
          }
        }
      }
    }
  };

  /// Owner changes an existing manager's role and/or spend limit.
  public shared (msg) func updateManagerRole(
    propertyId : Text,
    managerPrincipal : Principal,
    newRole : Types.ManagerRole,
    newSpendLimitCents : ?Nat
  ) : async Result.Result<(), Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let existing = switch managersMap.get(propertyId) {
          case null { return #err(#NotFound) }
          case ?list { list }
        };
        // Check the manager exists before updating
        let found = existing.find(func(m) { m.principal == managerPrincipal });
        switch found {
          case null { return #err(#NotFound) }
          case _ {}
        };
        let updated = existing.map(func(m) {
          if m.principal == managerPrincipal {
            { m with role = newRole; spendLimitCents = newSpendLimitCents }
          } else { m }
        });
        setManagers(propertyId, updated);
        #ok(())
      }
    }
  };

  /// Owner removes a manager from a property.
  public shared (msg) func removeManager(
    propertyId : Text,
    managerPrincipal : Principal
  ) : async Result.Result<(), Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let existing = switch managersMap.get(propertyId) {
          case null { return #err(#NotFound) }
          case ?list { list }
        };
        let filtered = existing.filter(func(m) {
          m.principal != managerPrincipal
        });
        setManagers(propertyId, filtered);
        if filtered.size() < existing.size() { await* endJobAccess<system>(propertyId, managerPrincipal) };
        #ok(())
      }
    }
  };

  /// Manager voluntarily removes themselves.
  public shared (msg) func resignAsManager(
    propertyId : Text
  ) : async Result.Result<(), Types.Error> {
    let existing = switch managersMap.get(propertyId) {
      case null { return #err(#NotFound) }
      case ?list { list }
    };
    let filtered = existing.filter(func(m) {
      m.principal != msg.caller
    });
    if filtered.size() == existing.size() { return #err(#NotFound) };
    setManagers(propertyId, filtered);
    await* endJobAccess<system>(propertyId, msg.caller);
    #ok(())
  };

  /// SA-8 (security audit 2026-12-23): someone who no longer has a role on a
  /// home stops reading the jobs they logged there.
  private func endJobAccess<system>(propertyId : Text, who : Principal) : async* () {
    owe(propertyId, Time.now(), #JobAccess({ who; allowed = false }));
    await* settleOwed<system>(?propertyId)
  };

  /// Returns all properties where the caller has been granted manager access.
  public query (msg) func getMyManagedProperties() : async [{ property : Types.Property; role : Types.ManagerRole }] {
    let result = List.empty<{ property : Types.Property; role : Types.ManagerRole }>();
    for propId in Index.ids(homesByManager, msg.caller.toText()) {
      switch (properties.get(propId), managersMap.get(propId)) {
        case (?prop, ?mgrs) {
          for m in mgrs.values() {
            if m.principal == msg.caller { result.add({ property = prop; role = m.role }) }
          }
        }
        case _ {}
      }
    };
    result.toArray()
  };

  /// Returns the managers for a property.
  /// Only the owner may call this.
  public query (msg) func getPropertyManagers(propertyId : Text) : async Result.Result<[Types.PropertyManager], Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let mgrs = switch managersMap.get(propertyId) {
          case null { [] }
          case ?list { list }
        };
        #ok(mgrs)
      }
    }
  };

  /// Look up a pending manager invite by token — used by the claim page
  /// to display context before the invitee logs in (unauthenticated query).
  public query func getManagerInviteByToken(token : Text) : async ?Types.ManagerInvite {
    managerInvites.get(token)
  };

  /// The property behind a live manager invite, for the claim page. Same
  /// rules as getPropertyByTransferToken: token-gated, address included,
  /// identity/verification evidence blanked, null when unknown or expired.
  public query func getPropertyByManagerInviteToken(token : Text) : async ?Types.Property {
    switch managerInvites.get(token) {
      case null { null }
      case ?invite {
        if Time.now() > invite.expiresAt { return null };
        switch properties.get(invite.propertyId) {
          case null { null }
          case ?p { ?redactProperty(p) }
        }
      }
    }
  };

  private transient let MAX_JOB_ADDRESS_LOOKUPS : Nat = 50;

  /// Street addresses for the caller's own jobs (contractor views list jobs on
  /// other people's homes). For each job ID, the job canister is asked for the
  /// job as this (trusted) canister; the address is returned only when the
  /// caller is that job's homeowner, or its linked contractor once the
  /// homeowner has accepted the job (an unaccepted proposal reveals nothing: any
  /// contractor can propose a job on any property ID). Jobs the caller
  /// is not a party to, and unknown IDs, are left out. Capped at 50 IDs.
  /// Returns [] when the job canister is not wired (fail closed).
  public shared (msg) func getJobPropertyAddresses(jobIds : [Text]) : async [Types.JobPropertyAddress] {
    switch requireActive(msg.caller) { case #err(_) { return [] } case _ {} };
    let jid = switch canisterIds.jobCanisterId { case null { return [] } case ?j { j } };
    if jobIds.size() > MAX_JOB_ADDRESS_LOOKUPS { return [] };
    let jobActor = actor (jid.toText()) : actor {
      getJob : query (Text) -> async { #ok : { propertyId : Text; homeowner : Principal; contractor : ?Principal; status : { #Pending; #InProgress; #Completed; #Verified; #PendingHomeownerApproval; #RejectedByHomeowner } }; #err : Any }
    };
    // Start every lookup first, then await them, so the calls run concurrently.
    var pending : [async { #ok : { propertyId : Text; homeowner : Principal; contractor : ?Principal; status : { #Pending; #InProgress; #Completed; #Verified; #PendingHomeownerApproval; #RejectedByHomeowner } }; #err : Any }] = [];
    for id in jobIds.values() {
      pending := pending.concat([jobActor.getJob(id)])
    };
    var out : [Types.JobPropertyAddress] = [];
    var i = 0;
    for f in pending.values() {
      let jobId = jobIds[i];
      i += 1;
      let r = try { await f } catch _ { #err(()) };
      switch r {
        case #ok(j) {
          let accepted = switch j.status {
            case #PendingHomeownerApproval or #RejectedByHomeowner { false }
            case _ { true }
          };
          let isParty = j.homeowner == msg.caller or
            (accepted and (switch j.contractor { case ?c { c == msg.caller } case null { false } }));
          if isParty {
            // Read the property after the await (state may have changed).
            switch properties.get(j.propertyId) {
              case ?p {
                if p.isActive {
                  out := out.concat([{ jobId; propertyId = p.id; address = p.address }])
                }
              }
              case null {}
            }
          }
        }
        case #err(_) {}
      }
    };
    out
  };

  /// Called by a Manager-role user (via the frontend) after completing a
  /// significant write action to notify the property owner.
  public shared (msg) func recordManagerActivity(
    propertyId : Text,
    description : Text
  ) : async Result.Result<(), Types.Error> {
    if not checkAuthorized(propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Text.size(description) > MAX_DESCRIPTION_CHARS {
      return #err(#InvalidInput("description exceeds " # MAX_DESCRIPTION_CHARS.toText() # " characters"))
    };
    // Resolve manager's display name for the notification
    let managerName : Text = switch managersMap.get(propertyId) {
      case null { "A manager" }
      case ?mgrs {
        var found = "A manager";
        for m in mgrs.values() {
          if m.principal == msg.caller { found := m.displayName }
        };
        found
      }
    };
    pushNotification(propertyId, msg.caller, managerName, description);
    #ok(())
  };

  /// Returns unseen (and recently seen) owner notifications for a property.
  /// Newest first. Only the property owner may call this.
  public query (msg) func getOwnerNotifications(
    propertyId : Text
  ) : async Result.Result<[Types.OwnerNotification], Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let notifs = switch ownerNotifs.get(propertyId) {
          case null { [] }
          case ?list { list }
        };
        // Return newest first
        let sorted = notifs.sort(func(a, b) {
          if a.timestamp > b.timestamp { #less }
          else if a.timestamp < b.timestamp { #greater }
          else { #equal }
        });
        #ok(sorted)
      }
    }
  };

  /// Owner dismisses all notifications for a property (marks as seen + clears).
  public shared (msg) func dismissNotifications(
    propertyId : Text
  ) : async Result.Result<(), Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        ownerNotifs.add(propertyId, []);
        #ok(())
      }
    }
  };

  /// Called by a Manager who wants to spend above their limit (or a Viewer
  /// requesting an action they can't take directly). Sits in the owner's
  /// approval queue until respondToApproval() is called.
  public shared (msg) func requestApproval(
    propertyId : Text,
    description : Text,
    amountCents : Nat
  ) : async Result.Result<Nat, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err e } case _ {} };
    if not checkAuthorized(propertyId, msg.caller, false) { return #err(#NotAuthorized) };
    if Text.size(description) > MAX_DESCRIPTION_CHARS {
      return #err(#InvalidInput("description exceeds " # MAX_DESCRIPTION_CHARS.toText() # " characters"))
    };
    let pendingCount = switch approvalsMap.get(propertyId) {
      case null { 0 }
      case ?list { list.filter(func(a) { a.status == #Pending }).size() }
    };
    if pendingCount >= MAX_APPROVALS_PER_PROPERTY {
      return #err(#InvalidInput("Too many pending approval requests for this property"))
    };
    let requesterName : Text = switch managersMap.get(propertyId) {
      case null { "A manager" }
      case ?mgrs {
        var found = "A manager";
        for m in mgrs.values() {
          if m.principal == msg.caller { found := m.displayName }
        };
        found
      }
    };
    counters.approvalCounter := counters.approvalCounter + 1;
    let req : Types.PendingApprovalRequest = {
      id = counters.approvalCounter;
      propertyId;
      requestedBy = msg.caller;
      requesterName;
      description;
      amountCents;
      createdAt = Time.now();
      status = #Pending
    };
    let existing = switch approvalsMap.get(propertyId) {
      case null { [] }
      case ?list { list }
    };
    // M-5: once the history is full, drop the oldest resolved requests.
    var trimmed = existing;
    while trimmed.size() >= MAX_APPROVALS_PER_PROPERTY {
      var dropped = false;
      trimmed := trimmed.filter(func(a) {
        if not dropped and a.status != #Pending { dropped := true; false } else { true }
      });
      if not dropped { return #err(#InvalidInput("Too many pending approval requests for this property")) }
    };
    approvalsMap.add(propertyId, trimmed.concat([req]));
    pushNotification(propertyId, msg.caller, requesterName, "Requested approval: " # description);
    #ok(counters.approvalCounter)
  };

  /// Owner approves or declines a pending approval request.
  public shared (msg) func respondToApproval(
    propertyId : Text,
    approvalId : Nat,
    approve : Bool
  ) : async Result.Result<(), Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let existing = switch approvalsMap.get(propertyId) {
          case null { return #err(#NotFound) }
          case ?list { list }
        };
        let found = existing.find(func(a) { a.id == approvalId });
        switch found {
          case null { return #err(#NotFound) }
          case _ {}
        };
        let newStatus = if approve { #Approved } else { #Declined };
        let updated = existing.map(func(a) {
          if a.id == approvalId { { a with status = newStatus } } else { a }
        });
        approvalsMap.add(propertyId, updated);
        #ok(())
      }
    }
  };

  /// Returns all approval requests for a property (any status), newest first.
  /// Only the property owner may call this.
  public query (msg) func getApprovals(propertyId : Text) : async Result.Result<[Types.PendingApprovalRequest], Types.Error> {
    switch properties.get(propertyId) {
      case null { #err(#NotFound) }
      case ?prop {
        if prop.owner != msg.caller { return #err(#NotAuthorized) };
        let list = switch approvalsMap.get(propertyId) {
          case null { [] }
          case ?l { l }
        };
        let sorted = list.sort(func(a, b) {
          if a.createdAt > b.createdAt { #less }
          else if a.createdAt < b.createdAt { #greater }
          else { #equal }
        });
        #ok(sorted)
      }
    }
  };

  /// Public query: returns true if `caller` is the owner OR an authorised manager.
  /// `requireWrite` = true means #Viewer role is not sufficient.
  /// Called cross-canister by job, photo, quote, and maintenance canisters for auth checks.
  public query (msg) func isAuthorized(
    propertyId : Text,
    caller : Principal,
    requireWrite : Bool
  ) : async Bool {
    if not answersRoleLookup(msg.caller, caller) { return false };
    checkAuthorized(propertyId, caller, requireWrite)
  };

  /// X-6 (security review 2026-11-11): role lookups answer a person about
  /// themself, and admins and canisters (the sibling canisters ask on behalf
  /// of their callers) about anyone. A signed-in stranger can't probe who has
  /// a role on a home.
  private func answersRoleLookup(caller : Principal, about : Principal) : Bool {
    caller == about or isAdmin(caller) or isTrustedCanister(caller) or caller.isCanister()
  };

  /// Public query: the principal's role on a property, or null when the
  /// property doesn't exist. Finer-grained than isAuthorized — called
  /// cross-canister by bills, which hides mortgage entries from #Manager/#Viewer.
  public query (msg) func getAccessRole(propertyId : Text, principal : Principal) : async ?Types.AccessRole {
    if not answersRoleLookup(msg.caller, principal) { return null };
    accessRoleOf(propertyId, principal)
  };

  /// Most property ids getAccessRoles answers in one call; the rest come back null.
  private transient let MAX_ROLE_BATCH : Nat = 100;

  /// getAccessRole for many properties at once, in the same order. Lets job,
  /// bills and recurring answer "records for all my properties" with one
  /// cross-canister call instead of one per property.
  public query (msg) func getAccessRoles(propertyIds : [Text], principal : Principal) : async [?Types.AccessRole] {
    let answer = answersRoleLookup(msg.caller, principal);
    Array.tabulate(propertyIds.size(), func(i) {
      if answer and i < MAX_ROLE_BATCH { accessRoleOf(propertyIds[i], principal) } else { null }
    })
  }

}
