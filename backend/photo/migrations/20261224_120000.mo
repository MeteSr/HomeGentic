import Map "mo:core/Map";

// Drops `photos`, the [Nat8] photo store from before the chain. The first
// migration set it to an empty map and nothing has written it since, so no
// photo is lost; the postupgrade hook that drained it into `photoStore` is gone.
module {
  type ConstructionPhase =
    {
      #Drywall;
      #Electrical;
      #Finishing;
      #Foundation;
      #Framing;
      #HVAC;
      #Insulation;
      #Listing;
      #Plumbing;
      #PostConstruction;
      #PreConstruction;
      #Warranty
    };
  type LegacyPhoto =
    {
      approvals : [Principal];
      createdAt : Int;
      data : [Nat8];
      description : Text;
      hash : Text;
      id : Text;
      jobId : Text;
      owner : Principal;
      phase : ConstructionPhase;
      propertyId : Text;
      size : Nat;
      verified : Bool
    };
  type OldActor = { photos : Map.Map<Text, LegacyPhoto> };
  type NewActor = {};

  public func migration(_ : OldActor) : NewActor { {} };
};
