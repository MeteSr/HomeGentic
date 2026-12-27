import Map "mo:core/Map";

// PT-2 and PT-4 (security review 2026-12-27): each agent's licence check
// (verifyAgent needs it confirmed) starts empty, and the audit canister id
// starts unset (deploy.sh and PUBLIC_CANISTER_ID:audit set it). Nothing else
// changes.
module {
  type Check = {
    licenseNumber : Text;
    code : Text;
    expiresAt : Int;
    attempts : Nat;
    confirmedAt : ?Int
  };

  type OldActor = {};
  type NewActor = {
    licenceChecks : Map.Map<Principal, Check>;
    var auditCanisterId : ?Principal
  };

  public func migration(_ : OldActor) : NewActor {
    {
      licenceChecks = Map.empty();
      var auditCanisterId = null
    }
  }
}
