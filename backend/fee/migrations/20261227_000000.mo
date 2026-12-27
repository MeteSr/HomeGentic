// PT-4 (security review 2026-12-27): the audit canister id, unset until
// deploy.sh or PUBLIC_CANISTER_ID:audit sets it. Nothing else changes.
module {
  type OldActor = {};
  type NewActor = { var auditCanisterId : ?Principal };

  public func migration(_ : OldActor) : NewActor {
    { var auditCanisterId = null }
  }
}
