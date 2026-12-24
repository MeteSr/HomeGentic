// motoko-commandments 9: the values the mixins read and change move from
// bare actor vars into records with var fields, declared once in main.mo and
// passed to each mixin. Every value is carried over as it is; nothing is
// dropped or changed.
module {
  type OldActor = {
    var marketCanisterId : Text;
    var propCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var auditCanisterId : ?Principal;
    var trustedCanisterEntries : [Principal];
    var isPaused : Bool;
    var pauseExpiryNs : ?Int;
    var bootstrapNonce : ?Text;
    var sensorCanisterId : Text;
    var riskJobCanisterId : Text;
    var attestKeyName : Text
  };
  type NewActor = {
    canisterIds : {
      var marketCanisterId : Text;
      var propCanisterId : Text;
      var auditCanisterId : ?Principal;
      var sensorCanisterId : Text;
      var riskJobCanisterId : Text
    };
    settings : {
      var maxUpdatesPerMin : Nat;
      var adminInitialized : Bool;
      var adminListEntries : [Principal];
      var trustedCanisterEntries : [Principal];
      var isPaused : Bool;
      var pauseExpiryNs : ?Int;
      var bootstrapNonce : ?Text;
      var attestKeyName : Text
    }
  };

  public func migration(old : OldActor) : NewActor {
    {
      canisterIds = {
        var marketCanisterId = old.marketCanisterId;
        var propCanisterId = old.propCanisterId;
        var auditCanisterId = old.auditCanisterId;
        var sensorCanisterId = old.sensorCanisterId;
        var riskJobCanisterId = old.riskJobCanisterId
      };
      settings = {
        var maxUpdatesPerMin = old.maxUpdatesPerMin;
        var adminInitialized = old.adminInitialized;
        var adminListEntries = old.adminListEntries;
        var trustedCanisterEntries = old.trustedCanisterEntries;
        var isPaused = old.isPaused;
        var pauseExpiryNs = old.pauseExpiryNs;
        var bootstrapNonce = old.bootstrapNonce;
        var attestKeyName = old.attestKeyName
      }
    }
  }
}
