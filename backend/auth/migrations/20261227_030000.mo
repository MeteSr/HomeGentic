import Map "mo:core/Map";

// Race-conditions audit R-1 (2026-12-27): an account keeps up to five live
// sign-in tokens per service instead of one, so signing in on a second device
// no longer signs the first one out. The owner indexes become lists of token
// hashes; each account's one hash today becomes a one-item list. The token
// maps themselves (agentSessionsByHash, serviceSessionsByHash) are unchanged.
module {
  type OldActor = {
    agentSessionHashByOwner : Map.Map<Principal, Text>;
    serviceSessionHashByOwner : Map.Map<Text, Text>
  };
  type NewActor = {
    agentSessionHashesByOwner : Map.Map<Principal, [Text]>;
    serviceSessionHashesByOwner : Map.Map<Text, [Text]>
  };

  public func migration(old : OldActor) : NewActor {
    {
      agentSessionHashesByOwner = old.agentSessionHashByOwner.map(func(_, h) { [h] });
      serviceSessionHashesByOwner = old.serviceSessionHashByOwner.map(func(_, h) { [h] })
    }
  }
}
