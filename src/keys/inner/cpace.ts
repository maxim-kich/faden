// CPace on P-256 (draft-irtf-cfrg-cpace-21, suite
// CPACE-P256_XMD:SHA-256_SSWU_NU_-SHA256): two devices that know the same few
// digits get the same key, and whoever stands between them has one guess at the
// digits in each run, with nothing to try others on afterwards.
//
// Multiplying points is the browser's (ECDH gives the x of any point times a
// private key, and refuses points that aren't on the curve). Only two steps are
// worked out here, in BigInt: a point from the digits, and the y that belongs to
// a share's x. The first is the only one that sees a secret, and BigInt doesn't
// take the same time for each: it runs once for each try, and the digits are
// over with the pairing.
import { join, refuse, sha256, subtle, utf8, type Bytes } from "./bytes";

export const POINT = 65;
const CURVE = { name: "ECDH", namedCurve: "P-256" };
const SUITE = "CPaceP256_XMD:SHA-256_SSWU_NU_";
/** What SHA-256 takes in at once. */
const BLOCK = 64;

// ---- The curve: y² = x³ - 3x + B, modulo P ----

const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const A = P - 3n;
const B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const Z = P - 10n;
const mod = (n: bigint) => ((n % P) + P) % P;
function power(base: bigint, exponent: bigint) {
  let result = 1n;
  for (let e = exponent; e; e >>= 1n) {
    if (e & 1n) result = (result * base) % P;
    base = (base * base) % P;
  }
  return result;
}
const inverse = (n: bigint) => power(n, P - 2n);
/** The y for an `x`, or null if the curve has none there. */
function yFor(x: bigint) {
  const square = mod(x * x * x + A * x + B);
  const y = power(square, (P + 1n) / 4n);
  return (y * y) % P === square ? y : null;
}
const toNumber = (bytes: Uint8Array) =>
  bytes.reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);
const toBytes = (n: bigint): Bytes =>
  Uint8Array.from({ length: 32 }, (_, i) =>
    Number((n >> BigInt(8 * (31 - i))) & 255n),
  );
const point = (x: bigint, y: bigint) =>
  join(Uint8Array.of(4), toBytes(x), toBytes(y));

/** RFC 9380, simplified SWU: a point for any number. */
function mapToCurve(u: bigint) {
  const zu2 = mod(Z * u * u);
  const d = mod(zu2 * zu2 + zu2);
  const x = d
    ? mod(mod(-B * inverse(A)) * (1n + inverse(d)))
    : mod(B * inverse(mod(Z * A)));
  // One of the two is on the curve. Both are worked out each time, or how long
  // it takes would tell which.
  const other = mod(zu2 * x);
  const [y, otherY] = [yFor(x), yFor(other)];
  const [atX, atY] = y === null ? [other, otherY ?? refuse("failed")] : [x, y];
  return point(atX, (atY & 1n) === (u & 1n) ? atY : P - atY);
}
/** What a number modulo P is made from. */
const WIDE = 48;
/** RFC 9380, expand_message_xmd with SHA-256, for so many bytes: two blocks. */
async function expand(message: Bytes, label: Bytes) {
  const end = join(label, Uint8Array.of(label.length));
  const before = Uint8Array.of(0, WIDE, 0);
  const first = await sha256(join(new Uint8Array(BLOCK), message, before, end));
  const one = await sha256(join(first, Uint8Array.of(1), end));
  const mixed = first.map((byte, at) => byte ^ one[at]);
  const two = await sha256(join(mixed, Uint8Array.of(2), end));
  return join(one, two).slice(0, WIDE);
}

// ---- The exchange ----

/** Each part after its length, as CPace writes it: seven bits in a byte. */
const parts = (...list: Uint8Array[]): Bytes =>
  join(
    ...list.flatMap((part) => {
      const length: number[] = [];
      let n = part.length;
      for (; n > 127; n >>= 7) length.push((n & 127) | 128);
      return [Uint8Array.of(...length, n), part];
    }),
  );

/** What the digits are for. `about` is known to both sides and isn't sent;
 *  `session` is another one in each run. */
export type For = { secret: Bytes; about: Bytes; session: Bytes };

/** The point that both sides multiply. */
export async function generator({ secret, about, session }: For) {
  const suite = utf8(SUITE);
  // So much that the digits fill the first block whatever follows.
  const filled = parts(suite, secret).length;
  const zeros = new Uint8Array(Math.max(0, BLOCK - filled - 1));
  const message = parts(suite, secret, zeros, about, session);
  const u = await expand(message, utf8(`${SUITE}_DST`));
  return mapToCurve(mod(toNumber(u)));
}

/** The x of the point `theirs` times the secret number of `mine`. */
export async function sharedSecret(
  mine: CryptoKey,
  theirs: Bytes,
): Promise<Bytes> {
  // Browsers also take a point in other notations. Here it has one.
  if (theirs.length !== POINT || theirs[0] !== 4) refuse("damaged");
  const key = await subtle()
    .importKey("raw", theirs, CURVE, false, [])
    .catch(() => refuse("damaged"));
  return new Uint8Array(
    await subtle().deriveBits({ name: "ECDH", public: key }, mine, 256),
  );
}

/** What a side sends: its secret number times the generator. The browser tells
 *  only the x of it, and two points have that. Either will do, as both give the
 *  same key: it is the one whose y is even. */
export async function share(mine: CryptoKey, from: For) {
  const x = toNumber(await sharedSecret(mine, await generator(from)));
  const y = yFor(x) ?? refuse("failed");
  return point(x, y & 1n ? P - y : y);
}

/** A share, and what its side says openly beside it. */
export type Said = { share: Bytes; also: Bytes };
const said = (by: Said) => parts(by.share, by.also);
/** The key of this run. `first` is what the side said that began. */
export async function sessionKey(
  mine: CryptoKey,
  theirs: Said,
  session: Bytes,
  first: Said,
  second: Said,
) {
  const secret = await sharedSecret(mine, theirs.share);
  return sha256(
    join(
      parts(utf8(`${SUITE}_ISK`), session, secret),
      said(first),
      said(second),
    ),
  );
}

const proofKey = async (key: Bytes, session: Bytes) =>
  subtle().importKey(
    "raw",
    await sha256(join(utf8("CPaceMac"), session, key)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
/** Shows that the side that said `by` has `key`, and nothing of the key. */
export const prove = async (key: Bytes, session: Bytes, by: Said) =>
  new Uint8Array(
    await subtle().sign("HMAC", await proofKey(key, session), said(by)),
  );
export const isProven = async (
  key: Bytes,
  session: Bytes,
  by: Said,
  proof: Bytes,
) => subtle().verify("HMAC", await proofKey(key, session), proof, said(by));
