// settings gains bidStatusReaderEntries: the Bid to List email Worker's
// reader role (relayGetProposalStatuses), empty until deploy.sh grants it.
// Every other settings value is carried over as it is.
module {
  type OldActor = {
    settings : {
      var platformFeeCents : Nat;
      var showingRelayEntries : [Principal];
      var isPaused : Bool;
      var pauseExpiryNs : ?Int;
      var maxUpdatesPerMin : Nat;
      var adminInitialized : Bool;
      var adminListEntries : [Principal];
      var bootstrapNonce : ?Text
    }
  };
  type NewActor = {
    settings : {
      var platformFeeCents : Nat;
      var showingRelayEntries : [Principal];
      var isPaused : Bool;
      var pauseExpiryNs : ?Int;
      var maxUpdatesPerMin : Nat;
      var adminInitialized : Bool;
      var adminListEntries : [Principal];
      var bootstrapNonce : ?Text;
      var bidStatusReaderEntries : [Principal]
    }
  };

  public func migration(old : OldActor) : NewActor {
    let s = old.settings;
    {
      settings = {
        var platformFeeCents = s.platformFeeCents;
        var showingRelayEntries = s.showingRelayEntries;
        var isPaused = s.isPaused;
        var pauseExpiryNs = s.pauseExpiryNs;
        var maxUpdatesPerMin = s.maxUpdatesPerMin;
        var adminInitialized = s.adminInitialized;
        var adminListEntries = s.adminListEntries;
        var bootstrapNonce = s.bootstrapNonce;
        var bidStatusReaderEntries = []
      }
    }
  }
}
