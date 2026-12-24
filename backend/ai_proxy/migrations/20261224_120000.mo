// Drops `resendApiKey`, `openPermitApiKey` and `attomApiKey`, where a version
// before the chain kept third-party API keys. The first migration set them
// to "" and nothing has written them since, so nothing is lost; the
// postupgrade hook that wiped them is gone. The keys live in the voice Worker.
module {
  type OldActor = {
    var resendApiKey : Text;
    var openPermitApiKey : Text;
    var attomApiKey : Text;
  };
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} };
};
