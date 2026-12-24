// Drops `stripeConfig`, where a version before the chain kept Stripe keys.
// The first migration set it to null and nothing has written it since, so
// nothing is lost; the postupgrade hook that cleared it is gone. That hook
// also re-linked Stripe plans sold before stripeSource existed (ICPSwap audit
// F4); every plan sold on the chain links itself when it is sold, so there
// is nothing left for it to find.
module {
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
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} };
};
