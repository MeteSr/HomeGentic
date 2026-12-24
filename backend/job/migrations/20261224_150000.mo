// motoko-commandments 9: the values the mixins read and change move from
// bare actor vars into records with var fields, declared once in main.mo and
// passed to each mixin. Every value is carried over as it is; nothing is
// dropped or changed.
module {
  type OldActor = {
    var propCanisterId : Text;
    var photoCanisterId : Text;
    var contrCanisterId : Text;
    var isPaused : Bool;
    var feeCanisterId : Text;
    var payCanisterId : Text;
    var authorizedSensors : [Principal];
    var maxUpdatesPerMin : Nat;
    var maxReadsPerMin : Nat;
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var trustedCanisterEntries : [Principal];
    var bootstrapNonce : ?Text;
    var notifyLatestSeq : Nat;
    var inboxRelayEntries : [Principal];
    var pauseExpiryNs : ?Int
  };
  type NewActor = {
    canisterIds : {
      var propCanisterId : Text;
      var photoCanisterId : Text;
      var contrCanisterId : Text;
      var feeCanisterId : Text;
      var payCanisterId : Text
    };
    settings : {
      var isPaused : Bool;
      var authorizedSensors : [Principal];
      var maxUpdatesPerMin : Nat;
      var maxReadsPerMin : Nat;
      var adminInitialized : Bool;
      var adminListEntries : [Principal];
      var trustedCanisterEntries : [Principal];
      var bootstrapNonce : ?Text;
      var inboxRelayEntries : [Principal];
      var pauseExpiryNs : ?Int
    };
    counters : {
      var notifyLatestSeq : Nat
    }
  };

  public func migration(old : OldActor) : NewActor {
    {
      canisterIds = {
        var propCanisterId = old.propCanisterId;
        var photoCanisterId = old.photoCanisterId;
        var contrCanisterId = old.contrCanisterId;
        var feeCanisterId = old.feeCanisterId;
        var payCanisterId = old.payCanisterId
      };
      settings = {
        var isPaused = old.isPaused;
        var authorizedSensors = old.authorizedSensors;
        var maxUpdatesPerMin = old.maxUpdatesPerMin;
        var maxReadsPerMin = old.maxReadsPerMin;
        var adminInitialized = old.adminInitialized;
        var adminListEntries = old.adminListEntries;
        var trustedCanisterEntries = old.trustedCanisterEntries;
        var bootstrapNonce = old.bootstrapNonce;
        var inboxRelayEntries = old.inboxRelayEntries;
        var pauseExpiryNs = old.pauseExpiryNs
      };
      counters = {
        var notifyLatestSeq = old.notifyLatestSeq
      }
    }
  }
}
