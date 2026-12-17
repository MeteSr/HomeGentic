/// Shared `system func inspect` rule (cycle-drain audit CD-5, 2026-10-31).
///
/// The ingress fee (about 1.2M cycles plus 2K cycles per byte) is charged to
/// us as soon as a message is accepted, before the method's own checks run.
/// `inspect` itself costs us nothing, so it is where oversized junk is cheapest
/// to refuse: with no cap, a 2 MB argument sent to any method costs ~4.2B
/// cycles even when the method rejects it.
///
/// Every canister refuses anonymous callers, empty payloads and arguments over
/// a per-method cap: MAX_SMALL_ARG_BYTES for methods that take only IDs,
/// numbers and plain variants, MAX_ARG_BYTES for free text, records and lists
/// (cycle-drain CD-26). It also refuses every plain query sent as an update
/// (CD-19) and a caller already over its per-minute update limit, read from
/// the same window the methods count (RateLimit.isOver). The one exception is report.getReport, which signed-out
/// buyers call to open a shared report link (capped at MAX_TOKEN_ARG_BYTES).
/// Methods that really take more (photo.uploadPhoto, report.generateReport)
/// are named in their canister's inspect with MAX_UPLOAD_ARG_BYTES.
///
/// Not a security boundary: inspect runs on one replica and never for
/// inter-canister calls (canister-security skill), so every method keeps its
/// own checks. This only saves cycles.

import Blob "mo:core/Blob";
import Principal "mo:core/Principal";

module {
  /// Largest argument for methods that take only IDs, numbers and plain
  /// variants (8 KiB). scripts/ci/inspect-gate.mjs sorts each method into
  /// this or MAX_ARG_BYTES from its parameter types.
  public let MAX_SMALL_ARG_BYTES : Nat = 8_192;

  /// Largest argument for methods that take free text, records or lists (64 KiB). The biggest legitimate ones (a
  /// listing with every field full, a 5,000-character job description) are a
  /// few KB.
  public let MAX_ARG_BYTES : Nat = 65_536;

  /// Largest argument for the few methods that carry bytes or whole reports.
  /// 2 MiB, the IC's own ingress limit.
  public let MAX_UPLOAD_ARG_BYTES : Nat = 2_097_152;

  /// Largest argument for a method that takes only a short token (a share
  /// link's token is under 100 bytes encoded). Used where anonymous callers
  /// are let through on purpose (report.getReport).
  public let MAX_TOKEN_ARG_BYTES : Nat = 1_024;

  /// True when an ingress message should be accepted.
  public func accept(caller : Principal, arg : Blob, maxBytes : Nat) : Bool {
    not caller.isAnonymous() and arg.size() > 0 and arg.size() <= maxBytes
  };
};
