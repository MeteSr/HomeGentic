/**
 * Canister outbox → push relay.
 *
 * Every POLL_INTERVAL_MS the relay reads the job and quote canisters' push
 * outboxes (backend/shared/Notify.mo) after its saved cursor, turns each
 * event into pushes (events.ts), sends them, and advances the cursor one
 * event at a time — so a crash or a failed canister lookup resumes at the
 * first unsent event rather than skipping it.
 *
 * New-lead alerts for contractors without ContractorPro carry a notBefore
 * time (events.ts). Those wait in a persisted queue and go out on the first
 * poll after it, unless the request has closed by then.
 *
 * Cursors persist with the rest of the relay's state (persist.ts):
 *   - no cursor yet (first run)      → start at the outbox's latest seq; history isn't replayed
 *   - latestSeq below the cursor     → the canister was reinstalled; start again from 0
 */
import * as icp from "./icp";
import { dispatchToUser } from "./dispatcher";
import { notificationsFor, type LeadLookups } from "./events";
import { loadSection, saveSection } from "./persist";
import { smsPhoneFor, wantsEmail, wantsPush } from "./prefs";
import { withDeadline } from "./deadline";
import { emailConfigured, sendEmail } from "./email";
import { sendSms, smsConfigured } from "./sms";
import { PUSH_KINDS } from "./channels";
import type {
  ContractorInfo, NotificationEvent, OutboxPage, PushPayload, QuoteRequestInfo, SetupStatus, SuccessionNoticeInfo,
  VisitBookingInfo,
} from "./types";
import { reportFailure, errorCode } from "./opsReport";
import { allowSend } from "./sendCaps";

const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS) || 30_000;
const PAGE_SIZE = 200; // the canister's MAX_PAGE

/** Canisters with an outbox, by the env var holding each one's ID. */
export const OUTBOX_CANISTERS = ["CANISTER_ID_JOB", "CANISTER_ID_QUOTE", "CANISTER_ID_LISTING", "CANISTER_ID_PROPERTY"];

export interface PollerDeps {
  readOutbox:      (canisterId: string, afterSeq: number) => Promise<OutboxPage>;
  getQuoteRequest: (requestId: string) => Promise<QuoteRequestInfo | null>;
  getContractors:  () => Promise<ContractorInfo[]>;
  isPro:           (principal: string) => Promise<boolean>;
  getSuccessionNotice: (claimId: string) => Promise<SuccessionNoticeInfo | null>;
  getVisitBooking: (quoteId: string) => Promise<VisitBookingInfo | null>;
  /** First-week tips: the home's setup, or null when it can't be read (the tip is kept to retry). */
  getSetupStatus:  (owner: string, propertyId: string) => Promise<SetupStatus | null>;
  dispatch:        (principal: string, payload: PushPayload) => Promise<void>;
  wantsPush:       (principal: string, kind: string) => boolean;
  // Email and SMS (optional channels — off when not configured)
  emailEnabled:    () => boolean;
  wantsEmail:      (principal: string, kind: string) => boolean;
  getEmail:        (principal: string) => Promise<string | null>;
  sendEmail:       (to: string, payload: PushPayload, idempotencyKey: string) => Promise<void>;
  smsEnabled:      () => boolean;
  smsPhoneFor:     (principal: string, kind: string) => string | null;
  sendSms:         (phone: string, payload: PushPayload) => Promise<void>;
}

const defaultDeps: PollerDeps = {
  readOutbox:      icp.readOutbox,
  getQuoteRequest: icp.getQuoteRequest,
  getContractors:  icp.getContractors,
  isPro:           icp.isContractorPro,
  getSuccessionNotice: icp.getSuccessionNotice,
  getVisitBooking: icp.getVisitBooking,
  getSetupStatus:  icp.getSetupStatus,
  dispatch:        dispatchToUser,
  wantsPush,
  emailEnabled:    emailConfigured,
  wantsEmail,
  getEmail:        icp.getNotificationEmail,
  sendEmail,
  smsEnabled:      smsConfigured,
  smsPhoneFor,
  sendSms,
};

const cursors: Record<string, number> = loadSection<Record<string, number>>("cursors", {});

function setCursor(canisterId: string, seq: number): void {
  cursors[canisterId] = seq;
  saveSection("cursors", cursors);
}

export function getCursor(canisterId: string): number | undefined {
  return cursors[canisterId];
}

/**
 * A notification held until its notBefore time. requestId is the lead's quote
 * request, for a #724 successor-claim reminder the claim id, and for a visit
 * reminder the quote id.
 */
interface Held { key: string; requestId: string; n: NotificationEvent }

let held: Held[] = loadSection<Held[]>("heldLeads", []);

function saveHeld(): void {
  saveSection("heldLeads", held);
}

/** The held notifications, oldest first (tests). */
export function heldNotifications(): readonly Held[] {
  return held;
}

/** Drop every held notification (tests). */
export function clearHeld(): void {
  held = [];
  saveHeld();
}

/** Email addresses, looked up at most once per user per pass. */
function emailCache(deps: PollerDeps) {
  const emails = new Map<string, Promise<string | null>>();
  return (principal: string) => {
    if (!emails.has(principal)) emails.set(principal, deps.getEmail(principal));
    return emails.get(principal)!;
  };
}

/**
 * How long one message may hold up the rest. Each sender has its own shorter
 * time limit; this is the backstop for one that doesn't (SA-1).
 */
export const SEND_DEADLINE_MS = 30_000;

/**
 * Send one notification on each channel its recipient wants. A send that
 * fails or runs out of time is logged and skipped rather than retried: another
 * channel or device may already have it, and one recipient must never hold up
 * everyone else's notifications.
 */
async function deliver(
  deps: PollerDeps, emailFor: (p: string) => Promise<string | null>, n: NotificationEvent, eventKey: string,
): Promise<number> {
  let count = 0;
  if (PUSH_KINDS.includes(n.type) && n.pushOptIn && deps.wantsPush(n.principal, n.type)) {
    try {
      await withDeadline(deps.dispatch(n.principal, n.payload), SEND_DEADLINE_MS, "push");
      count += 1;
    } catch (err) {
      console.error(`[poller] push for ${eventKey} failed:`, err instanceof Error ? err.message : err);
      void reportFailure("push", `notification push failed: ${errorCode(err)}`);
    }
  }
  if (deps.emailEnabled() && deps.wantsEmail(n.principal, n.type)) {
    try {
      const to = await emailFor(n.principal);
      // CD-16: past the daily cap the email is skipped, not retried.
      if (to && allowSend("email", n.principal, n.type)) {
        await withDeadline(deps.sendEmail(to, n.payload, `${eventKey}:${n.principal}`), SEND_DEADLINE_MS, "email");
        count += 1;
      }
    } catch (err) {
      console.error(`[poller] email for ${eventKey} failed:`, err instanceof Error ? err.message : err);
      void reportFailure("email", `notification email failed: ${errorCode(err)}`);
    }
  }
  const phone = deps.smsEnabled() ? deps.smsPhoneFor(n.principal, n.type) : null;
  if (phone && allowSend("sms", n.principal, n.type)) {
    try {
      await withDeadline(deps.sendSms(phone, n.payload), SEND_DEADLINE_MS, "SMS");
      count += 1;
    } catch (err) {
      console.error(`[poller] SMS for ${eventKey} failed:`, err instanceof Error ? err.message : err);
      void reportFailure("sms", `notification SMS failed: ${errorCode(err)}`);
    }
  }
  return count;
}

/**
 * Send the held notifications that are due, skipping leads whose request has
 * closed. Each is removed once handled; one that fails to send stays and is
 * tried again next pass. Returns the number of messages sent.
 */
export async function flushHeld(deps: PollerDeps = defaultDeps, now: number = Date.now()): Promise<number> {
  const due = held.filter((h) => (h.n.notBefore ?? 0) <= now);
  if (due.length === 0) return 0;
  const emailFor = emailCache(deps);
  const requests = new Map<string, Promise<QuoteRequestInfo | null>>();
  const notices = new Map<string, Promise<SuccessionNoticeInfo | null>>();
  let sent = 0;
  for (const h of due) {
    try {
      if (h.n.type === "succession_claim_reminder") {
        // Only while the claim is open and the recipient is still in the household.
        if (!notices.has(h.requestId)) notices.set(h.requestId, deps.getSuccessionNotice(h.requestId));
        const notice = await notices.get(h.requestId)!;
        const open = notice && (notice.status === "AwaitingReview" || notice.status === "Approved");
        if (open && notice.household.includes(h.n.principal)) sent += await deliver(deps, emailFor, h.n, `${h.key}:${h.n.notBefore}`);
      } else if (h.n.type === "setup_tip_shutoffs" || h.n.type === "setup_tip_paperwork") {
        // Only while the home is still theirs and the step isn't done.
        const status = await deps.getSetupStatus(h.n.principal, h.requestId);
        if (status === null) continue; // couldn't read the record: try again next pass
        const done = h.n.type === "setup_tip_shutoffs" ? status.hasShutoffs : status.hasPaperwork;
        if (status.exists && !done) sent += await deliver(deps, emailFor, h.n, `${h.key}:${h.n.type}`);
      } else if (h.n.type === "visit_reminder") {
        // Only while the visit is still booked for the time the reminder is about.
        const b = await deps.getVisitBooking(h.requestId);
        if (b && b.status === "Booked" && String(b.startsAtMs) === h.n.payload.data?.startsAtMs) {
          sent += await deliver(deps, emailFor, h.n, `${h.key}:reminder`);
        }
      } else {
        if (!requests.has(h.requestId)) requests.set(h.requestId, deps.getQuoteRequest(h.requestId));
        const req = await requests.get(h.requestId)!;
        if (req && (req.status === "Open" || req.status === "Quoted")) sent += await deliver(deps, emailFor, h.n, h.key);
      }
      held = held.filter((x) => x !== h);
      saveHeld();
    } catch (err) {
      console.error(`[poller] held alert ${h.key} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return sent;
}

/** Send everything new in one canister's outbox. Returns the number of messages sent (all channels). */
export async function pollCanister(canisterId: string, deps: PollerDeps = defaultDeps): Promise<number> {
  const cursor = cursors[canisterId];
  let page = await deps.readOutbox(canisterId, cursor ?? 0);

  if (cursor === undefined) {
    setCursor(canisterId, page.latestSeq);
    return 0;
  }
  if (page.latestSeq < cursor) {
    console.warn(`[poller] ${canisterId} outbox is behind the cursor (${page.latestSeq} < ${cursor}); was it reinstalled? Restarting from 0.`);
    setCursor(canisterId, 0);
    page = await deps.readOutbox(canisterId, 0);
  }

  // Contractor profiles are only needed for new leads; fetch them at most once per poll.
  let contractors: Promise<ContractorInfo[]> | null = null;
  const lookups: LeadLookups = {
    getQuoteRequest: deps.getQuoteRequest,
    getContractors:  () => (contractors ??= deps.getContractors()),
    isPro:           deps.isPro,
    getSuccessionNotice: deps.getSuccessionNotice,
    getVisitBooking: deps.getVisitBooking,
  };
  const emailFor = emailCache(deps);

  let sent = 0;
  for (;;) {
    for (const event of page.events) {
      const now = Date.now();
      const notifications: NotificationEvent[] = await notificationsFor(event, lookups, now);
      const key = `${canisterId}:${event.seq}`;
      for (const n of notifications) {
        if (n.notBefore !== undefined && n.notBefore > now) {
          // A crash before the cursor moved replays the event; don't hold it twice.
          // A visit booked again for the same time keeps the one reminder.
          const dup = held.some((h) =>
            h.n.principal === n.principal && h.n.notBefore === n.notBefore &&
            (h.key === key || (n.type === "visit_reminder" && h.n.type === n.type && h.requestId === event.refId)));
          if (!dup) held.push({ key, requestId: event.refId, n });
        }
        else sent += await deliver(deps, emailFor, n, key);
      }
      saveHeld();
      setCursor(canisterId, event.seq);
    }
    if (page.events.length < PAGE_SIZE) return sent;
    page = await deps.readOutbox(canisterId, cursors[canisterId]);
  }
}

let polling = false;

/** A pass normally takes seconds. This long without a finished one means the poller is stuck. */
export const STALLED_AFTER_MS = 15 * 60_000;
let lastProgressAt: number | null = null;

/** Starts the clock pollerHealth measures from. */
export function markPollerStarted(now: number = Date.now()): void {
  lastProgressAt = now;
}

/** Whether passes are finishing, for /health and the hourly watchdog (SA-1). "off" when nothing is configured to poll. */
export function pollerHealth(now: number = Date.now()): "off" | "ok" | "stalled" {
  if (lastProgressAt === null) return "off";
  return now - lastProgressAt > STALLED_AFTER_MS ? "stalled" : "ok";
}

/** One pass over every configured outbox. A failing canister doesn't stop the others. */
export async function pollOnce(deps: PollerDeps = defaultDeps): Promise<void> {
  if (polling) return; // the previous pass is still running
  polling = true;
  try {
    try {
      const sent = await flushHeld(deps);
      if (sent > 0) console.log(`[poller] held lead alerts: sent ${sent} notification(s)`);
    } catch (err) {
      console.error("[poller] held lead alerts:", err instanceof Error ? err.message : err);
    }
    for (const envVar of OUTBOX_CANISTERS) {
      const canisterId = process.env[envVar];
      if (!canisterId) continue;
      try {
        const sent = await pollCanister(canisterId, deps);
        if (sent > 0) console.log(`[poller] ${envVar}: sent ${sent} notification(s)`);
      } catch (err) {
        console.error(`[poller] ${envVar} (${canisterId}):`, err instanceof Error ? err.message : err);
        void reportFailure("outbox", `could not read ${envVar} outbox`);
      }
    }
    if (lastProgressAt !== null) lastProgressAt = Date.now();
  } finally {
    polling = false;
  }
}

let intervalHandle: ReturnType<typeof setInterval> | null = null;

export function startPoller(): void {
  if (intervalHandle) return; // already running
  const configured = OUTBOX_CANISTERS.filter((v) => process.env[v]);
  if (configured.length === 0) {
    console.warn(`[poller] none of ${OUTBOX_CANISTERS.join(", ")} is set — not polling`);
    return;
  }
  console.log(`[poller] polling ${configured.join(", ")} every ${POLL_INTERVAL_MS}ms`);
  markPollerStarted();
  void pollOnce();
  intervalHandle = setInterval(() => void pollOnce(), POLL_INTERVAL_MS);
}

export function stopPoller(): void {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}
