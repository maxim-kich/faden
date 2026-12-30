// The recovery key: 28 characters the writer keeps, which unlock the account
// key when no device is left. A new one can be made at any time; each has a
// number, and the highest counts.
import { AccountKey } from "./accountKey";
import {
  aesKey,
  BOX,
  checkFormat,
  exactly,
  fields,
  hkdf,
  join,
  lockBox,
  openBox,
  readU32,
  refuse,
  same,
  sha256,
  subtle,
  u32,
  utf8,
  type Bytes,
  type Random,
} from "./bytes";

const FORMAT = 1;
const LAST = 0xffffffff;
/** Format, number and box; the proof follows. */
const BEFORE_PROOF = 1 + 4 + BOX + 32;
const LENGTH = BEFORE_PROOF + 32;

// ---- The 28 characters ----

// Without I, L, O and U, which are easily taken for others.
const CHARACTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const COUNT = 28;
/** Spaces, line breaks and every kind of hyphen and dash: what a person, a
 *  phone's keyboard or a word processor puts between the groups. */
export const SEPARATORS =
  /[\t-\r \u00a0\u00ad\u2000-\u200b\u2028\u2029\u202f\u2060\u3000\ufeff\-\u2010-\u2015\u2212\ufe63\uff0d]/g;

const checksum = async (key: Bytes) =>
  (await sha256(fields("faden/recovery-check/1", key))).slice(0, 2);

/** 16 bytes and the first 12 bits of their checksum, five bits a character. */
export async function writeCode(key: Bytes): Promise<string> {
  const bytes = join(key, await checksum(key));
  let code = "";
  for (let i = 0; i < COUNT; i++) {
    let value = 0;
    for (let bit = i * 5; bit < i * 5 + 5; bit++)
      value = value * 2 + ((bytes[bit >> 3] >> (7 - (bit % 8))) & 1);
    code += (i && i % 4 === 0 ? "-" : "") + CHARACTERS[value];
  }
  return code;
}
/** The key of a code as a person types it. */
async function readCode(typed: string): Promise<Bytes> {
  const left = typed.replace(SEPARATORS, "");
  if (/[^0-9A-TV-Za-tv-z]/.test(left)) refuse("code-character");
  if (left.length < COUNT) refuse("code-short");
  if (left.length > COUNT) refuse("code-long");
  const code = left.toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1");
  const bytes = new Uint8Array(18);
  for (let i = 0; i < COUNT; i++) {
    const value = CHARACTERS.indexOf(code[i]);
    for (let bit = 0; bit < 5; bit++) {
      const to = i * 5 + bit;
      bytes[to >> 3] |= ((value >> (4 - bit)) & 1) << (7 - (to % 8));
    }
  }
  const key = bytes.slice(0, 16);
  const sum = await checksum(key);
  if (bytes[16] !== sum[0] || bytes[17] !== (sum[1] & 0xf0))
    refuse("code-mistyped");
  return key;
}
/** Refuses a code with a typing mistake, before anything is tried with it. */
export async function checkCode(typed: string): Promise<void> {
  await readCode(typed);
}

// ---- The account key, locked with it ----

const lockOf = async (key: Bytes) =>
  aesKey(await hkdf(key, utf8("faden/recovery/1"), 32));
const boxBound = (set: Bytes, number: number) =>
  fields("faden/recovery/1", set, u32(number));
const proofBound = (set: Bytes, before: Bytes) =>
  fields("faden/recovery-proof/1", set, before);

/** The account key locked with a recovery key, and that key's code. */
export type Recovery = { code: string; number: number; locked: Bytes };
export async function makeRecoveryWith(
  account: AccountKey,
  before: Uint8Array | null,
  random: Random,
): Promise<Recovery> {
  const last = before === null ? 0 : await checkRecovery(account, before);
  if (last === LAST) refuse("last-number");
  return makeNumbered(account, last + 1, random);
}
export async function makeNumbered(
  account: AccountKey,
  number: number,
  random: Random,
): Promise<Recovery> {
  const numberBytes = u32(number);
  if (number < 1) refuse("bad-input");
  const key = random(16);
  const box = await lockBox(
    await lockOf(key),
    boxBound(account.set, number),
    account.bytesToKeep(),
    random,
  );
  const start = join(Uint8Array.of(FORMAT), numberBytes, box);
  const proof = await subtle().sign(
    "HMAC",
    account.proofs,
    proofBound(account.set, start),
  );
  return {
    code: await writeCode(key),
    number,
    locked: join(start, new Uint8Array(proof)),
  };
}

function numberOf(locked: Uint8Array) {
  checkFormat(locked, FORMAT);
  if (locked.length !== LENGTH) refuse("damaged");
  return readU32(locked, 1) || refuse("damaged");
}

/**
 * The number of a locked account key, once it is certain that it was made with
 * this account key. A signed-in device doesn't have the recovery key, so it
 * can't open it; without the proof, any bytes with a high number would pass
 * for the newest and lock the writer out. What is refused here is never kept.
 */
export async function checkRecovery(
  account: AccountKey,
  locked: Uint8Array,
): Promise<number> {
  const number = numberOf(locked);
  const proven = await subtle().verify(
    "HMAC",
    account.proofs,
    locked.slice(BEFORE_PROOF),
    proofBound(account.set, locked.slice(0, BEFORE_PROOF)),
  );
  return proven ? number : refuse("damaged");
}

/** What the server has, against what this device has: `newer` is to be taken;
 *  for `older` the server gets this device's. `different` has the same number
 *  and other bytes: two devices each made one. */
export async function compareRecovery(
  account: AccountKey,
  mine: Uint8Array,
  theirs: Uint8Array,
): Promise<"newer" | "same" | "older" | "different"> {
  const there = await checkRecovery(account, theirs);
  const here = await checkRecovery(account, mine);
  if (there !== here) return there > here ? "newer" : "older";
  return same(mine, theirs) ? "same" : "different";
}

/** Opens the account key of the key set `set` with the code. */
export async function openRecovery(
  typed: string,
  set: Uint8Array,
  locked: Uint8Array,
): Promise<{ account: AccountKey; number: number }> {
  // The format first: a newer one may have another kind of code.
  const number = numberOf(locked);
  const asked = exactly(set, 16);
  const key = await readCode(typed);
  const bytes = await openBox(
    await lockOf(key),
    boxBound(asked, number),
    locked.slice(5, BEFORE_PROOF),
  );
  const account = await AccountKey.from(bytes);
  if (!same(account.set, asked)) refuse("damaged");
  await checkRecovery(account, locked);
  return { account, number };
}
