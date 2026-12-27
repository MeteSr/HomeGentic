/**
 * HomeGentic Auth Canister
 * Handles user registration, profiles, and role management.
 * Supports Homeowner, Contractor, Realtor, and Builder roles.
 */

import Char "mo:core/Char";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import RateLimit "../shared/RateLimit";
import Admin "../shared/Admin";
import Canisters "../shared/Canisters";
import Inspect "../shared/Inspect";
import Errors "../shared/Errors";
import Sha256 "../shared/Sha256";

actor class Auth(initDeployer : Principal) {

  // ─── Types ──────────────────────────────────────────────────────────────────

  /// User roles available in the HomeGentic platform
  public type UserRole = {
    #Homeowner;
    #Contractor;
    #Realtor;
    #Builder
  };

  /// Complete user profile stored on-chain
  public type UserProfile = {
    principal : Principal;
    role : UserRole;
    email : Text;
    phone : Text;
    createdAt : Int;
    updatedAt : Int;
    isActive : Bool;
    lastLoggedIn : ?Int; // null until first recordLogin() call
    onboardingComplete : ?Bool // null = never set (treat as false); upgrade-safe optional
  };

  public type RegisterArgs = {
    role : UserRole;
    email : Text;
    phone : Text
  };

  public type UpdateArgs = {
    email : Text;
    phone : Text
  };

  public type Metrics = {
    totalUsers : Nat;
    homeowners : Nat;
    contractors : Nat;
    realtors : Nat;
    builders : Nat;
    isPaused : Bool;
    errorsByMethod : [(Text, Nat)]
  };

  public type UserStats = {
    total : Nat;
    newToday : Nat;
    newThisWeek : Nat;
    activeThisWeek : Nat; // users with lastLoggedIn in the last 7 days
    homeowners : Nat;
    contractors : Nat;
    realtors : Nat;
    builders : Nat
  };

  public type Error = Errors.Common or {
    #AlreadyExists
  };

  // ─── Stable State (persists across upgrades) ─────────────────────────────────

  private var isPaused : Bool;
  private var pauseExpiryNs : ?Int;
  // initDeployer becomes the first admin at install time — no open window for
  // a first-caller race. A migration can't see the install argument, so the
  // actor body seeds it, once (see seedDeployer at the end of the actor); on
  // upgrade stable storage keeps the existing list.
  private var admins : [Principal];
  private var deployerSeeded : Bool;
  private var auditCanisterId : ?Principal;

  /// Per-principal update-call rate limiting (cycle-drain protection).
  private let updateCallLimits : Map.Map<Text, (Nat, Int)>;

  // ─── Stable State ────────────────────────────────────────────────────────────

  /// Map is stable directly (mo:core/Map uses a stable B-tree internally).
  /// No preupgrade serialisation required — eliminates the upgrade instruction-limit footgun.
  private let users : Map.Map<Principal, UserProfile>;
  private let errsByMethod : Map.Map<Text, Nat>;

  /// Voice-agent sessions: bearer token → owner. Lets the off-chain voice
  /// Worker learn which principal a request really comes from — the IC
  /// authenticates the issueAgentSession call, so only the owner can mint a
  /// token for itself. Up to MAX_LIVE_SESSIONS live tokens per principal (one
  /// per device; race-conditions audit R-1), the oldest dropped first.
  public type AgentSession = { owner : Principal; expiresAt : Int };
  /// Sessions keyed by the hex SHA-256 of the token, so canister state (which
  /// node operators can read) never holds a usable bearer token.
  private let agentSessionsByHash : Map.Map<Text, AgentSession>;
  /// Owner → hashes of their live tokens, oldest first.
  private let agentSessionHashesByOwner : Map.Map<Principal, [Text]>;
  private transient let AGENT_SESSION_TTL_NS : Int = 24 * 60 * 60 * 1_000_000_000;
  /// Live tokens one account may hold for each service (the Worker, and each
  /// ServiceAudience): enough for a phone, a tablet and a few browsers.
  private transient let MAX_LIVE_SESSIONS = 5;

  /// The off-chain services other than the voice Worker that accept a sign-in
  /// token. Each gets its own token (issueServiceSession), so a token taken
  /// from one service can't be replayed at another (security review
  /// 2026-11-11, X-7). Worker tokens stay in agentSessionsByHash above.
  public type ServiceAudience = { #notifications; #iotGateway };
  public type ServiceSession = { owner : Principal; expiresAt : Int; audience : ServiceAudience };
  /// Token hash → session, and "<principal>|<audience>" → hashes of the live
  /// tokens for that audience, oldest first (at most MAX_LIVE_SESSIONS).
  private let serviceSessionsByHash : Map.Map<Text, ServiceSession>;
  private let serviceSessionHashesByOwner : Map.Map<Text, [Text]>;

  /// Principals allowed to look up a user's email for notifications — the
  /// notification relay's identity (agents/notifications). Admin-managed.
  private var notifierEntries : [Principal];

  private func countError(method : Text) {
    let prev = errsByMethod.get(method).get(0);
    if prev < 999_999 {
      errsByMethod.add(method, prev + 1)
    }
  };

  // ─── Ingress Inspection ───────────────────────────────────────────────────────

  /// Refuse anonymous, empty and oversized ingress before it is charged
  /// (shared/Inspect.mo, cycle-drain CD-5). Each method keeps its own checks.
  system func inspect({
    caller : Principal;
    arg : Blob;
    msg : {
      #addAdmin : Any;
      #addNotifier : Any;
      #completeOnboarding : Any;
      #deleteMyData : Any;
      #getMetrics : Any;
      #getNotificationContact : Any;
      #getProfile : Any;
      #getPulseRecipients : Any;
      #getUserStats : Any;
      #hasRole : Any;
      #isAdminPrincipal : Any;
      #issueAgentSession : Any;
      #issueServiceSession : Any;
      #pause : Any;
      #recordLogin : Any;
      #register : Any;
      #removeAdmin : Any;
      #removeNotifier : Any;
      #resolveAgentSession : Any;
      #resolveServiceSession : Any;
      #revokeAgentSession : Any;
      #setAuditCanisterId : Any;
      #setUpdateRateLimit : Any;
      #unpause : Any;
      #updateProfile : Any
    }
  }) : Bool {
    // CD-19 (cycle-drain audit 2026-12-16; every plain query since 2026-12-17):
    // clients call these as queries, which cost us nothing. Sent as an update,
    // one would run on every replica at our expense, so it is refused here.
    // resolveAgentSession and resolveServiceSession stay open: the Worker and the IoT
    // gateway send them as updates on purpose, for a certified answer.
    switch msg {
      case (#getProfile _ or #hasRole _ or #getNotificationContact _ or #getPulseRecipients _
        or #isAdminPrincipal _ or #getUserStats _ or #getMetrics _) { return false }
      case _ {}
    };
    // A caller that has used its per-minute update allowance is refused before
    // the ingress fee is charged. The methods would refuse it anyway.
    if overUpdateLimit(caller) { return false };
    // CD-26: 64 KiB for methods that take free text, records or lists, 8 KiB
    // for the rest (scripts/ci/inspect-gate.mjs sorts them by parameter type).
    let max = switch msg {
      case #register(_) or #updateProfile(_) { Inspect.MAX_ARG_BYTES }
      case _ { Inspect.MAX_SMALL_ARG_BYTES }
    };
    Inspect.accept(caller, arg, max)
  };

  // ─── Private Helpers ─────────────────────────────────────────────────────────

  private func isAdmin(caller : Principal) : Bool {
    Admin.contains(admins, caller)
  };

  private func isNotifier(p : Principal) : Bool {
    Admin.contains(notifierEntries, p)
  };

  // ─── Rate Limit (cycle-drain protection) ────────────────────────────────────

  /// Admin-adjustable rate limit — default 30/min. Lower for tighter protection,
  /// raise for bulk-operation accounts, set to 0 to disable enforcement.
  private var maxUpdatesPerMin : Nat;

  /// Returns true and bumps the counter if the caller is under the 120/min limit.
  /// Admins are always exempt. Window resets after 60 s.
  private func tryConsumeUpdateSlot(caller : Principal) : Bool {
    if isAdmin(caller) { return true };
    RateLimit.tryConsume(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  /// Read-only twin of tryConsumeUpdateSlot for `system func inspect`: true
  /// when the caller has already used this minute's update allowance.
  private func overUpdateLimit(caller : Principal) : Bool {
    if isAdmin(caller) { return false };
    RateLimit.isOver(updateCallLimits, caller.toText(), Time.now(), maxUpdatesPerMin)
  };

  private func requireActive(caller : Principal) : Result.Result<(), Error> {
    if caller.isAnonymous() { return #err(#NotAuthorized) };
    if Admin.pausedNow(isPaused, pauseExpiryNs, Time.now()) { return #err(#Paused) };
    if not tryConsumeUpdateSlot(caller) {
      return #err(#RateLimited)
    };
    #ok(())
  };

  // ─── Admin Controls ───────────────────────────────────────────────────────────

  /// Set the update-call rate limit (admin only). Pass 0 to disable enforcement.
  public shared (msg) func setUpdateRateLimit(n : Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    maxUpdatesPerMin := n;
    #ok(())
  };

  /// Add a new admin principal (existing admin only — bootstrap is closed at install time)
  public shared (msg) func addAdmin(newAdmin : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    admins := Admin.add(admins, newAdmin);
    try { await auditLog("AdminAdded", ?newAdmin, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[auth] fire-and-forget call failed") };
    #ok(())
  };

  /// Remove an existing admin principal (existing admin only).
  public shared (msg) func removeAdmin(target : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    admins := Admin.remove(admins, target);
    try { await auditLog("AdminRemoved", ?target, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[auth] fire-and-forget call failed") };
    #ok(())
  };

  /// Pause the canister (admin only) — prevents all write operations
  public shared (msg) func pause(durationSeconds : ?Nat) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    isPaused := true;
    pauseExpiryNs := Admin.pauseExpiry(durationSeconds, Time.now());
    try { await auditLog("CanisterPaused", null, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[auth] fire-and-forget call failed") };
    #ok(())
  };

  /// Unpause the canister (admin only)
  public shared (msg) func unpause() : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    isPaused := false;
    pauseExpiryNs := null;
    try { await auditLog("CanisterUnpaused", null, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[auth] fire-and-forget call failed") };
    #ok(())
  };

  public shared (msg) func setAuditCanisterId(id : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    try { await auditLog("AuditCanisterSet", ?id, "caller=" # msg.caller.toText()) } catch _ { Debug.print("[auth] fire-and-forget call failed") };
    auditCanisterId := ?id;
    #ok(())
  };

  private func auditLog(action : Text, subject : ?Principal, detail : Text) : async () {
    await* Canisters.auditLog(auditCanisterId, "auth", action, subject, detail)
  };

  // ─── Validation Helpers ───────────────────────────────────────────────────────

  /// Returns a descriptive error message when the email is malformed, null when valid.
  /// Email is optional in auth (empty string is allowed); call only when non-empty.
  private func validateEmail(email : Text) : ?Text {
    if Text.size(email) > 254 {
      return ?"email exceeds 254 characters"
    };
    if not email.contains(#text "@") {
      return ?"email must contain @"
    };
    if email.contains(#text " ") {
      return ?"email must not contain spaces"
    };
    null
  };

  // ─── User Functions ───────────────────────────────────────────────────────────

  /// Register a new user with a role, email, and phone number
  public shared (msg) func register(args : RegisterArgs) : async Result.Result<UserProfile, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    let caller = msg.caller;

    if users.get(caller) != null {
      Debug.print("auth.register: already exists: " # caller.toText());
      countError("register");
      return #err(#AlreadyExists)
    };
    // Email and phone are optional; validate format only when provided
    if Text.size(args.phone) > 30 { return #err(#InvalidInput("phone exceeds 30 characters")) };
    if Text.size(args.email) > 0 {
      switch validateEmail(args.email) {
        case ?msg { return #err(#InvalidInput(msg)) }
        case null {}
      }
    };

    let now = Time.now();
    let profile : UserProfile = {
      principal = caller;
      role = args.role;
      email = args.email;
      phone = args.phone;
      createdAt = now;
      updatedAt = now;
      isActive = true;
      lastLoggedIn = null;
      onboardingComplete = null
    };

    users.add(caller, profile);
    #ok(profile)
  };

  /// Get the caller's profile
  public query (msg) func getProfile() : async Result.Result<UserProfile, Error> {
    switch users.get(msg.caller) {
      case null { #err(#NotFound) }
      case ?p { #ok(p) }
    }
  };

  /// Update the caller's email and phone
  public shared (msg) func updateProfile(args : UpdateArgs) : async Result.Result<UserProfile, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch users.get(msg.caller) {
      case null { #err(#NotFound) }
      case ?existing {
        if Text.size(args.phone) > 30 { return #err(#InvalidInput("phone exceeds 30 characters")) };
        if Text.size(args.email) > 0 {
          switch validateEmail(args.email) {
            case ?msg { return #err(#InvalidInput(msg)) }
            case null {}
          }
        };

        let updated : UserProfile = {
          principal = existing.principal;
          role = existing.role;
          email = args.email;
          phone = args.phone;
          createdAt = existing.createdAt;
          updatedAt = Time.now();
          isActive = existing.isActive;
          lastLoggedIn = existing.lastLoggedIn;
          onboardingComplete = existing.onboardingComplete
        };
        users.add(msg.caller, updated);
        #ok(updated)
      }
    }
  };

  /// Record the current time as the caller's last login.
  /// Called by the frontend immediately after reading the profile, so the
  /// profile read returns the *previous* session's timestamp for comparison.
  public shared (msg) func recordLogin() : async () {
    switch users.get(msg.caller) {
      case null {} // Not registered yet — ignore
      case ?existing {
        let updated : UserProfile = {
          principal = existing.principal;
          role = existing.role;
          email = existing.email;
          phone = existing.phone;
          createdAt = existing.createdAt;
          updatedAt = existing.updatedAt;
          isActive = existing.isActive;
          lastLoggedIn = ?Time.now();
          onboardingComplete = existing.onboardingComplete
        };
        users.add(msg.caller, updated)
      }
    }
  };

  /// Mark the caller's onboarding as complete so they are not redirected
  /// to the wizard on subsequent logins.
  public shared (msg) func completeOnboarding() : async () {
    switch users.get(msg.caller) {
      case null {} // Not registered yet — ignore
      case ?existing {
        let updated : UserProfile = {
          principal = existing.principal;
          role = existing.role;
          email = existing.email;
          phone = existing.phone;
          createdAt = existing.createdAt;
          updatedAt = existing.updatedAt;
          isActive = existing.isActive;
          lastLoggedIn = existing.lastLoggedIn;
          onboardingComplete = ?true
        };
        users.add(msg.caller, updated)
      }
    }
  };

  /// Check if the caller has a specific role
  public query (msg) func hasRole(role : UserRole) : async Bool {
    switch users.get(msg.caller) {
      case null { false }
      case ?p {
        switch (role, p.role) {
          case (#Homeowner, #Homeowner) { true }
          case (#Contractor, #Contractor) { true }
          case (#Realtor, #Realtor) { true }
          case (#Builder, #Builder) { true }
          case _ { false }
        }
      }
    }
  };

  // ─── Metrics ─────────────────────────────────────────────────────────────────

  // ─── Voice-agent sessions ────────────────────────────────────────────────────

  private func blobToHex(b : Blob) : Text {
    let hex = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'];
    var out = "";
    for byte in b.toArray().values() {
      let n = byte.toNat();
      out := out # hex[n / 16].toText() # hex[n % 16].toText()
    };
    out
  };

  /// `hashes` (oldest first) with `fresh` added: tokens no longer live are
  /// dropped through `drop`, then the oldest beyond MAX_LIVE_SESSIONS.
  private func withSession(hashes : [Text], fresh : Text, isLive : Text -> Bool, drop : Text -> ()) : [Text] {
    let live = hashes.filter(func(h : Text) : Bool { if isLive(h) { true } else { drop(h); false } });
    let excess : Int = live.size() + 1 - MAX_LIVE_SESSIONS;
    if excess > 0 {
      let cut = Int.abs(excess);
      for h in live.sliceToArray(0, cut).values() { drop(h) };
      live.sliceToArray(cut, live.size()).concat([fresh])
    } else { live.concat([fresh]) }
  };

  /// Drop every Worker token `owner` holds; returns how many were live entries.
  private func dropAgentSession(owner : Principal) : Nat {
    var removed = 0;
    for h in (agentSessionHashesByOwner.get(owner) ?? []).values() {
      if agentSessionsByHash.get(h) != null { agentSessionsByHash.remove(h); removed += 1 }
    };
    agentSessionHashesByOwner.remove(owner);
    removed
  };

  private func audienceText(a : ServiceAudience) : Text {
    switch a { case #notifications { "notifications" } case #iotGateway { "iotGateway" } }
  };

  private func serviceOwnerKey(owner : Principal, a : ServiceAudience) : Text {
    owner.toText() # "|" # audienceText(a)
  };

  private transient let ALL_AUDIENCES : [ServiceAudience] = [#notifications, #iotGateway];

  /// Drop the owner's service tokens; returns how many were removed.
  private func dropServiceSessions(owner : Principal) : Nat {
    var removed = 0;
    for a in ALL_AUDIENCES.values() {
      let key = serviceOwnerKey(owner, a);
      for h in (serviceSessionHashesByOwner.get(key) ?? []).values() {
        if serviceSessionsByHash.get(h) != null { serviceSessionsByHash.remove(h); removed += 1 }
      };
      serviceSessionHashesByOwner.remove(key)
    };
    removed
  };

  /// Issue a 24-hour voice-agent session token for the caller (registered
  /// users only). Earlier tokens keep working (each device holds its own), up
  /// to MAX_LIVE_SESSIONS; past that the oldest is dropped. The frontend sends it to the
  /// voice Worker, which resolves it back to the caller with
  /// resolveAgentSession — so the Worker never has to trust a principal the
  /// client merely asserts.
  public shared (msg) func issueAgentSession() : async Result.Result<{ token : Text; expiresAt : Int }, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if users.get(msg.caller) == null { return #err(#NotFound) };

    let token = "hgs_" # blobToHex(await Random.blob()); // 256 bits of IC randomness
    let now = Time.now();
    let expiresAt = now + AGENT_SESSION_TTL_NS;
    let tokenHash = Sha256.hexOfText(token);
    let hashes = withSession(
      agentSessionHashesByOwner.get(msg.caller) ?? [],
      tokenHash,
      func(h) { switch agentSessionsByHash.get(h) { case ?s { s.expiresAt > now } case null { false } } },
      func(h) { agentSessionsByHash.remove(h) }
    );
    agentSessionsByHash.add(tokenHash, { owner = msg.caller; expiresAt });
    agentSessionHashesByOwner.add(msg.caller, hashes);
    #ok({ token; expiresAt })
  };

  /// Issue a 24-hour token for one off-chain service (the notification relay
  /// or the IoT gateway). Like issueAgentSession, earlier tokens for that
  /// service keep working up to MAX_LIVE_SESSIONS, oldest dropped first. The service resolves it with resolveServiceSession; it is
  /// refused by every other service, the voice Worker included.
  public shared (msg) func issueServiceSession(audience : ServiceAudience) : async Result.Result<{ token : Text; expiresAt : Int }, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if users.get(msg.caller) == null { return #err(#NotFound) };

    let token = "hgs_" # blobToHex(await Random.blob()); // 256 bits of IC randomness
    let now = Time.now();
    let expiresAt = now + AGENT_SESSION_TTL_NS;
    let key = serviceOwnerKey(msg.caller, audience);
    let tokenHash = Sha256.hexOfText(token);
    let hashes = withSession(
      serviceSessionHashesByOwner.get(key) ?? [],
      tokenHash,
      func(h) { switch serviceSessionsByHash.get(h) { case ?s { s.expiresAt > now } case null { false } } },
      func(h) { serviceSessionsByHash.remove(h) }
    );
    serviceSessionsByHash.add(tokenHash, { owner = msg.caller; expiresAt; audience });
    serviceSessionHashesByOwner.add(key, hashes);
    #ok({ token; expiresAt })
  };

  /// Revoke the caller's sign-in tokens (e.g. on logout): the voice Worker's
  /// and every service token.
  public shared (msg) func revokeAgentSession() : async () {
    if msg.caller.isAnonymous() { return };
    ignore dropAgentSession(msg.caller);
    ignore dropServiceSessions(msg.caller)
  };

  // ─── Account deletion ───────────────────────────────────────────────────────

  /// Account deletion: removes everything this canister holds for the caller —
  /// the user profile, every sign-in token they own (voice Worker and services), and their
  /// rate-limit counter. Admin / notifier lists are left alone.
  /// Returns how many records were removed.
  public shared (msg) func deleteMyData() : async Result.Result<Nat, Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if msg.caller.isAnonymous() { return #err(#NotAuthorized) };
    let caller = msg.caller;
    var removed = 0;

    let hadProfile = users.get(caller) != null;
    if hadProfile {
      users.remove(caller);
      removed += 1
    };

    // The owner index lists the live tokens, but sweep the token map too in
    // case an older token for this owner was ever left behind. Sessions are
    // only issued to registered profiles, so a caller with neither a profile
    // nor a session skips the sweep (CD-6: anyone can call this).
    let tokens = if not hadProfile and agentSessionHashesByOwner.get(caller) == null { [] } else { agentSessionsByHash.entries()
      .filter(func((_, s) : (Text, AgentSession)) : Bool { Principal.equal(s.owner, caller) })
      .map(func((t, _) : (Text, AgentSession)) : Text { t })
      .toArray() };
    for t in tokens.values() {
      agentSessionsByHash.remove(t);
      removed += 1
    };
    removed += dropAgentSession(caller);
    removed += dropServiceSessions(caller);

    updateCallLimits.remove(caller.toText());
    #ok(removed)
  };

  // ─── Notification contact ───────────────────────────────────────────────────

  /// Allow a principal (the notification relay's identity) to look up emails.
  public shared (msg) func addNotifier(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    notifierEntries := Admin.add(notifierEntries, p);
    #ok(())
  };

  public shared (msg) func removeNotifier(p : Principal) : async Result.Result<(), Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    notifierEntries := Admin.remove(notifierEntries, p);
    #ok(())
  };

  /// The email address a user registered with, so the relay can send the
  /// notification emails they opted into. Notifiers and admins only; null for
  /// an unknown principal, an inactive account or an empty address.
  public query (msg) func getNotificationContact(p : Principal) : async Result.Result<?{ email : Text }, Error> {
    if not isNotifier(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    switch users.get(p) {
      case ?u {
        if not u.isActive or Text.size(u.email) == 0 { #ok(null) } else { #ok(?{ email = u.email }) }
      }
      case null { #ok(null) }
    }
  };

  /// Homeowners to send the weekly Home Pulse email to: active accounts with
  /// an email address, in principal order, after `after` (exclusive), at most
  /// `limit` (capped at 200) per page. Notifiers and admins only. Whether each
  /// one wants the email is the relay's preference, not stored here.
  public query (msg) func getPulseRecipients(after : ?Principal, limit : Nat) : async Result.Result<[{ principal : Principal; email : Text }], Error> {
    if not isNotifier(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    let cap = if limit == 0 or limit > 200 { 200 } else { limit };
    let iter = switch after {
      case ?a { users.entriesFrom(a) }
      case null { users.entries() }
    };
    let out = List.empty<{ principal : Principal; email : Text }>();
    label scan for (p, u) in iter {
      if out.size() >= cap { break scan };
      if after == ?p { continue scan };
      if u.role == #Homeowner and u.isActive and Text.size(u.email) > 0 {
        out.add({ principal = p; email = u.email })
      }
    };
    #ok(out.toArray())
  };

  /// The principal a live session token belongs to, or null if the token is
  /// unknown or expired. The token itself is the secret, so this is public.
  public query func resolveAgentSession(token : Text) : async ?Principal {
    switch agentSessionsByHash.get(Sha256.hexOfText(token)) {
      case ?s { if s.expiresAt > Time.now() { ?s.owner } else { null } }
      case null { null }
    }
  };

  /// The principal a live service token belongs to, or null if the token is
  /// unknown, expired, or was issued for a different service. Public like
  /// resolveAgentSession: the token itself is the secret.
  public query func resolveServiceSession(token : Text, audience : ServiceAudience) : async ?Principal {
    switch serviceSessionsByHash.get(Sha256.hexOfText(token)) {
      case ?s { if s.audience == audience and s.expiresAt > Time.now() { ?s.owner } else { null } }
      case null { null }
    }
  };

  /// Whether `p` is on this canister's admin list. Lets the admin dashboard
  /// show a "not an admin" state instead of zeroed metrics (same shape as
  /// payment/property isAdminPrincipal).
  public query func isAdminPrincipal(p : Principal) : async Bool {
    isAdmin(p)
  };

  /// Time-based user stats — new signups and engagement for the admin dashboard.
  /// Appendix D #9: admin-only; any other caller gets all-zero stats.
  public query (msg) func getUserStats() : async UserStats {
    if not isAdmin(msg.caller) {
      return {
        total = 0;
        newToday = 0;
        newThisWeek = 0;
        activeThisWeek = 0;
        homeowners = 0;
        contractors = 0;
        realtors = 0;
        builders = 0
      }
    };
    let now = Time.now();
    let dayNs : Int = 24 * 60 * 60 * 1_000_000_000;
    let weekNs : Int = 7 * dayNs;

    var total = 0;
    var newToday = 0;
    var newThisWeek = 0;
    var activeThisWeek = 0;
    var homeowners = 0;
    var contractors = 0;
    var realtors = 0;
    var builders = 0;

    for profile in users.values() {
      total += 1;
      if now - profile.createdAt <= dayNs { newToday += 1 };
      if now - profile.createdAt <= weekNs { newThisWeek += 1 };
      switch profile.lastLoggedIn {
        case ?t { if now - t <= weekNs { activeThisWeek += 1 } }
        case null {}
      };
      switch profile.role {
        case #Homeowner { homeowners += 1 }
        case #Contractor { contractors += 1 }
        case #Realtor { realtors += 1 }
        case #Builder { builders += 1 }
      }
    };

    { total; newToday; newThisWeek; activeThisWeek; homeowners; contractors; realtors; builders }
  };

  /// Return platform-level metrics (public read)
  public query func getMetrics() : async Metrics {
    var homeowners = 0;
    var contractors = 0;
    var realtors = 0;
    var builders = 0;

    for profile in users.values() {
      switch profile.role {
        case #Homeowner { homeowners += 1 }
        case #Contractor { contractors += 1 }
        case #Realtor { realtors += 1 }
        case #Builder { builders += 1 }
      }
    };

    {
      totalUsers = users.size();
      homeowners;
      contractors;
      realtors;
      builders;
      isPaused;
      errorsByMethod = errsByMethod.entries().toArray()
    }
  };

  // ─── Sibling canister IDs (M-5) ─────────────────────────────────────────────

  /// Re-read sibling IDs from icp-cli's PUBLIC_CANISTER_ID:<name> variables;
  /// see Canisters.envId. Runs on install and on every upgrade.
  func syncCanisterIds<system>() {
    auditCanisterId := Canisters.envPrincipal<system>("audit", auditCanisterId)
  };
  syncCanisterIds<system>();

  /// The install argument is the first admin. Runs on install and on every
  /// upgrade, but only the first run does anything, so an upgrade's argument
  /// never adds an admin and a deployer that removed itself stays removed.
  if not deployerSeeded {
    admins := [initDeployer];
    deployerSeeded := true
  }
}
