// motoko-commandments 9: the values the mixins read and change move from
// bare actor vars into records with var fields, declared once in main.mo and
// passed to each mixin. Every value is carried over as it is; nothing is
// dropped or changed.
module {
  type OldActor = {
    var vetkdKeyName : Text;
    var contrCanisterId : Text;
    var paymentRelayEntries : [Principal];
    var feeCanisterId : Text;
    var payCanisterId : Text;
    var propCanisterId : Text
  };
  type NewActor = {
    canisterIds : {
      var contrCanisterId : Text;
      var feeCanisterId : Text;
      var payCanisterId : Text;
      var propCanisterId : Text
    };
    settings : {
      var vetkdKeyName : Text;
      var paymentRelayEntries : [Principal]
    }
  };

  public func migration(old : OldActor) : NewActor {
    {
      canisterIds = {
        var contrCanisterId = old.contrCanisterId;
        var feeCanisterId = old.feeCanisterId;
        var payCanisterId = old.payCanisterId;
        var propCanisterId = old.propCanisterId
      };
      settings = {
        var vetkdKeyName = old.vetkdKeyName;
        var paymentRelayEntries = old.paymentRelayEntries
      }
    }
  }
}
