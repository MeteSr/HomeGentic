/**
 * Sealed-bid crypto (vetKeys IBE), used by quoteService.
 *
 *   - Contractor: IBE-encrypts amountCents with the canister's public key.
 *   - Canister: stores the ciphertext; after closeAt vetkd_derive_key derives
 *     the homeowner's IBE key.
 *   - Homeowner: receives the encrypted key and raw ciphertexts and decrypts
 *     them locally.
 *
 * IBE context "hg-bid-v1" must match IBE_CONTEXT in backend/quote/main.mo.
 */


/** A bid after the homeowner triggers reveal — amount is now visible. */
export interface RevealedBid {
  id:           string;
  requestId:    string;
  contractor:   string;
  amountCents:  number;
  timelineDays: number;
  submittedAt:  number;
  isWinner:     boolean;  // true for the lowest-price bid
}

/** Encode amountCents as a 4-byte little-endian Uint8Array. */
function encodeAmountCents(amountCents: number): Uint8Array {
  const buf = new Uint8Array(4);
  let n = amountCents >>> 0;   // treat as unsigned 32-bit
  buf[0] = n & 0xff; n >>>= 8;
  buf[1] = n & 0xff; n >>>= 8;
  buf[2] = n & 0xff; n >>>= 8;
  buf[3] = n & 0xff;
  return buf;
}

/** Decode a 4-byte little-endian Uint8Array to amountCents. */
function decodeAmountCents(bytes: Uint8Array): number {
  return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
}

/**
 * IBE identity for a sealed-bid request: the UTF-8 bytes of the request ID.
 * Must match `bidIdentity(requestId)` in backend/quote/main.mo, which derives
 * the reveal key for exactly this input (one key per request, L1).
 */
export function sealedBidIdentity(requestId: string): Uint8Array {
  return new TextEncoder().encode(requestId);
}

/**
 * IBE-encrypt an amountCents value to a sealed-bid request's identity.
 *
 * @param pubKeyBytes  - Raw bytes from canister `getIbePublicKey()`.
 * @param homeownerPrincipalBytes - IBE identity bytes: `sealedBidIdentity(requestId)`.
 * @param amountCents  - Bid amount in US cents.
 * @returns Serialized IbeCiphertext bytes to store in the canister.
 */
export async function ibeEncryptAmount(
  pubKeyBytes:             Uint8Array,
  homeownerPrincipalBytes: Uint8Array,
  amountCents:             number,
): Promise<Uint8Array> {
  const { DerivedPublicKey, IbeIdentity, IbeCiphertext, IbeSeed } =
    await import("@icp-sdk/vetkeys");
  const dpk      = DerivedPublicKey.deserialize(pubKeyBytes);
  const identity = IbeIdentity.fromBytes(homeownerPrincipalBytes);
  const plaintext = encodeAmountCents(amountCents);
  const ciphertext = IbeCiphertext.encrypt(dpk, identity, plaintext, IbeSeed.random());
  return ciphertext.serialize();
}

/**
 * Decrypt sealed bids using the homeowner's vetKey.
 *
 * @param encryptedKeyBytes  - `encryptedKey` from `revealBidsEncrypted()` canister call.
 * @param pubKeyBytes        - Raw bytes from `getIbePublicKey()`.
 * @param myPrincipalBytes   - IBE identity bytes, `sealedBidIdentity(requestId)` (must match canister input).
 * @param tsk                - The TransportSecretKey whose public key was sent to the canister.
 * @param rawBids            - SealedBid records from the canister.
 * @returns Decrypted RevealedBid array with isWinner set for the lowest price.
 */
export async function ibeDecryptBids(
  encryptedKeyBytes:  Uint8Array,
  pubKeyBytes:        Uint8Array,
  myPrincipalBytes:   Uint8Array,
  tsk:                import("@icp-sdk/vetkeys").TransportSecretKey,
  rawBids: Array<{
    id:           string;
    requestId:    string;
    contractor:   string;   // principal text
    ciphertext:   number[];
    timelineDays: number;
    submittedAt:  bigint;
  }>,
): Promise<RevealedBid[]> {
  const { DerivedPublicKey, EncryptedVetKey, IbeCiphertext } =
    await import("@icp-sdk/vetkeys");

  const dpk         = DerivedPublicKey.deserialize(pubKeyBytes);
  const encVetKey   = EncryptedVetKey.deserialize(encryptedKeyBytes);
  const vetKey      = encVetKey.decryptAndVerify(tsk, dpk, myPrincipalBytes);

  const decoded = rawBids.map((b) => {
    const ct          = IbeCiphertext.deserialize(new Uint8Array(b.ciphertext));
    const plaintext   = ct.decrypt(vetKey);
    const amountCents = decodeAmountCents(plaintext);
    return { bid: b, amountCents };
  });

  const minAmount = decoded.length > 0 ? Math.min(...decoded.map((d) => d.amountCents)) : 0;

  return decoded.map(({ bid, amountCents }) => ({
    id:           bid.id,
    requestId:    bid.requestId,
    contractor:   bid.contractor,
    amountCents,
    timelineDays: bid.timelineDays,
    submittedAt:  Number(bid.submittedAt) / 1_000_000,
    isWinner:     amountCents === minAmount,
  }));
}
