/**
 * Sealed-bid amounts (ICPSwap audit 2026-12-11, F3). The amount travels as a
 * 4-byte little-endian number inside an IBE ciphertext. Encoding used to wrap
 * (`>>> 0`: NaN → 0, -1 → 4,294,967,295, ≥ 2^32 → small), and a plaintext
 * shorter than 4 bytes decoded to $0, the lowest bid, so it "won". One
 * ciphertext that wouldn't decrypt threw and blocked the whole reveal.
 */
import { describe, it, expect, vi } from "vitest";

// A stand-in for the vetKeys library: a "ciphertext" is the plaintext itself,
// and [0xff] can't be read.
vi.mock("@icp-sdk/vetkeys", () => ({
  DerivedPublicKey: { deserialize: vi.fn(() => ({})) },
  EncryptedVetKey: { deserialize: vi.fn(() => ({ decryptAndVerify: () => ({}) })) },
  IbeIdentity: { fromBytes: vi.fn(() => ({})) },
  IbeSeed: { random: vi.fn(() => ({})) },
  IbeCiphertext: {
    encrypt: vi.fn((_k: unknown, _i: unknown, plaintext: Uint8Array) => ({ serialize: () => plaintext })),
    deserialize: vi.fn((bytes: Uint8Array) => {
      if (bytes.length === 1 && bytes[0] === 0xff) throw new Error("malformed ciphertext");
      return { decrypt: () => bytes };
    }),
  },
}));

import { ibeEncryptAmount, ibeDecryptBids } from "@/services/sealedBid";
import { MAX_BID_CENTS } from "@homegentic/shared/money";

const le = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

// The stand-in "encrypts" to the plaintext, so these see the encoding itself.
const encode = (n: number) => ibeEncryptAmount(new Uint8Array(), new Uint8Array(), n);
const decode = async (bytes: number[]) =>
  (
    await ibeDecryptBids(new Uint8Array(), new Uint8Array(), new Uint8Array(), {} as any, [
      { id: "b", requestId: "r1", contractor: "c", ciphertext: bytes, timelineDays: 1, submittedAt: 0n },
    ])
  )[0].amountCents;

describe("encoding an amount", () => {
  it("writes whole cents as 4 bytes, little-endian", async () => {
    expect(Array.from(await encode(1))).toEqual([1, 0, 0, 0]);
    expect(Array.from(await encode(MAX_BID_CENTS))).toEqual(le(MAX_BID_CENTS));
  });

  it.each([0, -1, 1.5, Number.NaN, MAX_BID_CENTS + 1, 2 ** 32, 2 ** 32 + 5])(
    "refuses %s instead of wrapping",
    async (n) => {
      await expect(encode(n)).rejects.toThrow(RangeError);
    },
  );
});

describe("decoding an amount", () => {
  it("reads 4 bytes back", async () => {
    expect(await decode(le(12_345))).toBe(12_345);
  });

  it.each([[[]], [[5]], [[1, 0, 0]], [[1, 0, 0, 0, 0]], [[0, 0, 0, 0]], [le(MAX_BID_CENTS + 1)]])(
    "treats %j as unreadable, not $0",
    async (bytes) => {
      expect(await decode(bytes)).toBeNull();
    },
  );
});

describe("ibeDecryptBids", () => {
  const bid = (id: string, ciphertext: number[]) => ({
    id,
    requestId: "r1",
    contractor: `c-${id}`,
    ciphertext,
    timelineDays: 3,
    submittedAt: 1_000_000n,
  });
  const reveal = (bids: ReturnType<typeof bid>[]) =>
    ibeDecryptBids(new Uint8Array(), new Uint8Array(), new Uint8Array(), {} as any, bids);

  it("leaves out bids it can't read, and never lets one win", async () => {
    const out = await reveal([
      bid("ok-low", le(5_000)),
      bid("ok-high", le(7_000)),
      bid("empty", []),
      bid("zero", [0, 0, 0, 0]),
      bid("garbage", [0xff]),
    ]);
    const by = Object.fromEntries(out.map((b) => [b.id, b]));
    expect(by["ok-low"]).toMatchObject({ amountCents: 5_000, readable: true, isWinner: true });
    expect(by["ok-high"]).toMatchObject({ amountCents: 7_000, readable: true, isWinner: false });
    for (const id of ["empty", "zero", "garbage"]) {
      expect(by[id]).toMatchObject({ amountCents: null, readable: false, isWinner: false });
    }
  });

  it("returns no bids without opening a key when there were none (cycle-drain CD-17)", async () => {
    // The canister sends an empty key for a request with no bids: deriving
    // one would cost a vetKD fee for nothing.
    const { EncryptedVetKey } = await import("@icp-sdk/vetkeys");
    vi.mocked(EncryptedVetKey.deserialize).mockClear();
    expect(await reveal([])).toEqual([]);
    expect(EncryptedVetKey.deserialize).not.toHaveBeenCalled();
  });

  it("names no winner when no bid can be read", async () => {
    const out = await reveal([bid("garbage", [0xff]), bid("empty", [])]);
    expect(out.some((b) => b.isWinner)).toBe(false);
  });

  it("marks a tie for lowest as two winners, as before", async () => {
    const out = await reveal([bid("a", le(900)), bid("b", le(900))]);
    expect(out.map((b) => b.isWinner)).toEqual([true, true]);
  });
});
