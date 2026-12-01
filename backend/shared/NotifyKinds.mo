/// Notification kinds the quote canister writes to its outbox, named once
/// (C-4, security audit 2026-11-30). The notification relay matches these
/// strings (agents/notifications/events.ts), and
/// agents/notifications/__tests__/notifyKinds.test.ts fails when a kind here
/// has no message there, so a typo can't silently drop a notification.
/// They stay Text: Notify.Event's stored type holds the kind as Text.

module {
  public let VISIT_TIMES_OFFERED       = "visit_times_offered";
  public let VISIT_BOOKED              = "visit_booked";
  public let VISIT_CONFIRMED           = "visit_confirmed";
  public let VISIT_NEW_TIMES_REQUESTED = "visit_new_times_requested";
  public let VISIT_CANCELLED           = "visit_cancelled";

  public let JOB_PAYMENT_PROCESSING = "job_payment_processing";
  public let JOB_PAYMENT_PAID       = "job_payment_paid";
  public let JOB_PAYMENT_RECEIPT    = "job_payment_receipt";
  public let JOB_PAYMENT_FAILED     = "job_payment_failed";

  public let QUOTE_RECEIVED = "quote_received";
  public let BID_ACCEPTED   = "bid_accepted";
  public let BID_DECLINED   = "bid_declined";
  public let NEW_LEAD       = "new_lead";
};
