import Array "mo:core/Array";
import Blob "mo:core/Blob";
import Char "mo:core/Char";
import Debug "mo:core/Debug";
import Map "mo:core/Map";
import Int "mo:core/Int";
import Iter "mo:core/Iter";
import List "mo:core/List";
import Nat "mo:core/Nat";
import Nat8 "mo:core/Nat8";
import Option "mo:core/Option";
import Order "mo:core/Order";
import Principal "mo:core/Principal";
import Random "mo:core/Random";
import Result "mo:core/Result";
import Set "mo:core/Set";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Timer "mo:core/Timer";
import Index "../../shared/Index";
import Uuid "../../shared/Uuid";
import RateLimit "../../shared/RateLimit";
import Admin "../../shared/Admin";
import Canisters "../../shared/Canisters";
import Inspect "../../shared/Inspect";
import ApiDoc "../ApiDoc";
import Insurance "../Insurance";
import HouseGuide "../HouseGuide";
import Hoa "../Hoa";
import HomeFinance "../HomeFinance";
import FloodZone "../FloodZone";
import Handover "../Handover";
import MoveIn "../MoveIn";
import SystemYears "../SystemYears";
import PropertyTax "../PropertyTax";
import Succession "../Succession";
import Notify "../../shared/Notify";
import Runtime "mo:core/Runtime";
import Oql "../../shared/Oql";
import Dates "../../shared/Dates";
import PropertyOql "../PropertyOql";
import Types "../Types";

mixin (
  readRoomCounter : () -> Nat,
  writeRoomCounter : Nat -> (),
  readFixtureCounter : () -> Nat,
  writeFixtureCounter : Nat -> (),
  requireActive : Principal -> Result.Result<(), Types.Error>,
  checkAuthorized : (Text, Principal, Bool) -> Bool,
  roomsByProperty : Index.Index,
  putRoom : Types.RoomRecord -> (),
  rooms : Map.Map<Text, Types.RoomRecord>,
  MAX_ROOMS_PER_PROPERTY : Nat,
  isAdmin : Principal -> Bool,
  roomIndexes : [Index.Keyed<Types.RoomRecord>],
  MAX_FIXTURES_PER_ROOM : Nat,
  isTrustedCanister : Principal -> Bool
) {
  // ─── Room / Fixture CRUD (merged from room canister) ─────────────────────

  private func nextRoomId() : Text {
    writeRoomCounter(readRoomCounter() + 1);
    "ROOM_" # readRoomCounter().toText()
  };

  private func nextFixtureId() : Text {
    writeFixtureCounter(readFixtureCounter() + 1);
    "FIX_" # readFixtureCounter().toText()
  };

  /// Create a new room for a property. Caller becomes the owner.
  public shared (msg) func createRoom(args : Types.CreateRoomArgs) : async Result.Result<Types.RoomRecord, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    if Text.size(args.propertyId) == 0 { return #err(#InvalidInput("propertyId cannot be empty")) };
    if not checkAuthorized(args.propertyId, msg.caller, true) { return #err(#NotAuthorized) };
    if Text.size(args.name) == 0 { return #err(#InvalidInput("name cannot be empty")) };
    if Text.size(args.name) > 100 { return #err(#InvalidInput("name exceeds 100 characters")) };
    if Text.size(args.floorName) > 100 { return #err(#InvalidInput("floorName exceeds 100 characters")) };
    if Text.size(args.floorType) > 100 { return #err(#InvalidInput("floorType exceeds 100 characters")) };
    if Text.size(args.paintColor) > 100 { return #err(#InvalidInput("paintColor exceeds 100 characters")) };
    if Text.size(args.paintBrand) > 100 { return #err(#InvalidInput("paintBrand exceeds 100 characters")) };
    if Text.size(args.paintCode) > 50 { return #err(#InvalidInput("paintCode exceeds 50 characters")) };
    if Text.size(args.notes) > 2000 { return #err(#InvalidInput("notes exceed 2000 characters")) };
    // M-5: bound rooms per property.
    if Index.count(roomsByProperty, args.propertyId) >= MAX_ROOMS_PER_PROPERTY {
      return #err(#InvalidInput("A property can have at most " # MAX_ROOMS_PER_PROPERTY.toText() # " rooms"))
    };

    let now = Time.now();
    let room : Types.RoomRecord = {
      id = nextRoomId();
      propertyId = args.propertyId;
      owner = msg.caller;
      name = args.name;
      floorName = args.floorName;
      floorType = args.floorType;
      paintColor = args.paintColor;
      paintBrand = args.paintBrand;
      paintCode = args.paintCode;
      notes = args.notes;
      fixtures = [];
      createdAt = now;
      updatedAt = now
    };
    putRoom(room);
    #ok(room)
  };

  /// Room data (fixture serial numbers, notes) is visible to anyone with
  /// access to the property, admins and trusted canisters.
  private func canReadRooms(propertyId : Text, caller : Principal) : Bool {
    checkAuthorized(propertyId, caller, false) or isAdmin(caller) or isTrustedCanister(caller)
  };

  /// M-3: room writes are authorised by the caller's current write access to
  /// the room's property, not by who created the room — so a previous owner
  /// or a removed manager loses control, and the current owner gains it.
  private func canWriteRoom(room : Types.RoomRecord, caller : Principal) : Bool {
    checkAuthorized(room.propertyId, caller, true)
  };

  /// Fetch a single room by ID.
  public query (msg) func getRoom(id : Text) : async Result.Result<Types.RoomRecord, Types.Error> {
    switch rooms.get(id) {
      case null { #err(#NotFound) }
      case ?r {
        if not canReadRooms(r.propertyId, msg.caller) { return #err(#NotAuthorized) };
        #ok(r)
      }
    }
  };

  /// Fetch all rooms for a property ([] for callers without access).
  public query (msg) func getRoomsByProperty(propertyId : Text) : async [Types.RoomRecord] {
    if not canReadRooms(propertyId, msg.caller) { return [] };
    Index.records(roomsByProperty, propertyId, rooms).toArray(

    )
  };

  /// Update room metadata. Requires write access to the room's property.
  public shared (msg) func updateRoom(id : Text, args : Types.UpdateRoomArgs) : async Result.Result<Types.RoomRecord, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch rooms.get(id) {
      case null { #err(#NotFound) }
      case ?existing {
        if not canWriteRoom(existing, msg.caller) { return #err(#NotAuthorized) };
        if Text.size(args.name) == 0 { return #err(#InvalidInput("name cannot be empty")) };
        if Text.size(args.name) > 100 { return #err(#InvalidInput("name exceeds 100 characters")) };
        if Text.size(args.floorName) > 100 { return #err(#InvalidInput("floorName exceeds 100 characters")) };
        if Text.size(args.floorType) > 100 { return #err(#InvalidInput("floorType exceeds 100 characters")) };
        if Text.size(args.paintColor) > 100 { return #err(#InvalidInput("paintColor exceeds 100 characters")) };
        if Text.size(args.paintBrand) > 100 { return #err(#InvalidInput("paintBrand exceeds 100 characters")) };
        if Text.size(args.paintCode) > 50 { return #err(#InvalidInput("paintCode exceeds 50 characters")) };
        if Text.size(args.notes) > 2000 { return #err(#InvalidInput("notes exceed 2000 characters")) };

        let updated : Types.RoomRecord = {
          id = existing.id;
          propertyId = existing.propertyId;
          owner = existing.owner;
          name = args.name;
          floorName = args.floorName;
          floorType = args.floorType;
          paintColor = args.paintColor;
          paintBrand = args.paintBrand;
          paintCode = args.paintCode;
          notes = args.notes;
          fixtures = existing.fixtures;
          createdAt = existing.createdAt;
          updatedAt = Time.now()
        };
        putRoom(updated);
        #ok(updated)
      }
    }
  };

  /// Delete a room and all its fixtures. Requires write access to the property.
  public shared (msg) func deleteRoom(id : Text) : async Result.Result<(), Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch rooms.get(id) {
      case null { #err(#NotFound) }
      case ?room {
        if not canWriteRoom(room, msg.caller) { return #err(#NotAuthorized) };
        Index.delete(rooms, roomIndexes, id);
        #ok(())
      }
    }
  };

  /// Add a fixture to a room. Requires write access to the room's property.
  public shared (msg) func addFixture(roomId : Text, args : Types.AddFixtureArgs) : async Result.Result<Types.RoomRecord, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch rooms.get(roomId) {
      case null { #err(#NotFound) }
      case ?room {
        if not canWriteRoom(room, msg.caller) { return #err(#NotAuthorized) };
        if Text.size(args.brand) > 100 { return #err(#InvalidInput("brand exceeds 100 characters")) };
        if Text.size(args.model) > 100 { return #err(#InvalidInput("model exceeds 100 characters")) };
        if Text.size(args.serialNumber) > 100 { return #err(#InvalidInput("serialNumber exceeds 100 characters")) };
        if Text.size(args.installedDate) > 20 { return #err(#InvalidInput("installedDate exceeds 20 characters")) };
        if Text.size(args.warrantyExpiry) > 20 { return #err(#InvalidInput("warrantyExpiry exceeds 20 characters")) };
        if Text.size(args.notes) > 1000 { return #err(#InvalidInput("notes exceed 1000 characters")) };
        // M-5: bound fixtures per room.
        if room.fixtures.size() >= MAX_FIXTURES_PER_ROOM {
          return #err(#InvalidInput("A room can have at most " # MAX_FIXTURES_PER_ROOM.toText() # " fixtures"))
        };

        let fixture : Types.Fixture = {
          id = nextFixtureId();
          brand = args.brand;
          model = args.model;
          serialNumber = args.serialNumber;
          installedDate = args.installedDate;
          warrantyExpiry = args.warrantyExpiry;
          notes = args.notes
        };
        let updated : Types.RoomRecord = {
          id = room.id;
          propertyId = room.propertyId;
          owner = room.owner;
          name = room.name;
          floorType = room.floorType;
          floorName = room.floorName;
          paintColor = room.paintColor;
          paintBrand = room.paintBrand;
          paintCode = room.paintCode;
          notes = room.notes;
          fixtures = room.fixtures.concat([fixture]);
          createdAt = room.createdAt;
          updatedAt = Time.now()
        };
        putRoom(updated);
        #ok(updated)
      }
    }
  };

  /// Update an existing fixture within a room.
  public shared (msg) func updateFixture(roomId : Text, fixtureId : Text, args : Types.AddFixtureArgs) : async Result.Result<Types.RoomRecord, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch rooms.get(roomId) {
      case null { #err(#NotFound) }
      case ?room {
        if not canWriteRoom(room, msg.caller) { return #err(#NotAuthorized) };
        if Text.size(args.brand) > 100 { return #err(#InvalidInput("brand exceeds 100 characters")) };
        if Text.size(args.model) > 100 { return #err(#InvalidInput("model exceeds 100 characters")) };
        if Text.size(args.serialNumber) > 100 { return #err(#InvalidInput("serialNumber exceeds 100 characters")) };
        if Text.size(args.installedDate) > 20 { return #err(#InvalidInput("installedDate exceeds 20 characters")) };
        if Text.size(args.warrantyExpiry) > 20 { return #err(#InvalidInput("warrantyExpiry exceeds 20 characters")) };
        if Text.size(args.notes) > 1000 { return #err(#InvalidInput("notes exceed 1000 characters")) };

        let found = room.fixtures.find(func(f) { f.id == fixtureId });
        switch found {
          case null { return #err(#NotFound) }
          case _ {}
        };

        let updatedFixtures = room.fixtures.map(func(f) {
          if f.id != fixtureId { f } else {
            {
              id = f.id;
              brand = args.brand;
              model = args.model;
              serialNumber = args.serialNumber;
              installedDate = args.installedDate;
              warrantyExpiry = args.warrantyExpiry;
              notes = args.notes
            }
          }
        });
        let updated : Types.RoomRecord = {
          id = room.id;
          propertyId = room.propertyId;
          owner = room.owner;
          name = room.name;
          floorType = room.floorType;
          floorName = room.floorName;
          paintColor = room.paintColor;
          paintBrand = room.paintBrand;
          paintCode = room.paintCode;
          notes = room.notes;
          fixtures = updatedFixtures;
          createdAt = room.createdAt;
          updatedAt = Time.now()
        };
        putRoom(updated);
        #ok(updated)
      }
    }
  };

  /// Remove a fixture from a room.
  public shared (msg) func removeFixture(roomId : Text, fixtureId : Text) : async Result.Result<Types.RoomRecord, Types.Error> {
    switch requireActive(msg.caller) { case #err(e) { return #err(e) } case _ {} };

    switch rooms.get(roomId) {
      case null { #err(#NotFound) }
      case ?room {
        if not canWriteRoom(room, msg.caller) { return #err(#NotAuthorized) };
        let updated : Types.RoomRecord = {
          id = room.id;
          propertyId = room.propertyId;
          owner = room.owner;
          name = room.name;
          floorType = room.floorType;
          floorName = room.floorName;
          paintColor = room.paintColor;
          paintBrand = room.paintBrand;
          paintCode = room.paintCode;
          notes = room.notes;
          fixtures = room.fixtures.filter(func(f) { f.id != fixtureId });
          createdAt = room.createdAt;
          updatedAt = Time.now()
        };
        putRoom(updated);
        #ok(updated)
      }
    }
  };

  /// Room-level metrics (total rooms and fixtures across all properties).
  public query func getRoomMetrics() : async Types.RoomMetrics {
    var totalFixtures = 0;
    for r in rooms.values() {
      totalFixtures += r.fixtures.size()
    };
    {
      totalRooms = rooms.size();
      totalFixtures
    }
  };

  /// A guide for AI assistants and other integrators to how this canister
  /// behaves: units, auth, what can't be undone, fees (service-discoverability
  /// skill, Layer 3; read through ICP MCP). Text in ./ApiDoc.mo.
  public query func getApiDoc() : async Text { ApiDoc.text() }

}
