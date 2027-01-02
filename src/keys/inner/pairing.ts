// Adding a device: how the account key gets from a device that has it to a new
// one through a server that must not learn it. The new device shows six
// digits and the writer types them on the old one. The digits are a secret, and
// with CPace (cpace.ts) each side finds out whether the other knows them:
// whoever stands between them has one guess in each run.
// docs/development/encryption.md has the messages.
//
// Two small state machines, one for each side. They send nothing themselves:
// they take a message or a press and say what to send. One starts only by a
// press, and one that ended stays ended. Each counts its runs itself, as the
// server may be the one who guesses.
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
  shortText,
  subtle,
  textOf,
  u32,
  utf8,
  type Bytes,
  type Random,
} from "./bytes";
import {
  isProven,
  POINT,
  prove,
  sessionKey,
  share,
  type For,
  type Said,
} from "./cpace";
import { NAME_LIMIT } from "./items";
import { checkRecovery, SEPARATORS } from "./recovery";

/** Why a pairing ended. */
export type Why =
  /** By the writer, or as the page was left. */
  | "stopped"
  /** Ten minutes are over, or the clock was set back. */
  | "late"
  /** As often as they may be typed. */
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

const PROTOCOL = 2;
/** From the new device: a run begins. */
const BEGIN = 1;
/** From the old one, once digits were typed. */
const ANSWER = 2;
/** From the new one: that it has the same key. */
const PROOF = 3;
/** From the old one: the account key. */
const HANDOVER = 4;
const TEN_MINUTES = 10 * 60_000;
/** So many runs each side takes part in: each is one guess for whoever stands
 *  between them. */
export const TRIES = 3;
const SESSION = 16;
const SET = 16;
const TAG = 32;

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
/** What the digits are typed for: with another account there is another key. */
const typedFor = (digits: string, account: Bytes, session: Bytes): For => ({
  secret: utf8(digits),
  about: fields("faden/pair/2", account),
  session,
});
const LOCK = "faden/pair-key/2";
const handoverLock = async (key: Bytes) =>
  aesKey(await hkdf(key, utf8(LOCK), 32));
const handoverBound = (session: Bytes) => fields(LOCK, session);
/** Six digits as they were typed, without what stands between them. */
export const sixDigits = (typed: string) => {
  const digits = typed.replace(SEPARATORS, "");
  return /^[0-9]{6}$/.test(digits) ? digits : null;
};
function newDigits(random: Random) {
  const number = new DataView(random(8).buffer).getBigUint64(0);
  return String(number % 1_000_000n).padStart(6, "0");
}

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
  #taken: { type: number; bytes: Bytes; reply: Reply | Ended }[] = [];
  #runs = 0;
  #turn: Promise<unknown> = Promise.resolve();

  protected constructor(private readonly started: number) {
    this.#last = started;
  }

  /** The type of the message that has to come next, if any. */
  protected abstract expected: number | null;
  /** Takes that message; whatever it throws ends the pairing. */
  protected abstract take(bytes: Bytes): Promise<Reply | Ended>;
  /** Whether a message of this type may take the place of the one before. */
  protected mayRenew(_type: number) {
    return false;
  }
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

  /** What was said in this run counts no more: another one begins. */
  protected anew(expected: number | null) {
    this.#taken = [];
    this.#runs++;
    this.expected = expected;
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
          error instanceof KeysError &&
          error.reason !== "not-available" &&
          error.reason !== "failed";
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
      if (this.mayRenew(type)) this.anew(type);
      if (this.#taken.some((t) => t.type === type)) return this.end("changed");
      if (type !== this.expected) return this.end("out-of-order");
      const runs = this.#runs;
      const reply = await this.take(bytes.slice(2));
      // The last reply of a pairing has the account key: it isn't kept.
      if (runs === this.#runs && !this.#why)
        this.#taken.push({ type, bytes, reply });
      return reply;
    });
  }
}

// ---- The new device ----

export type NewDeviceReply =
  /** What shows the old device that this one has the same key. */
  | { is: "proof"; send: Bytes }
  /** The account key, this once. `recovery` is the number of the newest
   *  recovery key the old device knew. */
  | { is: "added"; account: AccountKey; recovery: number };

type Mine = { account: Bytes; name: Bytes; digits: string };
/** A run, as the side that began it has it. */
type Begun = { secret: CryptoKey; session: Bytes; first: Said; send: Bytes };
async function begin({ account, name, digits }: Mine, chance: Chance) {
  const session = chance.random(SESSION);
  const { privateKey: secret } = await chance.pair();
  const mine = await share(secret, typedFor(digits, account, session));
  const send = message(BEGIN, session, mine, name);
  return { secret, session, first: { share: mine, also: name }, send };
}
export class NewDevice extends Side<NewDeviceReply> {
  #mine: Mine | null;
  #begun: Begun | null;
  #agreed: { lock: CryptoKey; session: Bytes; set: Bytes } | null = null;
  #left = TRIES;
  #chance: Chance;
  protected expected: number | null = ANSWER;
  /** To be shown until this side ends, and nowhere else than on the screen:
   *  not in a title, a log or an error. */
  readonly digits: string;
  /** The first message. */
  readonly send: Bytes;

  private constructor(now: number, mine: Mine, begun: Begun, chance: Chance) {
    super(now);
    this.#mine = mine;
    this.#begun = begun;
    this.#chance = chance;
    this.digits = mine.digits;
    this.send = begun.send.slice();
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
    const mine = { account, name, digits: newDigits(chance.random) };
    return new NewDevice(now, mine, await begin(mine, chance), chance);
  }

  protected async take(bytes: Bytes): Promise<NewDeviceReply> {
    if (this.expected === ANSWER) {
      if (bytes.length !== SET + POINT) refuse("damaged");
      // Whoever answered gets to know whether their digits are these.
      this.#left--;
      const { secret, session, first } = this.#begun!;
      const set = bytes.slice(0, SET);
      const second = { share: bytes.slice(SET), also: set };
      const key = await sessionKey(secret, second, session, first, second);
      this.#agreed = { lock: await handoverLock(key), session, set };
      this.#begun = null;
      this.expected = HANDOVER;
      const proof = await prove(key, session, first);
      return { is: "proof", send: message(PROOF, proof) };
    }
    if (bytes.length !== BOX + 32 + 4) refuse("damaged");
    const { lock, session, set } = this.#agreed!;
    // It opens only if the digits were typed where it was locked.
    const inside = await openBox(lock, handoverBound(session), bytes);
    const account = await AccountKey.from(inside.slice(0, 32));
    const recovery = readU32(inside, 32);
    if (!same(account.set, set) || !recovery) refuse("damaged");
    this.end("done");
    return { is: "added", account, recovery };
  }

  /** The old device ended the run, as it does after wrong digits: another one,
   *  with the same digits, as long as there are tries left. */
  again(now: number): Promise<{ is: "begun"; send: Bytes } | Ended> {
    return this.event<{ is: "begun"; send: Bytes } | Ended>(now, async () => {
      if (!this.#left) return this.end("wrong-digits");
      this.#agreed = null;
      const begun = await begin(this.#mine!, this.#chance);
      this.#begun = begun;
      this.anew(ANSWER);
      return { is: "begun", send: begun.send };
    });
  }

  protected drop() {
    this.#mine = this.#begun = this.#agreed = null;
  }
}

// ---- The old device ----

export type OldDeviceReply =
  /** The digits can be typed. `name` is what the new device calls itself. */
  | { is: "ready"; name: string }
  /** The digits weren't those. They can be typed again once the new device has
   *  begun another run. */
  | { is: "wrong"; left: number }
  /** They were right. Show "Added" once the server has `send`, and keep it
   *  until then. Whether the key arrived isn't known here. */
  | { is: "handed-over"; send: Bytes };
export type Typed =
  /** No run that they could be for; not counted. */
  | { is: "not-yet" }
  /** Not six digits; not counted. */
  | { is: "not-six" }
  /** What the new device has to answer. */
  | { is: "answer"; send: Bytes };

type Given = { accountId: Bytes; key: AccountKey; recovery: number };
export class OldDevice extends Side<OldDeviceReply> {
  #given: Given | null;
  #begun: { session: Bytes; first: Said } | null = null;
  #answered: { key: Bytes; session: Bytes; first: Said } | null = null;
  #left = TRIES;
  #chance: Chance;
  protected expected: number | null = BEGIN;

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

  /** Until digits were typed for it, a run gives way to the next one: the new
   *  device may have started again. */
  protected mayRenew(type: number) {
    return type === BEGIN && !!this.#begun;
  }

  protected async take(bytes: Bytes): Promise<OldDeviceReply | Ended> {
    if (this.expected === BEGIN) {
      const from = SESSION + POINT;
      const name = bytes.slice(from);
      if (!name.length || name.length > NAME_LIMIT) refuse("damaged");
      const first = { share: bytes.slice(SESSION, from), also: name };
      const read = textOf(name);
      this.#begun = { session: bytes.slice(0, SESSION), first };
      this.expected = null;
      return { is: "ready", name: read };
    }
    if (bytes.length !== TAG) refuse("damaged");
    const { key, session, first } = this.#answered!;
    this.#answered = null;
    if (!(await isProven(key, session, first, bytes))) {
      if (!this.#left) return this.end("wrong-digits");
      this.anew(BEGIN);
      return { is: "wrong", left: this.#left };
    }
    const { key: account, recovery } = this.#given!;
    const box = await lockBox(
      await handoverLock(key),
      handoverBound(session),
      join(account.bytesToKeep(), u32(recovery)),
      this.#chance.random,
    );
    this.#given = null;
    this.expected = null;
    return { is: "handed-over", send: message(HANDOVER, box) };
  }

  /** The writer typed the digits the new device shows. Whether they are right
   *  shows only in its answer: each time is a run of its own. */
  type(typed: string, now: number): Promise<Typed | Ended> {
    return this.event<Typed | Ended>(now, async () => {
      const digits = sixDigits(typed);
      if (!this.#begun || !this.#given) return { is: "not-yet" };
      if (!digits) return { is: "not-six" };
      const { session, first } = this.#begun;
      const { accountId: account, key } = this.#given;
      this.#begun = null;
      this.#left--;
      const { privateKey } = await this.#chance.pair();
      const mine = await share(privateKey, typedFor(digits, account, session));
      const second = { share: mine, also: key.set };
      const agreed = await sessionKey(
        privateKey,
        first,
        session,
        first,
        second,
      );
      this.#answered = { key: agreed, session, first };
      this.expected = PROOF;
      return { is: "answer", send: message(ANSWER, key.set, mine) };
    });
  }

  protected drop() {
    this.#given = this.#begun = this.#answered = null;
  }
}

/** The account's id, as bytes: 1 to 200 of them. */
const accountId = (id: Uint8Array): Bytes =>
  id.length > 0 && id.length <= NAME_LIMIT
    ? exactly(id, id.length)
    : refuse("bad-input");
