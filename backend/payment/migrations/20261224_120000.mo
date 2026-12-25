// Drops `stripeConfig`, where a version before the chain kept Stripe keys.
// The first migration set it to null and nothing has written it since, so
// nothing is lost; the postupgrade hook that cleared it is gone. That hook
// also re-linked Stripe plans sold before stripeSource existed (ICPSwap audit
// F4); every plan sold on the chain links itself when it is sold, so there
// is nothing left for it to find.
//
// Adds `freePlans` (empty): which running plans are free trials, admin grants
// or handoff years, so they aren't shown as renewing or counted as paying.
// Plans granted before this upgrade have no entry and count as paid until
// they next change.
import Map "mo:core/Map";

module {
  type FreePlan = { #Trial; #Grant; #Handoff };

  type StripePriceIds =
    {
      contractorProMonthly : Text;
      contractorProYearly : Text;
      proMonthly : Text;
      proYearly : Text
    };
  type StripeConfig =
    {
      cancelUrl : Text;
      priceIds : StripePriceIds;
      secretKey : Text;
      successUrl : Text
    };

  type OldActor = { var stripeConfig : ?StripeConfig };
  type NewActor = { freePlans : Map.Map<Principal, FreePlan> };

  public func migration(_ : OldActor) : NewActor {
    { freePlans = Map.empty() }
  }
}
