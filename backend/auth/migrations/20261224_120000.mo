import Map "mo:core/Map";

// Drops `agentSessions` and `agentSessionByOwner`, the session maps keyed by
// the raw token from before the chain. The first migration set them to empty
// maps and nothing has written them since, so no session is lost; the
// postupgrade hook that re-keyed them by token hash is gone.
module {
  type AgentSession = {expiresAt : Int; owner : Principal};

  type OldActor = {
    agentSessions : Map.Map<Text, AgentSession>;
    agentSessionByOwner : Map.Map<Principal, Text>;
  };
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} };
};
