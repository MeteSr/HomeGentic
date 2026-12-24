// motoko-commandments 9: the values the mixins read and change move from
// bare actor vars into records with var fields, declared once in main.mo and
// passed to each mixin. Every value is carried over as it is; nothing is
// dropped or changed.
module {
  type OldActor = {
    var roomCounter : Nat;
    var fixtureCounter : Nat;
    var payCanisterId : Text;
    var jobCanisterId : ?Principal;
    var approvalCounter : Nat;
    var notifierEntries : [Principal];
    var successionClaimCounter : Nat;
    var notifyLatestSeq : Nat;
    var moveInTaskCounter : Nat;
    var isPaused : Bool;
    var pauseExpiryNs : ?Int;
    var admins : [Principal];
    var identityRelayEntries : [Principal];
    var quoteCanisterId : Text;
    var listingCanisterId : Text;
    var photoCanisterId : Text;
    var billsCanisterId : Text;
    var reportCanisterId : Text;
    var maxUpdatesPerMin : Nat;
    var adminInitialized : Bool;
    var auditCanisterId : ?Principal;
    var trustedCanisterEntries : [Principal];
    var bootstrapNonce : ?Text
  };
  type NewActor = {
    canisterIds : {
      var payCanisterId : Text;
      var jobCanisterId : ?Principal;
      var quoteCanisterId : Text;
      var listingCanisterId : Text;
      var photoCanisterId : Text;
      var billsCanisterId : Text;
      var reportCanisterId : Text;
      var auditCanisterId : ?Principal
    };
    settings : {
      var notifierEntries : [Principal];
      var isPaused : Bool;
      var pauseExpiryNs : ?Int;
      var admins : [Principal];
      var identityRelayEntries : [Principal];
      var maxUpdatesPerMin : Nat;
      var adminInitialized : Bool;
      var trustedCanisterEntries : [Principal];
      var bootstrapNonce : ?Text
    };
    counters : {
      var roomCounter : Nat;
      var fixtureCounter : Nat;
      var approvalCounter : Nat;
      var successionClaimCounter : Nat;
      var notifyLatestSeq : Nat;
      var moveInTaskCounter : Nat
    }
  };

  public func migration(old : OldActor) : NewActor {
    {
      canisterIds = {
        var payCanisterId = old.payCanisterId;
        var jobCanisterId = old.jobCanisterId;
        var quoteCanisterId = old.quoteCanisterId;
        var listingCanisterId = old.listingCanisterId;
        var photoCanisterId = old.photoCanisterId;
        var billsCanisterId = old.billsCanisterId;
        var reportCanisterId = old.reportCanisterId;
        var auditCanisterId = old.auditCanisterId
      };
      settings = {
        var notifierEntries = old.notifierEntries;
        var isPaused = old.isPaused;
        var pauseExpiryNs = old.pauseExpiryNs;
        var admins = old.admins;
        var identityRelayEntries = old.identityRelayEntries;
        var maxUpdatesPerMin = old.maxUpdatesPerMin;
        var adminInitialized = old.adminInitialized;
        var trustedCanisterEntries = old.trustedCanisterEntries;
        var bootstrapNonce = old.bootstrapNonce
      };
      counters = {
        var roomCounter = old.roomCounter;
        var fixtureCounter = old.fixtureCounter;
        var approvalCounter = old.approvalCounter;
        var successionClaimCounter = old.successionClaimCounter;
        var notifyLatestSeq = old.notifyLatestSeq;
        var moveInTaskCounter = old.moveInTaskCounter
      }
    }
  }
}
