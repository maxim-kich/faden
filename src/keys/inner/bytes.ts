// The parts every locked thing is made of. The formats are described in
// docs/development/encryption.md, and they can't change once somebody has
// data: see there before changing a byte.
//
// What is in this folder is for src/keys/index.ts and the tests: it takes
// random bytes from its caller. The app uses only src/keys/index.ts.

export type Bytes = Uint8Array<ArrayBuffer>;
/** That many random bytes. Only tests pass anything but the browser's. */
export type Random = (length: number) => Bytes;
export const browserRandom: Random = (length) =>
  (globalThis.crypto ?? refuse("not-available")).getRandomValues(
    new Uint8Array(length),
  );

/** Why something was refused. */
export type Reason =
  /** No Web Crypto (a plain http address) or no CompressionStream. */
  | "not-available"
  /** The caller's mistake: a wrong id, number, name or content. */
  | "bad-input"
  /** Made by a newer Faden. Nothing may be written over it. */
  | "newer-format"
  | "damaged"
  | "too-large"
  /** The wrong key, id or version, or changed bytes: which can't be told. */
  | "cannot-open"
  | "code-character"
  | "code-short"
  | "code-long"
  | "code-mistyped"
  /** No recovery key can follow the one with the highest number. */
  | "last-number"
  /** The browser couldn't do its part. */
  | "failed";
/** Says why, and nothing else: never a key, a code or a text. */
export class KeysError extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
    this.name = "KeysError";
  }
}
export const refuse = (reason: Reason): never => {
  throw new KeysError(reason);
};

export const subtle = (): SubtleCrypto =>
  globalThis.crypto?.subtle ?? refuse("not-available");

/** Text as UTF-8. Half a surrogate pair is refused: encoders replace it
 *  without a word, and two ids could become one. */
export function utf8(text: string): Bytes {
  if (typeof text !== "string" || /\p{Surrogate}/u.test(text))
    return refuse("bad-input");
  return new TextEncoder().encode(text) as Bytes;
}
/** The text of UTF-8 bytes, exactly: bad bytes are refused, and a byte order
 *  mark at the start stays. */
export function textOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return refuse("damaged");
  }
}

/** Text of 1 to `most` encoded bytes. */
export function shortText(text: string, most: number): Bytes {
  const bytes = utf8(text);
  return bytes.length > 0 && bytes.length <= most ? bytes : refuse("bad-input");
}
export const exactly = (bytes: Uint8Array, length: number): Bytes =>
  bytes instanceof Uint8Array && bytes.length === length
    ? new Uint8Array(bytes)
    : refuse("bad-input");

export function u32(value: number): Bytes {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    return refuse("bad-input");
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}
export function u64(value: number): Bytes {
  if (!Number.isSafeInteger(value) || value < 0) return refuse("bad-input");
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  return bytes;
}
export const readU32 = (bytes: Uint8Array, at: number) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at);

export function join(...parts: Uint8Array[]): Bytes {
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
export const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** Fields one after another, each after its length, so that no two lists of
 *  fields give the same bytes. A label is given as text. */
export const fields = (...list: (Uint8Array | string)[]): Bytes =>
  join(
    ...list.flatMap((field) => {
      const bytes = typeof field === "string" ? utf8(field) : field;
      return [u32(bytes.length), bytes];
    }),
  );

/** An id as the server and its address have it: 32 characters. */
export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
export const idFromHex = (hex: string): Bytes =>
  typeof hex === "string" && /^[0-9a-f]{32}$/.test(hex)
    ? Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16))
    : refuse("bad-input");

export const sha256 = async (bytes: Bytes): Promise<Bytes> =>
  new Uint8Array(await subtle().digest("SHA-256", bytes));

/** HKDF-SHA-256: another key from `secret`, for the job `label` names. */
export async function hkdf(
  secret: Bytes,
  label: Bytes,
  length: number,
  salt: Bytes = new Uint8Array(32),
): Promise<Bytes> {
  const key = await subtle().importKey("raw", secret, "HKDF", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await subtle().deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: label },
      key,
      length * 8,
    ),
  );
}

export const aesKey = (bytes: Bytes) =>
  subtle().importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
export const hmacKey = (bytes: Bytes) =>
  subtle().importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);

const NONCE = 12;
/** What a box adds to what is in it: the nonce before, the tag after. */
export const BOX = NONCE + 16;
/** Locks `inside` with AES-256-GCM and a new nonce. `bound` isn't in the box,
 *  but it opens only with the same. */
export async function lockBox(
  key: CryptoKey,
  bound: Bytes,
  inside: Bytes,
  random: Random,
): Promise<Bytes> {
  const iv = random(NONCE);
  const locked = await subtle().encrypt(
    { name: "AES-GCM", iv, additionalData: bound },
    key,
    inside,
  );
  return join(iv, new Uint8Array(locked));
}
export async function openBox(
  key: CryptoKey,
  bound: Bytes,
  box: Bytes,
): Promise<Bytes> {
  const crypto = subtle();
  try {
    return new Uint8Array(
      await crypto.decrypt(
        {
          name: "AES-GCM",
          iv: box.slice(0, NONCE),
          additionalData: bound,
        },
        key,
        box.slice(NONCE),
      ),
    );
  } catch {
    return refuse("cannot-open");
  }
}

/** The first byte of everything locked is its format. A higher one than this
 *  code knows is a newer Faden's, whatever its length. */
export function checkFormat(bytes: Uint8Array, known: number) {
  if (!(bytes instanceof Uint8Array)) refuse("bad-input");
  if (!bytes.length || bytes[0] === 0) refuse("damaged");
  if (bytes[0] > known) refuse("newer-format");
}
