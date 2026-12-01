// Candid interface for the market canister — keep in sync with backend/market/main.mo
// Lists the methods the apps call (neighbourhood score, the on-chain score and
// account deletion); add others here before calling them.
export const idlFactory = ({ IDL }: any) => {
  const Error = IDL.Variant({
    NotFound:      IDL.Null,
    NotAuthorized: IDL.Null,
    InvalidInput:  IDL.Text,
    Paused:        IDL.Null,
    RateLimited:   IDL.Null,
    Unavailable:   IDL.Text,
  });
  const StoredScore = IDL.Record({
    score:     IDL.Nat,
    zipCode:   IDL.Text,
    updatedAt: IDL.Int,
  });
  const ZipStats = IDL.Record({
    zipCode:    IDL.Text,
    mean:       IDL.Nat,
    median:     IDL.Nat,
    sampleSize: IDL.Nat,
    grade:      IDL.Text,
  });
  const ScoreEnvelope = IDL.Record({
    encryptedKey: IDL.Vec(IDL.Nat8),
    score:        IDL.Nat,
    zipCode:      IDL.Text,
    updatedAt:    IDL.Int,
  });
  return IDL.Service({
    submitScore:              IDL.Func([IDL.Text], [IDL.Variant({ ok: StoredScore, err: Error })], []),
    getZipStats:              IDL.Func([IDL.Text], [IDL.Variant({ ok: ZipStats, err: Error })], ["query"]),
    getNeighborhoodPublicKey: IDL.Func([], [IDL.Vec(IDL.Nat8)], []),
    getMyScoreEncrypted:      IDL.Func([IDL.Vec(IDL.Nat8)], [IDL.Variant({ ok: ScoreEnvelope, err: Error })], []),
    computePropertyScore:     IDL.Func([IDL.Text], [IDL.Opt(IDL.Nat)], []),
    deleteMyData:             IDL.Func([], [IDL.Variant({ ok: IDL.Nat, err: Error })], []),
  });
};
