/**
 * @jest-environment node
 */
// Cycle-drain audit 2026-12-16, CD-16: caps on the notification emails and
// texts the relay sends, per recipient and kind, and relay-wide per day.
import {
  allowSend,
  resetSendCaps,
  EMAIL_PER_RECIPIENT_KIND,
  SMS_PER_RECIPIENT_KIND,
  LEAD_EMAILS_PER_RECIPIENT,
} from "../sendCaps";

const DAY = 24 * 3_600_000;

beforeEach(() => {
  resetSendCaps();
  delete process.env.NOTIFY_EMAIL_DAILY_LIMIT;
  delete process.env.NOTIFY_SMS_DAILY_LIMIT;
});

describe("allowSend", () => {
  it("caps emails per recipient and kind per day", () => {
    const t = 1_000_000;
    for (let i = 0; i < EMAIL_PER_RECIPIENT_KIND; i++)
      expect(allowSend("email", "c-1", "job_awaiting_contractor_signature", t)).toBe(true);
    expect(allowSend("email", "c-1", "job_awaiting_contractor_signature", t)).toBe(false);
    // Another recipient, or another kind, has its own count.
    expect(allowSend("email", "c-2", "job_awaiting_contractor_signature", t)).toBe(true);
    expect(allowSend("email", "c-1", "bid_accepted", t)).toBe(true);
    // A day later the count has rolled off.
    expect(allowSend("email", "c-1", "job_awaiting_contractor_signature", t + DAY + 1)).toBe(true);
  });

  it("gives new_lead its own, larger email cap", () => {
    expect(LEAD_EMAILS_PER_RECIPIENT).toBeGreaterThan(EMAIL_PER_RECIPIENT_KIND);
    for (let i = 0; i < LEAD_EMAILS_PER_RECIPIENT; i++) expect(allowSend("email", "c-1", "new_lead", 5)).toBe(true);
    expect(allowSend("email", "c-1", "new_lead", 5)).toBe(false);
  });

  it("caps texts per recipient and kind per day, apart from emails", () => {
    for (let i = 0; i < SMS_PER_RECIPIENT_KIND; i++)
      expect(allowSend("sms", "c-1", "job_awaiting_contractor_signature", 5)).toBe(true);
    expect(allowSend("sms", "c-1", "job_awaiting_contractor_signature", 5)).toBe(false);
    expect(allowSend("email", "c-1", "job_awaiting_contractor_signature", 5)).toBe(true);
  });

  it("stops every send once the relay-wide daily cap is used", () => {
    process.env.NOTIFY_SMS_DAILY_LIMIT = "3";
    expect(allowSend("sms", "a", "sensor_alert", 1)).toBe(true);
    expect(allowSend("sms", "b", "sensor_alert", 1)).toBe(true);
    expect(allowSend("sms", "c", "sensor_alert", 1)).toBe(true);
    expect(allowSend("sms", "d", "sensor_alert", 1)).toBe(false);
    expect(allowSend("email", "d", "sensor_alert", 1)).toBe(true); // email has its own cap
    expect(allowSend("sms", "d", "sensor_alert", DAY + 2)).toBe(true);
  });

  it("ignores a bad env value and keeps the default", () => {
    process.env.NOTIFY_EMAIL_DAILY_LIMIT = "lots";
    for (let i = 0; i < 50; i++) expect(allowSend("email", `p-${i}`, "job_verified", 1)).toBe(true);
  });

  it("doesn't count a refused send", () => {
    for (let i = 0; i < SMS_PER_RECIPIENT_KIND; i++) allowSend("sms", "c-1", "bid_accepted", 1);
    process.env.NOTIFY_SMS_DAILY_LIMIT = String(SMS_PER_RECIPIENT_KIND + 1);
    expect(allowSend("sms", "c-1", "bid_accepted", 1)).toBe(false); // recipient cap, not counted relay-wide
    expect(allowSend("sms", "c-2", "bid_accepted", 1)).toBe(true);
  });
});
