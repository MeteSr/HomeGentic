import { idlFactory } from "@homegentic/shared/declarations/property";
import type { _SERVICE as PropertyCanister, RoomRecord } from "@homegentic/shared/types/property";
import { lazyActor } from "./lazyActor";
import { canisterError } from "./candid";

// Rooms and fixtures live on the property canister (merged from the old room canister).
const getActor = lazyActor<PropertyCanister>(idlFactory, () => (process.env as any).PROPERTY_CANISTER_ID || "");

// ─── Types ────────────────────────────────────────────────────────────────────

export interface Fixture {
  id:             string;
  brand:          string;
  model:          string;
  serialNumber:   string;
  installedDate:  string;   // YYYY-MM-DD or ""
  warrantyExpiry: string;   // YYYY-MM-DD or ""
  notes:          string;
}

export interface Room {
  id:          string;
  propertyId:  string;
  owner:       string;
  name:        string;
  floorName:   string;   // floor/level label e.g. "First Floor", "Basement", "1", "B2"
  floorType:   string;
  paintColor:  string;
  paintBrand:  string;
  paintCode:   string;
  notes:       string;
  fixtures:    Fixture[];
  createdAt:   bigint;
  updatedAt:   bigint;
}

export interface CreateRoomArgs {
  propertyId: string;
  name:       string;
  floorName:  string;
  floorType:  string;
  paintColor: string;
  paintBrand: string;
  paintCode:  string;
  notes:      string;
}

export interface UpdateRoomArgs {
  name:       string;
  floorName:  string;
  floorType:  string;
  paintColor: string;
  paintBrand: string;
  paintCode:  string;
  notes:      string;
}

export interface AddFixtureArgs {
  brand:          string;
  model:          string;
  serialNumber:   string;
  installedDate:  string;
  warrantyExpiry: string;
  notes:          string;
}

// ─── Mock state (populated at runtime via createRoom; seed.sh populates on real deployments) ──

// ─── Actor helpers ────────────────────────────────────────────────────────────

function mapRoom(r: RoomRecord): Room {
  return {
    id:          r.id,
    propertyId:  r.propertyId,
    owner:       r.owner.toString(),
    name:        r.name,
    floorName:   r.floorName ?? "",
    floorType:   r.floorType,
    paintColor:  r.paintColor,
    paintBrand:  r.paintBrand,
    paintCode:   r.paintCode,
    notes:       r.notes,
    fixtures:    r.fixtures.map((f) => ({
      id:             f.id,
      brand:          f.brand,
      model:          f.model,
      serialNumber:   f.serialNumber,
      installedDate:  f.installedDate,
      warrantyExpiry: f.warrantyExpiry,
      notes:          f.notes,
    })),
    createdAt: BigInt(r.createdAt),
    updatedAt: BigInt(r.updatedAt),
  };
}

function unwrap<T>(result: { ok: T } | { err: object }): T {
  if ("ok" in result) return result.ok;
  throw canisterError(result.err);
}

// ─── Service factory ──────────────────────────────────────────────────────────

/** E2E: window.__e2e_rooms (plain Room objects) replaces the canister. */
function e2eRooms(): Room[] | null {
  return typeof window !== "undefined" ? (window as any).__e2e_rooms ?? null : null;
}

function createRoomService() {
  return {
  async getRoomsByProperty(propertyId: string): Promise<Room[]> {
    const mock = e2eRooms();
    if (mock) return mock.filter((r) => String(r.propertyId) === String(propertyId));
    const actor = await getActor();
    return (await actor.getRoomsByProperty(propertyId)).map(mapRoom);
  },

  async createRoom(args: CreateRoomArgs): Promise<Room> {
    const mock = e2eRooms();
    if (mock) {
      const room: Room = { ...args, id: `ROOM_${mock.length + 1}`, owner: "", fixtures: [], createdAt: 0n, updatedAt: 0n };
      mock.push(room);
      return room;
    }
    const actor = await getActor();
    return mapRoom(unwrap(await actor.createRoom(args)));
  },

  async updateRoom(id: string, args: UpdateRoomArgs): Promise<Room> {
    const actor = await getActor();
    return mapRoom(unwrap(await actor.updateRoom(id, args)));
  },

  async deleteRoom(id: string): Promise<void> {
    const actor = await getActor();
    unwrap(await actor.deleteRoom(id));
  },

  async addFixture(roomId: string, args: AddFixtureArgs): Promise<Room> {
    const mock = e2eRooms();
    const room = mock?.find((r) => r.id === roomId);
    if (room) {
      room.fixtures = [...room.fixtures, { ...args, id: `FIX_${room.fixtures.length + 1}` }];
      return room;
    }
    const actor = await getActor();
    return mapRoom(unwrap(await actor.addFixture(roomId, args)));
  },

  async updateFixture(roomId: string, fixtureId: string, args: AddFixtureArgs): Promise<Room> {
    const actor = await getActor();
    return mapRoom(unwrap(await actor.updateFixture(roomId, fixtureId, args)));
  },

  /** No-op — this service has no in-memory mock state to reset. */
  reset() {},

  async removeFixture(roomId: string, fixtureId: string): Promise<Room> {
    const actor = await getActor();
    return mapRoom(unwrap(await actor.removeFixture(roomId, fixtureId)));
  },
  };
}

export const roomService = createRoomService();
