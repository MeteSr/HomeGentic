// Unit tests for payment/StripeSource.mo (ICPSwap audit 2026-12-11, F4):
// the X-2 fix stopped Stripe events ending plans Stripe didn't sell, but a
// plan Stripe sold before that upgrade had no stripeSource entry, so its
// own cancellation couldn't end it. The backfill finds those plans again.
// Run with scripts/ci/test-motoko-units.sh.
import StripeSource "../StripeSource";
import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Text "mo:core/Text";

let a = Principal.fromText("aaaaa-aa");
let b = Principal.fromText("2vxsx-fae");
let c = Principal.fromText("rrkah-fqaaa-aaaaa-aaaaq-cai");
let END_S : Nat = 1_800_000_000;
let END_NS : Int = 1_800_000_000_000_000_000;

// The id of the Stripe subscription in a "sub:<id>:<end>" reference.
assert StripeSource.parse("sub:sub_123:1800000000") == ?("sub_123", END_S);
assert StripeSource.parse("credits:cs_1") == null;
assert StripeSource.parse("sub::1800000000") == null;
assert StripeSource.parse("sub:sub_1:soon") == null;
assert StripeSource.parse("sub:sub_1") == null;

do {
  let consumed = Map.empty<Text, Principal>();
  consumed.add("sub:sub_old:1700000000", a);    // an earlier period of a's plan
  consumed.add("sub:sub_a:1800000000", a);      // a's current period
  consumed.add("sub:sub_b:1800000000", b);      // b's plan is now a gift, longer than that
  consumed.add("credits:cs_9", c);              // not a subscription
  consumed.add("sub:sub_c:1800000000", c);      // c already has an entry
  let source = Map.empty<Principal, Text>();
  source.add(c, "sub_c_new");

  // The current paid plan's expiry, by principal.
  let expiry = func(p : Principal) : ?Int {
    if (p == a) ?END_NS else if (p == b) ?(END_NS + 1) else if (p == c) ?END_NS else null
  };

  assert StripeSource.backfill(consumed, source, expiry) == 1;
  assert source.get(a) == ?"sub_a";
  assert source.get(b) == null;                 // not Stripe's period: left alone
  assert source.get(c) == ?"sub_c_new";         // never overwritten

  // Idempotent: a second upgrade adds nothing.
  assert StripeSource.backfill(consumed, source, expiry) == 0;
  assert source.get(a) == ?"sub_a";
};
