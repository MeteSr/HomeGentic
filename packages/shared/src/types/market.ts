// Generated from ../declarations/market.ts by scripts/gen-declaration-types.mjs. Do not edit;
// change the declaration and run `npm run gen:declaration-types`.
import type { ActorMethod } from "@icp-sdk/core/agent";

export type Error =
  | { Paused: null }
  | { InvalidInput: string }
  | { NotFound: null }
  | { NotAuthorized: null }
  | { RateLimited: null }
  | { Unavailable: string };

export type ScoreEnvelope = {
  zipCode: string;
  score: bigint;
  updatedAt: bigint;
  encryptedKey: Uint8Array | number[];
};

export type ZipStats = {
  mean: bigint;
  sampleSize: bigint;
  zipCode: string;
  grade: string;
  median: bigint;
};

export type StoredScore = {
  zipCode: string;
  score: bigint;
  updatedAt: bigint;
};

/** The methods this declaration lists, for `lazyActor<_SERVICE>(idlFactory, canisterId)`. */
export interface _SERVICE {
  computePropertyScore: ActorMethod<[string], [] | [bigint]>;
  deleteMyData: ActorMethod<[], { ok: bigint } | { err: Error }>;
  getMyScoreEncrypted: ActorMethod<[Uint8Array | number[]], { ok: ScoreEnvelope } | { err: Error }>;
  getNeighborhoodPublicKey: ActorMethod<[], Uint8Array | number[]>;
  getZipStats: ActorMethod<[string], { ok: ZipStats } | { err: Error }>;
  submitScore: ActorMethod<[string], { ok: StoredScore } | { err: Error }>;
}
