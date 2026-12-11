/// Which Stripe subscription sold each principal's current plan (X-2), and
/// the one-time backfill for plans sold before that map existed (ICPSwap
/// audit 2026-12-11, F4: a fix that stops new bad state must also cover the
/// state already stored).
import Iter "mo:core/Iter";
import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

module {
  /// "sub:<subscription id>:<period end in seconds>" → (id, end).
  public func parse(ref : Text) : ?(Text, Nat) {
    let parts = ref.split(#char ':').toArray();
    if (parts.size() != 3 or parts[0] != "sub" or parts[1].size() == 0) return null;
    switch (Nat.fromText(parts[2])) {
      case (?end) ?(parts[1], end);
      case null null;
    }
  };

  /// For each Stripe subscription reference already consumed, record its
  /// subscription as the source of the principal's plan when that plan is
  /// still the period Stripe sold (its expiry is the reference's period end)
  /// and the principal has no source yet. `paidExpiry(p)` is the expiry of
  /// p's current paid plan, or null. Idempotent. Returns how many it added.
  public func backfill(
    consumed : Map.Map<Text, Principal>,
    source : Map.Map<Principal, Text>,
    paidExpiry : Principal -> ?Int,
  ) : Nat {
    var added = 0;
    for ((ref, p) in consumed.entries()) {
      switch (parse(ref)) {
        case (?(id, end)) {
          if (not source.containsKey(p) and paidExpiry(p) == ?(end * 1_000_000_000)) {
            source.add(p, id);
            added += 1;
          };
        };
        case null {};
      };
    };
    added
  };
};
