// motoko-commandments 9: the values the mixins read and change move from
// bare actor vars into records with var fields, declared once in main.mo and
// passed to each mixin. Every value is carried over as it is; nothing is
// dropped or changed.
module {
  type OldActor = {
    var agentCanisterId : Text;
    var feeCanisterId : Text;
    var platformFeeCents : Nat;
    var notifyLatestSeq : Nat;
    var propCanisterId : Text;
    var jobCanisterId : Text;
    var reportCanisterId : Text;
    var marketCanisterId : Text;
    var showingRelayEntries : [Principal];
    var isPaused : Bool;
    var pauseExpiryNs : ?Int;
    var photoCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var adminInitialized : Bool;
    var adminListEntries : [Principal];
    var bootstrapNonce : ?Text
  };
  type NewActor = {
    canisterIds : {
      var agentCanisterId : Text;
      var feeCanisterId : Text;
      var propCanisterId : Text;
      var jobCanisterId : Text;
      var reportCanisterId : Text;
      var marketCanisterId : Text;
      var photoCanisterId : Text
    };
    settings : {
      var platformFeeCents : Nat;
      var showingRelayEntries : [Principal];
      var isPaused : Bool;
      var pauseExpiryNs : ?Int;
      var maxUpdatesPerMin : Nat;
      var adminInitialized : Bool;
      var adminListEntries : [Principal];
      var bootstrapNonce : ?Text
    };
    counters : {
      var notifyLatestSeq : Nat
    }
  };

  public func migration(old : OldActor) : NewActor {
    {
      canisterIds = {
        var agentCanisterId = old.agentCanisterId;
        var feeCanisterId = old.feeCanisterId;
        var propCanisterId = old.propCanisterId;
        var jobCanisterId = old.jobCanisterId;
        var reportCanisterId = old.reportCanisterId;
        var marketCanisterId = old.marketCanisterId;
        var photoCanisterId = old.photoCanisterId
      };
      settings = {
        var platformFeeCents = old.platformFeeCents;
        var showingRelayEntries = old.showingRelayEntries;
        var isPaused = old.isPaused;
        var pauseExpiryNs = old.pauseExpiryNs;
        var maxUpdatesPerMin = old.maxUpdatesPerMin;
        var adminInitialized = old.adminInitialized;
        var adminListEntries = old.adminListEntries;
        var bootstrapNonce = old.bootstrapNonce
      };
      counters = {
        var notifyLatestSeq = old.notifyLatestSeq
      }
    }
  }
}
