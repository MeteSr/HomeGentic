/**
 * @jest-environment node
 */
// Outbox poller: cursors, first-run and reinstall handling, paging, fan-out.
jest.mock("../icp", () => ({}));
jest.mock("../dispatcher", () => ({ dispatchToUser: jest.fn() }));

import type { OutboxEvent, OutboxPage } from "../types";
import type { PollerDeps } from "../poller";

function freshPoller() {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require("../poller") as typeof import("../poller");
}

const ev = (seq: number, over: Partial<OutboxEvent> = {}): OutboxEvent => ({
  seq,
  kind:      "job_awaiting_signature",
  recipient: "homeowner-1",
  refId:     `JOB_${seq}`,
  summary:   `Job ${seq}`,
  ...over,
});

/** A fake outbox holding `events`, paged like the canister (seq > after, max 200). */
function outbox(events: OutboxEvent[], latestSeq = events.length ? events[events.length - 1].seq : 0) {
  return jest.fn(async (_id: string, after: number): Promise<OutboxPage> => ({
    events: events.filter((e) => e.seq > after).slice(0, 200),
    latestSeq,
  }));
}

function deps(over: Partial<PollerDeps> = {}): PollerDeps {
  return {
    readOutbox:      outbox([]),
    getQuoteRequest: jest.fn(async () => null),
    getContractors:  jest.fn(async () => []),
    isPro:           jest.fn(async () => true),
    getSuccessionNotice: jest.fn(async () => null),
    getVisitBooking: jest.fn(async () => null),
    getSetupStatus: jest.fn(async () => ({ exists: true, hasShutoffs: false, hasPaperwork: false })),
    dispatch:        jest.fn(async () => undefined),
    wantsPush:       jest.fn(() => true),
    emailEnabled:    jest.fn(() => false),
    wantsEmail:      jest.fn(() => false),
    getEmail:        jest.fn(async () => null),
    sendEmail:       jest.fn(async () => undefined),
    smsEnabled:      jest.fn(() => false),
    smsPhoneFor:     jest.fn(() => null),
    sendSms:         jest.fn(async () => undefined),
    ...over,
  };
}

describe("pollCanister", () => {
  it("starts at the latest seq on first run without replaying history", async () => {
    const p = freshPoller();
    const d = deps({ readOutbox: outbox([ev(1), ev(2)]) });
    expect(await p.pollCanister("job-id", d)).toBe(0);
    expect(d.dispatch).not.toHaveBeenCalled();
    expect(p.getCursor("job-id")).toBe(2);
  });

  it("sends events after the cursor and advances it", async () => {
    const p = freshPoller();
    const events = [ev(1)];
    const d = deps({ readOutbox: outbox(events) });
    await p.pollCanister("job-id", d); // cursor → 1
    events.push(ev(2), ev(3, { recipient: "homeowner-2" }));
    d.readOutbox = outbox(events);

    expect(await p.pollCanister("job-id", d)).toBe(2);
    expect(d.dispatch).toHaveBeenCalledWith("homeowner-1", expect.objectContaining({ route: "jobs/JOB_2" }));
    expect(d.dispatch).toHaveBeenCalledWith("homeowner-2", expect.objectContaining({ route: "jobs/JOB_3" }));
    expect(p.getCursor("job-id")).toBe(3);

    // Nothing new → nothing sent.
    expect(await p.pollCanister("job-id", d)).toBe(0);
  });

  it("restarts from 0 when the outbox is behind the cursor (canister reinstalled)", async () => {
    const p = freshPoller();
    await p.pollCanister("job-id", deps({ readOutbox: outbox([ev(5)]) })); // cursor → 5
    const d = deps({ readOutbox: outbox([ev(1), ev(2)]) });
    expect(await p.pollCanister("job-id", d)).toBe(2);
    expect(p.getCursor("job-id")).toBe(2);
  });

  it("pages through more than 200 events", async () => {
    const p = freshPoller();
    await p.pollCanister("job-id", deps({ readOutbox: outbox([]) })); // cursor → 0
    const many = Array.from({ length: 450 }, (_, i) => ev(i + 1));
    const d = deps({ readOutbox: outbox(many) });
    expect(await p.pollCanister("job-id", d)).toBe(450);
    expect(d.readOutbox).toHaveBeenCalledTimes(3);
    expect(p.getCursor("job-id")).toBe(450);
  });

  it("stops at a failing event and resumes there on the next poll", async () => {
    const p = freshPoller();
    await p.pollCanister("quote-id", deps({ readOutbox: outbox([]) })); // cursor → 0
    const events = [
      ev(1, { kind: "bid_accepted", recipient: "c-1", summary: "HVAC" }),
      ev(2, { kind: "new_lead", recipient: null, refId: "REQ_1", summary: "HVAC" }),
    ];
    const failing = deps({
      readOutbox:      outbox(events),
      getQuoteRequest: jest.fn(async () => { throw new Error("replica down"); }),
    });
    await expect(p.pollCanister("quote-id", failing)).rejects.toThrow("replica down");
    expect(failing.dispatch).toHaveBeenCalledTimes(1);
    expect(p.getCursor("quote-id")).toBe(1);

    const ok = deps({ readOutbox: outbox(events) });
    await p.pollCanister("quote-id", ok);
    expect(ok.getQuoteRequest).toHaveBeenCalledWith("REQ_1");
    expect(p.getCursor("quote-id")).toBe(2);
  });

  it("fetches contractor profiles at most once per poll", async () => {
    const p = freshPoller();
    await p.pollCanister("quote-id", deps({ readOutbox: outbox([]) }));
    const leads = [1, 2, 3].map((n) => ev(n, { kind: "new_lead", recipient: null, refId: `REQ_${n}`, summary: "Roofing" }));
    const d = deps({
      readOutbox:      outbox(leads),
      getQuoteRequest: jest.fn(async (id: string) => ({
        id, homeowner: "h", serviceType: "Roofing", status: "Open",
        zipCode: null, minTrustScore: null, minJobsCompleted: null,
      })),
      getContractors: jest.fn(async () => [{
        principal: "roofer", specialties: ["Roofing"], serviceZips: [], alertZips: [],
        notifyPush: true, trustScore: 70, jobsCompleted: 0, isVerified: false,
      }]),
    });
    expect(await p.pollCanister("quote-id", d)).toBe(3);
    expect(d.getContractors).toHaveBeenCalledTimes(1);
  });
});

describe("push preferences", () => {
  it("skips pushes the recipient turned off, but still advances past them", async () => {
    const p = freshPoller();
    await p.pollCanister("quote-id", deps({ readOutbox: outbox([]) }));
    const events = [
      ev(1, { kind: "bid_declined", recipient: "c-off", summary: "HVAC" }),
      ev(2, { kind: "bid_accepted", recipient: "c-on",  summary: "HVAC" }),
    ];
    const d = deps({
      readOutbox: outbox(events),
      wantsPush:  jest.fn((principal: string) => principal !== "c-off"),
    });
    expect(await p.pollCanister("quote-id", d)).toBe(1);
    expect(d.dispatch).toHaveBeenCalledTimes(1);
    expect(d.dispatch).toHaveBeenCalledWith("c-on", expect.anything());
    expect(d.wantsPush).toHaveBeenCalledWith("c-off", "bid_declined");
    expect(p.getCursor("quote-id")).toBe(2);
  });
});

describe("email and SMS", () => {
  async function primed(p: ReturnType<typeof freshPoller>, id: string) {
    await p.pollCanister(id, deps({ readOutbox: outbox([]) }));
  }

  it("emails and texts recipients who want it, keyed for idempotency", async () => {
    const p = freshPoller();
    await primed(p, "job-id");
    const d = deps({
      readOutbox:   outbox([ev(1, { kind: "sensor_alert", recipient: "h-1", summary: "Water leak detected" })]),
      emailEnabled: jest.fn(() => true),
      wantsEmail:   jest.fn(() => true),
      getEmail:     jest.fn(async () => "h1@example.com"),
      smsEnabled:   jest.fn(() => true),
      smsPhoneFor:  jest.fn(() => "+15125550142"),
    });
    expect(await p.pollCanister("job-id", d)).toBe(2);   // sensor_alert isn't pushed
    expect(d.dispatch).not.toHaveBeenCalled();
    expect(d.sendEmail).toHaveBeenCalledWith("h1@example.com", expect.objectContaining({ title: "Sensor alert" }), "job-id:1:h-1");
    expect(d.sendSms).toHaveBeenCalledWith("+15125550142", expect.objectContaining({ route: "jobs/JOB_1" }));
  });

  it("skips email when the channel is off or the user has no address", async () => {
    const p = freshPoller();
    await primed(p, "job-id");
    const events = [ev(1, { kind: "job_verified", recipient: "h-1" }), ev(2, { kind: "job_verified", recipient: "h-2" })];
    const off = deps({ readOutbox: outbox(events), emailEnabled: jest.fn(() => false), wantsEmail: jest.fn(() => true) });
    await p.pollCanister("job-id", off);
    expect(off.getEmail).not.toHaveBeenCalled();

    const p2 = freshPoller();
    await primed(p2, "job-id");
    const noAddress = deps({ readOutbox: outbox(events), emailEnabled: jest.fn(() => true), wantsEmail: jest.fn(() => true) });
    expect(await p2.pollCanister("job-id", noAddress)).toBe(0);
    expect(noAddress.sendEmail).not.toHaveBeenCalled();
  });

  it("looks each address up once per poll", async () => {
    const p = freshPoller();
    await primed(p, "quote-id");
    const events = [1, 2, 3].map((n) => ev(n, { kind: "quote_received", recipient: "h-1", refId: `REQ_${n}`, summary: "HVAC" }));
    const d = deps({
      readOutbox: outbox(events), emailEnabled: jest.fn(() => true), wantsEmail: jest.fn(() => true),
      getEmail: jest.fn(async () => "h1@example.com"),
    });
    expect(await p.pollCanister("quote-id", d)).toBe(3);
    expect(d.getEmail).toHaveBeenCalledTimes(1);
  });

  it("CD-16: stops emailing and texting one recipient past the daily cap for that kind", async () => {
    const p = freshPoller();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const caps = require("../sendCaps") as typeof import("../sendCaps");
    await primed(p, "job-id");
    const n = caps.EMAIL_PER_RECIPIENT_KIND + 3;
    const events = Array.from({ length: n }, (_, i) =>
      ev(i + 1, { kind: "job_awaiting_contractor_signature", recipient: "c-1", summary: "Spam job" }));
    const d = deps({
      readOutbox:   outbox(events),
      wantsPush:    jest.fn(() => true),
      emailEnabled: jest.fn(() => true),
      wantsEmail:   jest.fn(() => true),
      getEmail:     jest.fn(async () => "c1@example.com"),
      smsEnabled:   jest.fn(() => true),
      smsPhoneFor:  jest.fn(() => "+15125550142"),
    });
    await p.pollCanister("job-id", d);
    expect(d.sendEmail).toHaveBeenCalledTimes(caps.EMAIL_PER_RECIPIENT_KIND);
    expect(d.sendSms).toHaveBeenCalledTimes(caps.SMS_PER_RECIPIENT_KIND);
    expect(d.dispatch).toHaveBeenCalledTimes(n);   // push costs nothing and isn't capped here
    expect(p.getCursor("job-id")).toBe(n);         // capped sends are skipped, not retried
  });

  it("a failed email or text doesn't stop the push or the cursor", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    const p = freshPoller();
    await primed(p, "quote-id");
    const d = deps({
      readOutbox:   outbox([ev(1, { kind: "bid_accepted", recipient: "c-1", summary: "HVAC" })]),
      emailEnabled: jest.fn(() => true),
      wantsEmail:   jest.fn(() => true),
      getEmail:     jest.fn(async () => { throw new Error("auth canister down"); }),
      smsEnabled:   jest.fn(() => true),
      smsPhoneFor:  jest.fn(() => "+15125550142"),
      sendSms:      jest.fn(async () => { throw new Error("Twilio 500"); }),
    });
    expect(await p.pollCanister("quote-id", d)).toBe(1);
    expect(d.dispatch).toHaveBeenCalledTimes(1);
    expect(p.getCursor("quote-id")).toBe(1);
  });

  it("new leads: push follows notifyPush, email follows the contractor's email preference", async () => {
    const p = freshPoller();
    await primed(p, "quote-id");
    const req = { id: "REQ_1", homeowner: "h", serviceType: "Roofing", status: "Open", zipCode: null, minTrustScore: null, minJobsCompleted: null };
    const base = { specialties: ["Roofing"], serviceZips: [], alertZips: [], trustScore: 70, jobsCompleted: 0, isVerified: false };
    const d = deps({
      readOutbox:      outbox([ev(1, { kind: "new_lead", recipient: null, refId: "REQ_1", summary: "Roofing" })]),
      getQuoteRequest: jest.fn(async () => req),
      getContractors:  jest.fn(async () => [
        { ...base, principal: "pusher",  notifyPush: true },
        { ...base, principal: "emailer", notifyPush: false },
      ]),
      emailEnabled: jest.fn(() => true),
      wantsEmail:   jest.fn((principal: string) => principal === "emailer"),
      getEmail:     jest.fn(async (principal: string) => `${principal}@example.com`),
    });
    expect(await p.pollCanister("quote-id", d)).toBe(2);
    expect(d.dispatch).toHaveBeenCalledWith("pusher", expect.anything());
    expect(d.dispatch).not.toHaveBeenCalledWith("emailer", expect.anything());
    expect(d.sendEmail).toHaveBeenCalledWith("emailer@example.com", expect.anything(), "quote-id:1:emailer");
  });
});

describe("pollOnce", () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it("polls every configured outbox and keeps going when one fails", async () => {
    process.env.CANISTER_ID_JOB   = "job-id";
    process.env.CANISTER_ID_QUOTE = "quote-id";
    process.env.CANISTER_ID_LISTING = "listing-id";
    const p = freshPoller();
    const readOutbox = jest.fn(async (id: string) => {
      if (id === "job-id") throw new Error("boom");
      return { events: [], latestSeq: 0 };
    });
    jest.spyOn(console, "error").mockImplementation(() => {});
    await p.pollOnce(deps({ readOutbox }));
    expect(readOutbox).toHaveBeenCalledWith("job-id", 0);
    expect(readOutbox).toHaveBeenCalledWith("quote-id", 0);
    expect(readOutbox).toHaveBeenCalledWith("listing-id", 0);
    expect(p.getCursor("quote-id")).toBe(0);
  });

  it("skips canisters whose ID isn't set", async () => {
    delete process.env.CANISTER_ID_JOB;
    delete process.env.CANISTER_ID_QUOTE;
    delete process.env.CANISTER_ID_LISTING;
    const p = freshPoller();
    const d = deps();
    await p.pollOnce(d);
    expect(d.readOutbox).not.toHaveBeenCalled();
  });
});

describe("held lead alerts (Contractor Free)", () => {
  const REQ = (status: string) => jest.fn(async (id: string) => ({
    id, homeowner: "h", serviceType: "Roofing", status,
    zipCode: null, minTrustScore: null, minJobsCompleted: null,
  }));
  const roofer = (principal: string) => ({
    principal, specialties: ["Roofing"], serviceZips: [], alertZips: [],
    notifyPush: true, trustScore: 70, jobsCompleted: 0, isVerified: false,
  });

  async function holdOneLead(p: typeof import("../poller"), status = "Open") {
    await p.pollCanister("quote-id", deps({ readOutbox: outbox([]) }));
    const d = deps({
      readOutbox:      outbox([ev(1, { kind: "new_lead", recipient: null, refId: "REQ_1", summary: "Roofing" })]),
      getQuoteRequest: REQ("Open"),
      getContractors:  jest.fn(async () => [roofer("pro"), roofer("free")]),
      isPro:           jest.fn(async (pr: string) => pr === "pro"),
    });
    expect(await p.pollCanister("quote-id", d)).toBe(1);
    expect(d.dispatch).toHaveBeenCalledWith("pro", expect.anything());
    expect(d.dispatch).not.toHaveBeenCalledWith("free", expect.anything());
    expect(p.heldNotifications().map((h) => h.n.principal)).toEqual(["free"]);
    return deps({ getQuoteRequest: REQ(status) });
  }

  it("sends a held alert once it's due, and only once", async () => {
    const p = freshPoller();
    const d = await holdOneLead(p);
    expect(await p.flushHeld(d, Date.now())).toBe(0);
    expect(await p.flushHeld(d, Date.now() + 31 * 60_000)).toBe(1);
    expect(d.dispatch).toHaveBeenCalledWith("free", expect.anything());
    expect(p.heldNotifications()).toEqual([]);
    expect(await p.flushHeld(d, Date.now() + 61 * 60_000)).toBe(0);
  });

  it("drops a held alert when the request closed in the meantime", async () => {
    const p = freshPoller();
    const d = await holdOneLead(p, "Accepted");
    expect(await p.flushHeld(d, Date.now() + 31 * 60_000)).toBe(0);
    expect(d.dispatch).not.toHaveBeenCalled();
    expect(p.heldNotifications()).toEqual([]);
  });

  it("keeps a held alert to retry when the request can't be read", async () => {
    const p = freshPoller();
    await holdOneLead(p);
    jest.spyOn(console, "error").mockImplementation(() => {});
    const d = deps({ getQuoteRequest: jest.fn(async () => { throw new Error("down"); }) });
    expect(await p.flushHeld(d, Date.now() + 31 * 60_000)).toBe(0);
    expect(p.heldNotifications()).toHaveLength(1);
  });
});

describe("held visit reminders", () => {
  const HOUR = 60 * 60 * 1000;
  const startsAtMs = Date.now() + 72 * HOUR;
  const due = startsAtMs - 24 * HOUR + 1;
  const REQ = jest.fn(async (id: string) => ({
    id, homeowner: "h", serviceType: "HVAC", status: "Accepted", zipCode: null, minTrustScore: null, minJobsCompleted: null,
  }));
  const booking = (over: object = {}) => jest.fn(async (quoteId: string) => ({
    quoteId, requestId: "REQ_1", status: "Booked" as const, startsAtMs, ...over,
  }));

  async function holdReminder(p: typeof import("../poller"), events = [ev(1, { kind: "visit_booked", recipient: "pro", refId: "Q_1", summary: "HVAC" })]) {
    await p.pollCanister("quote-id", deps({ readOutbox: outbox([]) }));
    const d = deps({ readOutbox: outbox(events), getQuoteRequest: REQ, getVisitBooking: booking() });
    await p.pollCanister("quote-id", d);
    expect(d.dispatch).toHaveBeenCalledTimes(events.length);
  }

  it("sends the reminder the day before while the visit is still booked for that time", async () => {
    const p = freshPoller();
    await holdReminder(p);
    expect(p.heldNotifications().map((h) => [h.n.type, h.requestId])).toEqual([["visit_reminder", "Q_1"]]);
    const d = deps({ getVisitBooking: booking() });
    expect(await p.flushHeld(d, due - 2)).toBe(0);
    expect(await p.flushHeld(d, due)).toBe(1);
    expect(d.dispatch).toHaveBeenCalledWith("pro", expect.objectContaining({ title: "Visit tomorrow" }));
    expect(p.heldNotifications()).toEqual([]);
  });

  it("drops the reminder when the visit was cancelled or moved", async () => {
    for (const over of [{ status: "Cancelled", startsAtMs: null }, { startsAtMs: startsAtMs + HOUR }]) {
      const p = freshPoller();
      await holdReminder(p);
      const d = deps({ getVisitBooking: booking(over) });
      expect(await p.flushHeld(d, due)).toBe(0);
      expect(d.dispatch).not.toHaveBeenCalled();
      expect(p.heldNotifications()).toEqual([]);
    }
  });

  it("holds one reminder when the same time is booked twice", async () => {
    const p = freshPoller();
    const e = { kind: "visit_booked", recipient: "pro", refId: "Q_1", summary: "HVAC" };
    await holdReminder(p, [ev(1, e), ev(2, e)]);
    expect(p.heldNotifications()).toHaveLength(1);
  });
});

describe("a send that never answers (SA-1)", () => {
  const never = () => new Promise<void>(() => {});

  afterEach(() => { jest.useRealTimers(); });

  it("gives up on it, reaches the next recipient and moves the cursor on", async () => {
    const p = freshPoller();
    await p.pollCanister("job-id", deps());
    jest.useFakeTimers();
    jest.spyOn(console, "error").mockImplementation(() => {});
    const d = deps({
      readOutbox:   outbox([ev(1, { recipient: "stuck" }), ev(2, { recipient: "next" })]),
      dispatch:     jest.fn((who: string) => (who === "stuck" ? never() : Promise.resolve())),
      emailEnabled: jest.fn(() => true),
      wantsEmail:   jest.fn(() => true),
      getEmail:     jest.fn(async () => "owner@example.com"),
      sendEmail:    jest.fn(never),
      smsEnabled:   jest.fn(() => true),
      smsPhoneFor:  jest.fn(() => "+15125550142"),
      sendSms:      jest.fn(never),
    });
    const pass = p.pollCanister("job-id", d);
    await jest.advanceTimersByTimeAsync(6 * p.SEND_DEADLINE_MS + 1000);
    expect(await pass).toBe(1); // only the second push went out
    expect(d.dispatch).toHaveBeenCalledWith("next", expect.anything());
    expect(p.getCursor("job-id")).toBe(2);
  });
});

describe("pollerHealth (SA-1)", () => {
  it("is off until started, ok after a pass, and stalled when passes stop finishing", async () => {
    const p = freshPoller();
    const now = Date.now();
    expect(p.pollerHealth(now)).toBe("off");
    p.markPollerStarted(now);
    expect(p.pollerHealth(now + 60_000)).toBe("ok");
    expect(p.pollerHealth(now + p.STALLED_AFTER_MS + 1)).toBe("stalled");
    await p.pollOnce(deps());
    expect(p.pollerHealth(Date.now() + 60_000)).toBe("ok");
    expect(p.pollerHealth(Date.now() + p.STALLED_AFTER_MS + 60_000)).toBe("stalled");
  });
});
