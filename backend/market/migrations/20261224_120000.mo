import Map "mo:core/Map";

// Drops `zipIndex`, the zip -> [principals] array index from before the chain.
// The first migration set it to an empty map and nothing has written it
// since, so no entry is lost; the postupgrade hook that moved it into
// `zipMembers` is gone.
module {
  type OldActor = { zipIndex : Map.Map<Text, [Principal]> };
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} };
};
