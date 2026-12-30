// Adding a device: how the account key gets from a device that has it to a new
// one through a server that must not learn it. The new device shows six
// digits and the writer types them on the old one. The digits are no secret:
// they are a fingerprint of what both devices saw, and differ when somebody
// stands between them. docs/development/encryption.md has the messages.
//
// Two small state machines, one for each side. They send nothing themselves:
// they take a message or a press and say what to send. One starts only by a
// press, and one that ended stays ended.
import { AccountKey } from "./accountKey";
import {
  aesKey,
  BOX,
  exactly,
  fields,
  hkdf,
  join,
  KeysError,
  lockBox,
  openBox,
  readU32,
  refuse,
  same,
  sha256,
  shortText,
  subtle,
  textOf,
  u32,
  utf8,
  type Bytes,
  type Random,
} from "./bytes";
import { NAME_LIMIT } from "./items";
import { checkRecovery, SEPARATORS } from "./recovery";

/** Why a pairing ended. */
export type Why =
  /** By the writer, or as the page was left. */
  | "stopped"
  /** Ten minutes are over, or the clock was set back. */
  | "late"
  | "wrong-digits"
  | "out-of-order"
  /** A message isn't what it has to be, or came again with other bytes. */
  | "changed"
  /** The other device has a newer Faden. */
  | "newer-format"
  /** The browser couldn't do its part on this device. */
  | "failed"
  /** On the new device: it was added, and has its key. */
  | "done";
export type Ended = { is: "ended"; why: Why };

const PROTOCOL = 1;
const COMMITMENT = 1;
const ANSWER = 2;
const REVEAL = 3;
const HANDOVER = 4;
const TEN_MINUTES = 10 * 60_000;
const TRIES = 3;
const POINT = 65;
const NUMBER = 32;

/** Where random bytes and key pairs come from. Only tests pass anything but
 *  the browser's. */
export type Chance = { random: Random; pair: () => Promise<CryptoKeyPair> };
export const browserPair = () =>
  subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);

// ---- What both sides work out ----

const message = (type: number, ...parts: Uint8Array[]) =>
  join(Uint8Array.of(PROTOCOL, type), ...parts);
const publicBytes = async (pair: CryptoKeyPair): Promise<Bytes> =>
  new Uint8Array(await subtle().exportKey("raw", pair.publicKey));

type Seen = {
  account: Bytes;
  set: Bytes;
  newPublic: Bytes;
  newNumber: Bytes;
  name: Bytes;
  oldPublic: Bytes;
  oldNumber: Bytes;
};
/** The name is part of it: were it left out, a server could choose one after
 *  it saw the old device's number, until the digits are the same. */
const commitment = (s: Pick<Seen, "newPublic" | "newNumber" | "name">) =>
  sha256(fields("faden/pair-commit/1", s.newPublic, s.newNumber, s.name));
const transcript = (s: Seen) =>
  sha256(
    fields(
      "faden/pair/1",
      s.account,
      s.set,
      s.newPublic,
      s.newNumber,
      s.name,
      s.oldPublic,
      s.oldNumber,
    ),
  );
async function digitsOf(seen: Bytes): Promise<string> {
  const bytes = await hkdf(seen, utf8("faden/pair-digits/1"), 8);
  const number = new DataView(bytes.buffer).getBigUint64(0);
  return String(number % 1_000_000n).padStart(6, "0");
}
/** What the two key pairs have in common. A point that isn't on the curve is
 *  refused by the browser. */
export async function sharedSecret(
  mine: CryptoKey,
  theirs: Bytes,
): Promise<Bytes> {
  if (theirs.length !== POINT || theirs[0] !== 4) refuse("damaged");
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const key = await subtle()
    .importKey("raw", theirs, curve, false, [])
    .catch(() => refuse("damaged"));
  return new Uint8Array(
    await subtle().deriveBits({ name: "ECDH", public: key }, mine, 256),
  );
}
async function handoverLock(mine: CryptoKey, theirs: Bytes, seen: Bytes) {
  const secret = await sharedSecret(mine, theirs);
  return aesKey(await hkdf(secret, utf8("faden/pair-key/1"), 32, seen));
}
const handoverBound = (seen: Bytes) => fields("faden/pair-key/1", seen);

// ---- What both sides keep to ----

/** What a caller does with a reply doesn't change the one that is kept. */
const copyOf = <T extends object>(reply: T): T =>
  "send" in reply && reply.send instanceof Uint8Array
    ? { ...reply, send: reply.send.slice() }
    : { ...reply };

/** One side of one pairing. `Reply` is what it says to a message. */
abstract class Side<Reply extends object> {
  #why: Why | null = null;
  #last: number;
  /** The messages taken, with what was said to each. */
  #taken: { type: number; bytes: Bytes; reply: Reply }[] = [];
  #turn: Promise<unknown> = Promise.resolve();

  protected constructor(private readonly started: number) {
    this.#last = started;
  }

  /** The type of the message that has to come next, if any. */
  protected abstract expected: number | null;
  /** Takes that message; whatever it throws ends the pairing. */
  protected abstract take(bytes: Bytes): Promise<Reply>;
  /** Lets go of every key and number. */
  protected abstract drop(): void;

  protected end(why: Why): Ended {
    this.#why ??= why;
    this.#taken = [];
    this.drop();
    return { is: "ended", why: this.#why };
  }

  /** The writer says no, or the page is left. Counts at once, also for what
   *  is being worked out. */
  stop(): Ended {
    return this.end("stopped");
  }

  /** One event after another, so that two at the same moment can't both be
   *  the first. */
  protected event<T extends object>(now: number, run: () => T | Promise<T>) {
    const turn = this.#turn.then(async (): Promise<T | Ended> => {
      if (this.#why) return this.end(this.#why);
      if (!(now >= this.#last && now < this.started + TEN_MINUTES))
        return this.end("late");
      this.#last = now;
      let result: T | Ended;
      try {
        result = copyOf(await run());
      } catch (error) {
        // Refused here means a wrong message; anything else is this
        // browser's own failure. What went wrong isn't passed on.
        const wrong =
          error instanceof KeysError && error.reason !== "not-available";
        result = this.end(wrong ? "changed" : "failed");
      }
      // Stopped meanwhile: what was worked out goes nowhere.
      return this.#why && this.#why !== "done" ? this.end(this.#why) : result;
    });
    this.#turn = turn;
    return turn;
  }

  /**
   * Takes a message the server passed on, `now` in milliseconds as from
   * `Date.now`. The same message again gets the same reply and changes
   * nothing. Anything else that isn't the next one ends the pairing.
   */
  receive(given: Uint8Array, now: number): Promise<Reply | Ended> {
    const bytes: Bytes = new Uint8Array(given);
    return this.event<Reply | Ended>(now, async () => {
      const again = this.#taken.find((t) => same(t.bytes, bytes));
      if (again) return again.reply;
      const [protocol, type] = bytes;
      if (protocol > PROTOCOL) return this.end("newer-format");
      if (protocol !== PROTOCOL || type === undefined)
        return this.end("changed");
      if (this.#taken.some((t) => t.type === type)) return this.end("changed");
      if (type !== this.expected) return this.end("out-of-order");
      const reply = await this.take(bytes.slice(2));
      this.#taken.push({ type, bytes, reply });
      return reply;
    });
  }
}

// ---- The new device ----

export type NewDeviceReply =
  /** Show the digits once `send` has reached the server. */
  | { is: "digits"; digits: string; send: Bytes }
  /** Ask whether the other device says that this one was added. */
  | { is: "question" };

type Mine = Pick<Seen, "account" | "newPublic" | "newNumber" | "name"> & {
  secret: CryptoKey;
};
export class NewDevice extends Side<NewDeviceReply> {
  #mine: Mine | null;
  #agreed: { lock: CryptoKey; seen: Bytes; set: Bytes } | null = null;
  #handed: { account: AccountKey; recovery: number } | null = null;
  protected expected: number | null = ANSWER;

  #first: Bytes;

  private constructor(now: number, mine: Mine, first: Bytes) {
    super(now);
    this.#mine = mine;
    this.#first = first;
  }
  /** The first message. */
  get send(): Bytes {
    return this.#first.slice();
  }

  /** The writer pressed Add this device. `account` is the account's id, as
   *  the sign-in gave it. */
  static async start(
    given: { account: Uint8Array; name: string; now: number },
    chance: Chance,
  ): Promise<NewDevice> {
    const { now } = given;
    const account = accountId(given.account);
    const name = shortText(given.name, NAME_LIMIT);
    const pair = await chance.pair();
    const mine = {
      account,
      name,
      newPublic: await publicBytes(pair),
      newNumber: chance.random(NUMBER),
      secret: pair.privateKey,
    };
    const first = message(COMMITMENT, await commitment(mine));
    return new NewDevice(now, mine, first);
  }

  protected async take(bytes: Bytes): Promise<NewDeviceReply> {
    if (this.expected === ANSWER) {
      if (bytes.length !== 16 + POINT + NUMBER) refuse("damaged");
      const { secret, ...mine } = this.#mine!;
      const set = bytes.slice(0, 16);
      const oldPublic = bytes.slice(16, 16 + POINT);
      const oldNumber = bytes.slice(16 + POINT);
      const seen = await transcript({ ...mine, set, oldPublic, oldNumber });
      const lock = await handoverLock(secret, oldPublic, seen);
      const digits = await digitsOf(seen);
      this.#agreed = { lock, seen, set };
      this.#mine = null;
      this.expected = HANDOVER;
      const { newPublic, newNumber, name } = mine;
      const send = message(REVEAL, newPublic, newNumber, name);
      return { is: "digits", digits, send };
    }
    if (bytes.length !== BOX + 32 + 4) refuse("damaged");
    const { lock, seen, set } = this.#agreed!;
    const inside = await openBox(lock, handoverBound(seen), bytes);
    const account = await AccountKey.from(inside.slice(0, 32));
    const recovery = readU32(inside, 32);
    if (!same(account.set, set) || !recovery) refuse("damaged");
    this.#handed = { account, recovery };
    this.#agreed = null;
    this.expected = null;
    return { is: "question" };
  }

  /**
   * The writer says that the other device shows this one as added. Only this
   * gives out the account key, and only once: a server that plays the old
   * device could have handed over a key of its own. `recovery` is the number
   * of the newest recovery key the old device knew.
   */
  yes(now: number) {
    return this.event(now, () => {
      if (!this.#handed) return { is: "not-yet" as const };
      const handed = this.#handed;
      this.end("done");
      return { is: "added" as const, ...handed };
    });
  }

  protected drop() {
    this.#mine = this.#agreed = this.#handed = null;
  }
}

// ---- The old device ----

export type OldDeviceReply =
  | { is: "answer"; send: Bytes }
  /** The digits can be typed. `name` is what the new device calls itself. */
  | { is: "ready"; name: string };
export type Typed =
  /** Nothing to compare with yet; not counted. */
  | { is: "not-yet" }
  /** Not six digits; not counted. */
  | { is: "not-six" }
  | { is: "wrong"; left: number }
  /** Show "Added", and keep `send` until the server has it. Whether the key
   *  arrived isn't known here. */
  | { is: "handed-over"; send: Bytes }
  /** The key was handed over before. These digits were compared with nothing:
   *  they may be another new device's, which needs a pairing of its own. */
  | { is: "done" };

type Given = { accountId: Bytes; key: AccountKey; recovery: number };
export class OldDevice extends Side<OldDeviceReply> {
  #given: Given | null;
  #answered: {
    secret: CryptoKey;
    oldPublic: Bytes;
    oldNumber: Bytes;
    committed: Bytes;
  } | null = null;
  #agreed: { lock: CryptoKey; seen: Bytes; digits: string } | null = null;
  #handedOver = false;
  #left = TRIES;
  #chance: Chance;
  protected expected: number | null = COMMITMENT;

  private constructor(now: number, given: Given, chance: Chance) {
    super(now);
    this.#given = given;
    this.#chance = chance;
  }

  /** The writer pressed Add a device. `account` is the account's id as this
   *  device's own sign-in gave it, never as it comes with a pairing;
   *  `recovery` is the newest locked account key known here. */
  static async start(
    given: {
      account: Uint8Array;
      key: AccountKey;
      recovery: Uint8Array;
      now: number;
    },
    chance: Chance,
  ): Promise<OldDevice> {
    const { key, now } = given;
    const id = accountId(given.account);
    const recovery = await checkRecovery(key, given.recovery);
    return new OldDevice(now, { accountId: id, key, recovery }, chance);
  }

  protected async take(bytes: Bytes): Promise<OldDeviceReply> {
    const { accountId: account, key } = this.#given!;
    if (this.expected === COMMITMENT) {
      if (bytes.length !== 32) refuse("damaged");
      const pair = await this.#chance.pair();
      const oldPublic = await publicBytes(pair);
      const oldNumber = this.#chance.random(NUMBER);
      const secret = pair.privateKey;
      this.#answered = { secret, oldPublic, oldNumber, committed: bytes };
      this.expected = REVEAL;
      const send = message(ANSWER, key.set, oldPublic, oldNumber);
      return { is: "answer", send };
    }
    const { secret, oldPublic, oldNumber, committed } = this.#answered!;
    const newPublic = bytes.slice(0, POINT);
    const newNumber = bytes.slice(POINT, POINT + NUMBER);
    const name = bytes.slice(POINT + NUMBER);
    if (!name.length || name.length > NAME_LIMIT) refuse("damaged");
    const theirs = { newPublic, newNumber, name };
    if (!same(await commitment(theirs), committed)) refuse("damaged");
    const ours = { account, set: key.set, oldPublic, oldNumber };
    const seen = await transcript({ ...theirs, ...ours });
    const lock = await handoverLock(secret, newPublic, seen);
    this.#agreed = { lock, seen, digits: await digitsOf(seen) };
    this.#answered = null;
    this.expected = null;
    return { is: "ready", name: textOf(name) };
  }

  /** The writer typed the digits the new device shows. They are compared with
   *  this device's own; only if they are the same is the key handed over. */
  type(typed: string, now: number): Promise<Typed | Ended> {
    return this.event<Typed | Ended>(now, async () => {
      if (this.#handedOver) return { is: "done" };
      if (!this.#agreed) return { is: "not-yet" };
      const digits = typed.replace(SEPARATORS, "");
      if (!/^[0-9]{6}$/.test(digits)) return { is: "not-six" };
      const { lock, seen } = this.#agreed;
      if (digits !== this.#agreed.digits) {
        this.#left--;
        return this.#left
          ? { is: "wrong", left: this.#left }
          : this.end("wrong-digits");
      }
      const { key, recovery } = this.#given!;
      const box = await lockBox(
        lock,
        handoverBound(seen),
        join(key.bytesToKeep(), u32(recovery)),
        this.#chance.random,
      );
      this.#handedOver = true;
      this.#given = this.#agreed = null;
      return { is: "handed-over", send: message(HANDOVER, box) };
    });
  }

  protected drop() {
    this.#given = this.#answered = this.#agreed = null;
  }
}

/** The account's id, as bytes: 1 to 200 of them. */
const accountId = (id: Uint8Array): Bytes =>
  id.length > 0 && id.length <= NAME_LIMIT
    ? exactly(id, id.length)
    : refuse("bad-input");
