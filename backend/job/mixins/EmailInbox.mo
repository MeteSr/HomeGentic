import Char "mo:core/Char";
import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Debug "mo:core/Debug";
import Int "mo:core/Int";
import Map "mo:core/Map";
import Iter "mo:core/Iter";
import Set "mo:core/Set";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Nat32 "mo:core/Nat32";
import Option "mo:core/Option";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Runtime "mo:core/Runtime";
import ServiceTypes "../../shared/ServiceType";
import Notify "../../shared/Notify";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Score "../../shared/Score";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import Errors "../../shared/Errors";
import ApiDoc "../ApiDoc";
import Oql "../../shared/Oql";
import LocalCosts "../LocalCosts";
import JobOql "../JobOql";
import OqlMixin "../mixins/Oql";
import PermitCloseoutMixin "../mixins/PermitCloseout";
import SensorJobsMixin "../mixins/SensorJobs";
import AdminMixin "../mixins/Admin";
import SubcontractorImportMixin "../mixins/SubcontractorImport";
import InvitesMixin "../mixins/Invites";
import ProposalsMixin "../mixins/Proposals";
import Types "../Types";

mixin (
  requireActive : Principal -> Result.Result<(), Types.Error>,
  inboxByOwner : Map.Map<Text, Text>,
  inboxTokens : Map.Map<Text, Principal>,
  draftsOf : Principal -> [Types.EmailDraft],
  isNotifier : Principal -> Bool,
  inboxDayCounts : Map.Map<Text, (Int, Nat)>,
  emailDrafts : Map.Map<Text, Types.EmailDraft>,
  isAdmin : Principal -> Bool,
  readInboxRelayEntries : () -> [Principal],
  writeInboxRelayEntries : [Principal] -> (),
  calendarFeeds : Map.Map<Text, Types.CalendarFeed>,
  calendarFeedTokens : Map.Map<Text, Principal>,
  forgetCalendarFeed : Principal -> Bool,
  draftsByOwner : Index.Index,
  newJobId : () -> async Text,
  draftIndexes : [Index.Keyed<Types.EmailDraft>],
  readIsPaused : () -> Bool,
  MAX_JOB_AMOUNT_CENTS : Nat,
  readPauseExpiryNs : () -> ?Int
) {
  // ─── Email inbox: forwarded invoices become draft jobs ─────────────────────
  //
  // Each homeowner can get a private forwarding address (h-<token>@<inbox
  // domain>). Mail sent there reaches the voice Worker's email handler, which
  // reads the invoice and calls relayAddEmailDraft. A draft is not a job: it
  // sits in getMyEmailDrafts until the homeowner logs it (createJob, then
  // dismissEmailDraft) or dismisses it. New stable vars only (no change to
  // stored record types).

  private transient let MAX_OPEN_DRAFTS : Nat = 50;
  private transient let MAX_DRAFTS_PER_DAY : Nat = 30;

  private func newInboxToken() : async Text {
    let b = (await Random.blob()).toArray();
    let HEX = "0123456789abcdef".chars().toArray();
    var out = "";
    var i = 0;
    while i < 10 and i < b.size() {
      let n = b[i].toNat();
      out #= HEX[n / 16].toText() # HEX[n % 16].toText();
      i += 1
    };
    out
  };

  private func clip(t : Text, n : Nat) : Text {
    if t.size() <= n { t } else { Text.fromIter(t.chars().take(n)) }
  };

  /// The caller's forwarding token, created on first call. The address is
  /// "h-" # token # "@" # the inbox domain (the frontend knows the domain).
  public shared (msg) func getMyInboxToken() : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch inboxByOwner.get(msg.caller.toText()) {
      case ?t { return #ok(t) }
      case null {}
    };
    let t = await newInboxToken();
    // Re-check after the await: a concurrent call may have created one.
    switch inboxByOwner.get(msg.caller.toText()) {
      case ?existing { return #ok(existing) }
      case null {}
    };
    inboxTokens.add(t, msg.caller);
    inboxByOwner.add(msg.caller.toText(), t);
    #ok(t)
  };

  /// Replace the caller's forwarding address; mail to the old one is dropped.
  public shared (msg) func resetMyInboxToken() : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let t = await newInboxToken();
    switch inboxByOwner.get(msg.caller.toText()) {
      case ?old { inboxTokens.remove(old) }
      case null {}
    };
    inboxTokens.add(t, msg.caller);
    inboxByOwner.add(msg.caller.toText(), t);
    #ok(t)
  };

  /// Inbox relay only: would relayAddEmailDraft accept mail for `token` now?
  /// The Worker asks before it spends a model call on a message (H-2,
  /// 2026-10-28 audit), so mail to made-up or full inboxes costs nothing.
  public query (msg) func relayCheckInboxToken(token : Text) : async Types.InboxCheck {
    if not Admin.contains(readInboxRelayEntries(), msg.caller) { return #unknown };
    let owner = switch inboxTokens.get(token) { case ?o { o } case null { return #unknown } };
    if Index.count(draftsByOwner, owner.toText()) >= MAX_OPEN_DRAFTS { return #full };
    let day = Time.now() / 86_400_000_000_000;
    switch inboxDayCounts.get(owner.toText()) {
      case ?(d, n) { if d == day and n >= MAX_DRAFTS_PER_DAY { return #full } }
      case null {}
    };
    #accepting
  };

  /// Inbox relay (the voice Worker) only: file a draft for the owner of
  /// `token`. #NotFound for an unknown token; #InvalidInput when the owner
  /// has too many open drafts or hit today's cap.
  public shared (msg) func relayAddEmailDraft(token : Text, input : Types.EmailDraftInput) : async Result.Result<Text, Types.Error> {
    if not Admin.contains(readInboxRelayEntries(), msg.caller) { return #err(#NotAuthorized) };
    if Admin.pausedNow(readIsPaused(), readPauseExpiryNs(), Time.now()) { return #err(#Paused) };
    let owner = switch inboxTokens.get(token) { case ?o { o } case null { return #err(#NotFound) } };
    if Index.count(draftsByOwner, owner.toText()) >= MAX_OPEN_DRAFTS { return #err(#InvalidInput("too many open drafts")) };
    let day = Time.now() / 86_400_000_000_000;
    let (d, n) = inboxDayCounts.get(owner.toText()).get((day, 0));
    let today = if d == day { n } else { 0 };
    if today >= MAX_DRAFTS_PER_DAY { return #err(#InvalidInput("daily draft limit reached")) };
    if input.amountCents > MAX_JOB_AMOUNT_CENTS { return #err(#InvalidInput("amount too large")) };
    let id = await newJobId();
    // State may have changed during the await (token reset, account deleted).
    switch inboxTokens.get(token) { case ?o { if o != owner { return #err(#NotFound) } } case null { return #err(#NotFound) } };
    if Index.count(draftsByOwner, owner.toText()) >= MAX_OPEN_DRAFTS { return #err(#InvalidInput("too many open drafts")) };
    let todayNow = switch inboxDayCounts.get(owner.toText()) { case ?(d2, n2) { if d2 == day { n2 } else { 0 } } case null { 0 } };
    if todayNow >= MAX_DRAFTS_PER_DAY { return #err(#InvalidInput("daily draft limit reached")) };
    Index.put(emailDrafts, draftIndexes, id, {
      id;
      owner;
      receivedAt = Time.now();
      fromAddress = clip(input.fromAddress, 200);
      subject = clip(input.subject, 200);
      title = clip(input.title, 120);
      serviceType = clip(input.serviceType, 40);
      contractorName = clip(input.contractorName, 120);
      amountCents = input.amountCents;
      completedDate = clip(input.completedDate, 10);
      warrantyMonths = Nat.min(input.warrantyMonths, 600);
      description = clip(input.description, 1000)
    });
    inboxDayCounts.add(owner.toText(), (day, todayNow + 1));
    #ok(id)
  };

  /// The caller's open drafts, newest first.
  public query (msg) func getMyEmailDrafts() : async [Types.EmailDraft] {
    draftsOf(msg.caller).sort(func(a : Types.EmailDraft, b : Types.EmailDraft) : { #less; #equal; #greater } {
      Int.compare(b.receivedAt, a.receivedAt)
    })
  };

  /// Notifiers (the first-week tips) and admins: has `owner` ever had an
  /// invoice filed from their forwarding address, and how many drafts are
  /// open. "Ever" survives logging or dismissing the draft; deleteMyData
  /// forgets it.
  public query (msg) func getInboxActivity(owner : Principal) : async Result.Result<Types.InboxActivity, Types.Error> {
    if not isNotifier(msg.caller) and not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    #ok({
      forwarded = inboxDayCounts.get(owner.toText()) != null;
      openDrafts = Index.count(draftsByOwner, owner.toText())
    })
  };

  /// Remove one of the caller's drafts (after logging it as a job, or to discard it).
  public shared (msg) func dismissEmailDraft(id : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch emailDrafts.get(id) {
      case ?d { if d.owner != msg.caller { return #err(#NotFound) } }
      case null { return #err(#NotFound) }
    };
    Index.delete(emailDrafts, draftIndexes, id);
    #ok(())
  };

  public shared (msg) func addInboxRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeInboxRelayEntries(Admin.add(readInboxRelayEntries(), p));
    #ok(())
  };

  public shared (msg) func removeInboxRelay(p : Principal) : async Result.Result<(), Types.Error> {
    if not isAdmin(msg.caller) { return #err(#NotAuthorized) };
    writeInboxRelayEntries(Admin.remove(readInboxRelayEntries(), p));
    #ok(())
  };

  // ── Calendar feed (#717) ─────────────────────────────────────────────────
  //
  // A private subscribe link per owner. The app publishes the owner's dated
  // events (maintenance tasks, warranty ends, recurring visits) here, and the
  // voice Worker serves them as an .ics file at /calendar/<token>.ics after
  // reading them with getCalendarFeed. The token is the credential, like
  // getJobByInviteToken: anyone with the link can read the feed, and the app
  // says so. New stable maps with inline initializers; no stored type changes.

  private transient let MAX_CALENDAR_EVENTS : Nat = 100;

  private func newCalendarToken() : async Text {
    let b = (await Random.blob()).toArray();
    let HEX = "0123456789abcdef".chars().toArray();
    var out = "";
    var i = 0;
    while i < 16 and i < b.size() {
      let n = b[i].toNat();
      out #= HEX[n / 16].toText() # HEX[n % 16].toText();
      i += 1
    };
    out
  };

  private func digitsAt(cs : [Char], from : Nat, len : Nat) : ?Nat {
    var n = 0;
    var i = from;
    while i < from + len {
      let c = cs[i];
      if c < '0' or c > '9' { return null };
      n := n * 10 + (c.toNat32() - '0'.toNat32()).toNat();
      i += 1
    };
    ?n
  };

  /// YYYY-MM-DD with a month 1-12 and a day 1-31 (the writer drops impossible days).
  private func isCalendarDate(t : Text) : Bool {
    let cs = t.chars().toArray();
    if cs.size() != 10 or cs[4] != '-' or cs[7] != '-' { return false };
    switch (digitsAt(cs, 0, 4), digitsAt(cs, 5, 2), digitsAt(cs, 8, 2)) {
      case (?_, ?m, ?d) { m >= 1 and m <= 12 and d >= 1 and d <= 31 }
      case _ { false }
    }
  };

  /// "" or FREQ=… followed by ;KEY=VALUE parts, upper-case letters, digits, = ; , only.
  private func isCalendarRrule(t : Text) : Bool {
    if t == "" { return true };
    if t.size() > 100 or not t.startsWith(#text "FREQ=") { return false };
    for c in t.chars() {
      let ok = (c >= 'A' and c <= 'Z') or (c >= '0' and c <= '9') or c == '=' or c == ';' or c == ',';
      if not ok { return false }
    };
    true
  };

  private func feedStatus(f : Types.CalendarFeed) : Types.CalendarFeedStatus {
    { token = f.token; version = f.version; eventCount = f.events.size(); updatedAt = f.updatedAt }
  };

  /// The caller's calendar link, or null when it's off.
  public query (msg) func getMyCalendarFeed() : async ?Types.CalendarFeedStatus {
    switch calendarFeeds.get(msg.caller.toText()) {
      case ?f { ?feedStatus(f) }
      case null { null }
    }
  };

  /// Turns the caller's calendar link on (or returns the one they have).
  public shared (msg) func enableMyCalendarFeed() : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    switch calendarFeeds.get(msg.caller.toText()) { case ?f { return #ok(f.token) } case null {} };
    let t = await newCalendarToken();
    // Re-check after the await: a concurrent call may have turned it on.
    switch calendarFeeds.get(msg.caller.toText()) { case ?f { return #ok(f.token) } case null {} };
    calendarFeedTokens.add(t, msg.caller);
    calendarFeeds.add(msg.caller.toText(), { token = t; version = ""; events = []; updatedAt = 0 });
    #ok(t)
  };

  /// A new link for the caller's feed; the old link stops working. Events are kept.
  public shared (msg) func resetMyCalendarFeed() : async Result.Result<Text, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if calendarFeeds.get(msg.caller.toText()) == null { return #err(#NotFound) };
    let t = await newCalendarToken();
    let f = switch calendarFeeds.get(msg.caller.toText()) { case ?f { f } case null { return #err(#NotFound) } };
    calendarFeedTokens.remove(f.token);
    calendarFeedTokens.add(t, msg.caller);
    calendarFeeds.add(msg.caller.toText(), { f with token = t });
    #ok(t)
  };

  /// Turns the caller's calendar link off and deletes the published events.
  public shared (msg) func disableMyCalendarFeed() : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    if not forgetCalendarFeed(msg.caller) { return #err(#NotFound) };
    #ok(())
  };

  /// Replaces the events behind the caller's link (at most 100). #NotFound when the link is off.
  public shared (msg) func publishMyCalendarEvents(version : Text, events : [Types.CalendarEvent]) : async Result.Result<Nat, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };
    let f = switch calendarFeeds.get(msg.caller.toText()) { case ?f { f } case null { return #err(#NotFound) } };
    if events.size() > MAX_CALENDAR_EVENTS { return #err(#InvalidInput("A calendar holds at most 100 events")) };
    for e in events.values() {
      if e.uid == "" { return #err(#InvalidInput("Every calendar event needs an id")) };
      if not isCalendarDate(e.date) { return #err(#InvalidInput("Calendar dates must be written YYYY-MM-DD")) };
      if not isCalendarRrule(e.rrule) { return #err(#InvalidInput("That repeat rule isn't supported")) }
    };
    let clipped = events.map(func e = {
      uid = clip(e.uid, 120);
      date = e.date;
      title = clip(e.title, 120);
      description = clip(e.description, 500);
      rrule = e.rrule
    });
    calendarFeeds.add(msg.caller.toText(), { f with version = clip(version, 64); events = clipped; updatedAt = Time.now() });
    #ok(clipped.size())
  };

  /// The events behind a calendar link, for the voice Worker's .ics route.
  /// Public: the token is the credential. Null for an unknown token.
  public query func getCalendarFeed(token : Text) : async ?Types.CalendarFeedView {
    if token.size() != 32 { return null };
    let owner = switch calendarFeedTokens.get(token) { case ?o { o } case null { return null } };
    switch calendarFeeds.get(owner.toText()) {
      case ?f { if f.token == token { ?{ events = f.events; updatedAt = f.updatedAt } } else { null } }
      case null { null }
    }
  }

}
