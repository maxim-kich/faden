// The account key, and the keys worked out from it, one for each job.
import {
  aesKey,
  exactly,
  hkdf,
  hmacKey,
  utf8,
  type Bytes,
  type Random,
} from "./bytes";

/**
 * The key that locks everything of an account. Printing it, or making JSON of
 * it, shows no key: its bytes come out only by `bytesToKeep`.
 */
export class AccountKey {
  #bytes: Bytes;
  #set: Bytes;
  #serverProof: Bytes;
  private constructor(
    bytes: Bytes,
    set: Bytes,
    serverProof: Bytes,
    /** For the ids the server sees. */
    readonly ids: CryptoKey,
    /** Locks the key of each item. */
    readonly itemKeys: CryptoKey,
    /** Proves that something was made by who has this key. */
    readonly proofs: CryptoKey,
  ) {
    this.#bytes = bytes;
    this.#set = set;
    this.#serverProof = serverProof;
  }

  static async make(random: Random) {
    return AccountKey.from(random(32));
  }
  static async from(given: Uint8Array) {
    const bytes = exactly(given, 32);
    const part = (label: string, length = 32) =>
      hkdf(bytes, utf8(label), length);
    // The first three labels stay the same for good, whatever format items
    // have: with another proof the server would take nothing more, and with
    // other ids every file would be there twice.
    return new AccountKey(
      bytes,
      await part("faden/key-set/1", 16),
      await part("faden/server-proof/1"),
      await hmacKey(await part("faden/item-id/1")),
      await aesKey(await part("faden/item-key/1")),
      await hmacKey(await part("faden/recovery-proof/1")),
    );
  }

  /** The name of this key: 16 bytes that say nothing about it. The server
   *  knows it, and everything locked is bound to it. */
  get set(): Bytes {
    return this.#set.slice();
  }

  /** Shows the server that this device has the account key: 32 bytes that say
   *  nothing about the key. For the server alone, and never stored or logged:
   *  who knows them and is signed in can overwrite what the server holds. */
  proofForServer(): Bytes {
    return this.#serverProof.slice();
  }

  /** The key itself: to keep it on this device, to lock it with a recovery
   *  key, or to hand it to a device the writer adds. For nothing else. */
  bytesToKeep(): Bytes {
    return this.#bytes.slice();
  }
}
