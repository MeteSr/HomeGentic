import Map "mo:core/Map";

// Cycle-drain audit 2026-12-16, CD-18: the callers whose scored home is
// verified, the only ones getMyScoreEncrypted derives a vetKD key for.
// Starts empty: a caller is added the next time they score a verified home.
module {
  type OldActor = {};
  type NewActor = {
    verifiedScorers : Map.Map<Principal, ()>;
  };

  public func migration(_old : OldActor) : NewActor {
    { verifiedScorers = Map.empty() };
  };
};
