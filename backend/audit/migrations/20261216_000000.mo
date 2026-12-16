import Map "mo:core/Map";

// First migration: the chain starts from an empty canister (mainnet held no
// data when the chain was adopted). Types are inlined from the stable
// signature moc generates, so this file never depends on project code.
module {
  type AuditEntry =
    {
      action : Text;
      caller : Principal;
      canister : Text;
      detail : Text;
      id : Nat;
      subject : ?Principal;
      timestamp : Int
    };

  type OldActor = {};
  type NewActor = {
    var adminInitialized : Bool;
    var admins : [Principal];
    auditLog : Map.Map<Nat, AuditEntry>;
    var bootstrapNonce : ?Text;
    var entries : [AuditEntry];
    var nextId : Nat;
    var trustedCanisters : [Principal];
    trustedNames : Map.Map<Principal, Text>;
  };

  public func migration(_ : OldActor) : NewActor {
    {
      var adminInitialized = false;
      var admins = [];
      auditLog = Map.empty();
      var bootstrapNonce = null;
      var entries = [];
      var nextId = 0;
      var trustedCanisters = [];
      trustedNames = Map.empty();
    };
  };
};
