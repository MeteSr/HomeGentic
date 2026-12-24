// Drops `entries`, the array store from before the chain. The first migration
// set it to [] and nothing has written it since, so no entry is lost; the
// postupgrade hook that drained it into `auditLog` is gone too.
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

  type OldActor = { var entries : [AuditEntry] };
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} };
};
