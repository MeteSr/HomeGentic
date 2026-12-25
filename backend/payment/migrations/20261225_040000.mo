// Adds `freePlans` (empty): which running plans are free trials, admin grants
// or handoff years, so they aren't shown as renewing or counted as paying.
// Plans granted before this upgrade have no entry and count as paid until
// they next change.
import Map "mo:core/Map";

module {
  type FreePlan = { #Trial; #Grant; #Handoff };

  type OldActor = {};
  type NewActor = { freePlans : Map.Map<Principal, FreePlan> };

  public func migration(_ : OldActor) : NewActor {
    { freePlans = Map.empty() }
  }
}
