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
import { MAX_BID_CENTS, validBidCents } from "@homegentic/shared/money";

/** A bid after the homeowner triggers reveal — amount is now visible. */
export interface RevealedBid {
  id:           string;
  requestId:    string;
  contractor:   string;
  /** null when the bid couldn't be read (see `readable`). */
  amountCents:  number | null;
  /** false when the ciphertext didn't decrypt to a valid amount; such a bid never wins. */
  readable:     boolean;
  timelineDays: number;
  submittedAt:  number;
  isWinner:     boolean;  // true for the lowest readable price
}

/**
 * Encode amountCents as a 4-byte little-endian Uint8Array. ICPSwap audit
 * F3: refuses anything that isn't a valid bid instead of wrapping it (the
 * old `>>> 0` turned NaN into 0 and -1 into 4,294,967,295).
 */
function encodeAmountCents(amountCents: number): Uint8Array {
  if (!validBidCents(amountCents)) {
    throw new RangeError(`A sealed bid must be a whole number of cents from 1 to ${MAX_BID_CENTS}`);
  }
  const buf = new Uint8Array(4);
  let n = amountCents;
  for (let i = 0; i < 4; i++) {
    buf[i] = n % 256;
    n = Math.floor(n / 256);
  }
  return buf;
}

/**
 * Decode a 4-byte little-endian amount. null for anything else, including a
 * short plaintext (which used to read as $0, the lowest bid) and $0 itself.
 */
function decodeAmountCents(bytes: Uint8Array): number | null {
  if (bytes.length !== 4) return null;
  const n = bytes[0] + bytes[1] * 2 ** 8 + bytes[2] * 2 ** 16 + bytes[3] * 2 ** 24;
  return validBidCents(n) ? n : null;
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
  const plaintext = encodeAmountCents(amountCents);   // throws before any crypto
  const { DerivedPublicKey, IbeIdentity, IbeCiphertext, IbeSeed } =
    await import("@icp-sdk/vetkeys");
  const dpk      = DerivedPublicKey.deserialize(pubKeyBytes);
  const identity = IbeIdentity.fromBytes(homeownerPrincipalBytes);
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
  // No bids: the canister derives no key (cycle-drain CD-17), so there is
  // nothing to open.
  if (rawBids.length === 0) return [];
  const { DerivedPublicKey, EncryptedVetKey, IbeCiphertext } =
    await import("@icp-sdk/vetkeys");

  const dpk         = DerivedPublicKey.deserialize(pubKeyBytes);
  const encVetKey   = EncryptedVetKey.deserialize(encryptedKeyBytes);
  const vetKey      = encVetKey.decryptAndVerify(tsk, dpk, myPrincipalBytes);

  // One bid that won't decrypt or decode must not block the others, and
  // must never win (F3).
  const decoded = rawBids.map((b) => {
    let amountCents: number | null = null;
    try {
      const ct = IbeCiphertext.deserialize(new Uint8Array(b.ciphertext));
      amountCents = decodeAmountCents(ct.decrypt(vetKey));
    } catch {
      amountCents = null;
    }
    return { bid: b, amountCents };
  });

  const readable = decoded.flatMap((d) => (d.amountCents === null ? [] : [d.amountCents]));
  const minAmount = readable.length > 0 ? Math.min(...readable) : null;

  return decoded.map(({ bid, amountCents }) => ({
    id:           bid.id,
    requestId:    bid.requestId,
    contractor:   bid.contractor,
    amountCents,
    readable:     amountCents !== null,
    timelineDays: bid.timelineDays,
    submittedAt:  Number(bid.submittedAt) / 1_000_000,
    isWinner:     amountCents !== null && amountCents === minAmount,
  }));
}
