// Adding a device: carries the messages between the two sides of it
// (src/keys) and the server. The screens are in src/ui/account/Adding.tsx.
// docs/development/encryption.md, "Adding a device", says what has to hold and
// what is left to the screens.
//
// Each function starts one side, only for a press of its button, and only ever
// goes forward: `tell` gets what to show, and nothing after `ended` or `added`.
// To add once more takes another press.
import { deviceName, type Problem } from "../../core/account/answers";
import {
  inUse,
  isHex,
  keysCame,
  serverNamed,
  type Kept,
} from "../../core/account/kept";
import {
  accountKeyFrom,
  checkRecovery,
  idFromHex,
  sixDigits,
  startNewDevice,
  startOldDevice,
  toHex,
  type AccountKey,
  type Ended,
  type Why,
} from "../../keys/index";
import { checkKeys } from "./keys";
import { ask, askSignedIn, look } from "./requests";
import { change } from "./store";

const TEN_MINUTES = 10 * 60_000;

type Over = {
  is: "ended";
  why:
    | Why
    | Problem["is"]
    /** On the device that has the keys: it hasn't, or the server hasn't
     *  confirmed them. `checkKeys` says more. */
    | "not-ready";
};
/** What the new device shows. */
export type NewView =
  /** Once the server knows of it. They are a secret. They stay until this ends,
   *  also while the other device says that they were wrong. */
  | { is: "digits"; digits: string }
  /** The digits were right, and the key is on its way into the store. */
  | { is: "finishing" }
  /** It is stored. */
  | { is: "added" }
  | Over;
/** What the old device shows. */
export type OldView =
  /** The new device has begun. `name` is what the new device calls itself, or
   *  what the server wrote: plain text on one line, apart from other words.
   *  `left`: the last ones were wrong, and so many tries are left. */
  | { is: "ready"; name: string; left?: number }
  /** They were typed. Only the new device can tell whether they are right. */
  | { is: "checking" }
  /** They were right: the key is on its way to the server. */
  | { is: "finishing" }
  /** The server has it for the new device. */
  | { is: "added" }
  | Over;

/** The page around it. Only tests pass anything else. */
export type Around = {
  now(): number;
  /** Nobody looks at the page: then the server isn't asked for news. */
  hidden(): boolean;
  /** Until it is time to ask again. */
  wait(): Promise<void>;
  /** Calls `stop` as the page is left. Gives what ends that. */
  onLeave(stop: () => void): () => void;
};
const page: Around = {
  now: () => Date.now(),
  hidden: () => document.hidden,
  wait: () => new Promise((resolve) => setTimeout(resolve, 2000)),
  onLeave(stop) {
    addEventListener("pagehide", stop);
    return () => removeEventListener("pagehide", stop);
  },
};

const bytesOf = (hex: string) =>
  Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
/** Message `number` of those the server has, if it is there. */
const messageOf = (messages: unknown, number: number) => {
  const one: unknown = Array.isArray(messages) && messages[number - 1];
  return typeof one === "string" && isHex(one, one.length / 2) && one
    ? bytesOf(one)
    : null;
};

/** Nothing was decided: the same is asked again. */
const undecided = ({ is }: { is: string }) =>
  is === "no-answer" || is === "not-available" || is === "wait";

/** One side on its way: what both sides do alike. */
class Way<View> {
  over = false;
  /** Lets go of what is secret, at every end. */
  forget = () => {};
  token = "";
  pairing: string | null = null;
  /** Set as soon as there is one, so that `end` can stop it. */
  side: { stop(): Ended } | null = null;
  readonly #started: number;
  readonly #left: () => void;
  #wake = () => {};

  constructor(
    readonly tell: (view: View | Over) => void,
    readonly around: Around,
  ) {
    this.#started = around.now();
    this.#left = around.onLeave(() => this.end("stopped"));
  }

  /** Runs all of it. Whatever goes wrong in it is this browser's failure. */
  go(steps: () => Promise<void>) {
    steps().catch(() => this.end("failed"));
  }

  finish(view: View) {
    if (this.over) return;
    this.over = true;
    this.forget();
    this.#left();
    this.tell(view);
  }
  end(why: Over["why"]) {
    if (this.over) return;
    this.over = true;
    this.forget();
    this.#left();
    this.side?.stop();
    this.#wake();
    this.tell({ is: "ended", why });
    // The other device then needn't wait until the ten minutes are over. If it
    // is `taken`, it goes on with another one.
    if (why !== "gone" && why !== "taken") this.remove();
  }
  /** Without a look at the store before, and so that it arrives although the
   *  page is being left: what stays there is in the way of the next one. */
  remove() {
    const { token } = this;
    if (this.pairing)
      void ask("DELETE", `/pairing/${this.pairing}`, {
        token,
        keepalive: true,
      });
  }

  /** Waits a little, or until `wake`. False if it is over by then. */
  async pause() {
    await Promise.race([
      this.around.wait(),
      new Promise<void>((resolve) => (this.#wake = resolve)),
    ]);
    return this.goesOn();
  }
  wake() {
    this.#wake();
  }
  goesOn() {
    const age = this.around.now() - this.#started;
    if (!(age >= 0 && age < TEN_MINUTES)) this.end("late");
    return !this.over;
  }

  /** Asks with this sign-in and no other, and again until the server has
   *  decided. Anything but its yes ends the pairing. Null once it is over. With
   *  `gone`, the caller sees to a pairing that isn't there any more. */
  async ask(method: string, path: string, body?: object, gone?: () => void) {
    while (this.goesOn()) {
      if (method !== "GET" || !this.around.hidden()) {
        const answer = await askSignedIn(method, path, body, this.token);
        if (answer.is === "ok") return answer.body;
        if (!undecided(answer)) {
          if (answer.is === "gone" && gone) gone();
          else this.end(answer.is);
          return null;
        }
      }
      await this.pause();
    }
    return null;
  }
  /** Asks until the server has message `number`. */
  async message(number: number, gone?: () => void) {
    for (;;) {
      const path = `/pairing/${this.pairing}`;
      const found = await this.ask("GET", path, undefined, gone);
      if (!found || this.over) return null;
      const message = messageOf(found.messages, number);
      if (message) return message;
      if (!(await this.pause())) return null;
    }
  }
  pass(number: number, message: Uint8Array, more = {}, gone?: () => void) {
    const path = `/pairing/${this.pairing}/${number}`;
    const body = { message: toHex(message), ...more };
    return this.ask("PUT", path, body, gone);
  }

  /** The sign-in this is for. */
  async signedIn(): Promise<Kept | null> {
    const now = await look();
    if (now.is !== "ok") this.end(now.is);
    else if (!now.kept.session?.token) this.end("signed-out");
    else {
      this.token = now.kept.session.token;
      return now.kept;
    }
    return null;
  }
}

/** The new device's side: for a press of Add this device. */
export function addThisDevice(
  tell: (view: NewView) => void,
  around: Around = page,
) {
  const way = new Way<NewView>(tell, around);

  way.go(async () => {
    const kept = await way.signedIn();
    if (!kept || way.over) return;
    const side = await startNewDevice({
      account: idFromHex(kept.session!.account),
      name: deviceName(navigator.userAgent, navigator.maxTouchPoints),
      now: around.now(),
    });
    way.side = side;
    // Stopped while it was made.
    if (way.over) return void side.stop();
    for (let first = side.send; ;) {
      const begun = await way.ask("POST", "/pairing", {
        message: toHex(first),
      });
      if (!begun) return;
      const { pairing } = begun;
      if (!isHex(pairing, 16)) return way.end("not-available");
      // Each run is a pairing of its own on the server.
      const isFirst = !way.pairing;
      way.pairing = pairing;
      if (way.over) return way.remove();
      if (isFirst) tell({ is: "digits", digits: side.digits });

      const second = await way.message(2);
      if (!second) return;
      const proof = await side.receive(second, around.now());
      if (proof.is === "ended") return way.end(proof.why);
      if (proof.is !== "proof") return way.end("changed");
      // The other device ends a run as it finds the digits wrong.
      let isGone = false;
      const gone = () => (isGone = true);
      const fourth =
        (await way.pass(3, proof.send, {}, gone)) &&
        (await way.message(4, gone));
      if (way.over) return;
      if (fourth) {
        const handed = await side.receive(fourth, around.now());
        if (handed.is === "ended") return way.end(handed.why);
        if (handed.is !== "added") return way.end("changed");
        if (way.over) return;
        tell({ is: "finishing" });
        return store(handed);
      }
      if (!isGone) return;
      const next = await side.again(around.now());
      if (next.is === "ended") return way.end(next.why);
      first = next.send;
    }
  });

  /** Keeps the key, with the locked one the server has: without that this
   *  device couldn't add another. */
  async function store({
    account,
    recovery,
  }: {
    account: AccountKey;
    recovery: number;
  }) {
    const found = await way.ask("GET", "");
    if (!found || way.over) return;
    const keys = found.keys as { set: unknown; recovery: unknown } | null;
    const set = toHex(account.set);
    // Meanwhile the account got other keys, or lost them.
    if (keys?.set !== set) return way.end("overtaken");
    if (!isHex(keys.recovery, 97)) return way.end("not-available");
    const locked = bytesOf(keys.recovery);
    const number = await checkRecovery(account, locked).catch(() => 0);
    if (number < recovery) return way.end("changed");
    const { token } = way;
    const stored = await change((kept) => {
      const named = way.over ? "changed" : serverNamed(token, set)(kept);
      return named === "changed"
        ? named
        : keysCame(token, set, account.bytesToKeep(), locked)(named);
    }).catch(() => "not-kept" as const);
    if (typeof stored === "string") return way.end(stored);
    way.finish({ is: "added" });
    way.remove();
  }

  return {
    /** For Cancel and leaving the screen. */
    stop: () => way.end("stopped"),
  };
}

/** The old device's side, which has the keys: for a press of Add a device.
 *  Until `ready` it waits for the other one. */
export function addAnotherDevice(
  tell: (view: OldView) => void,
  around: Around = page,
) {
  const way = new Way<OldView>(tell, around);
  /** What the writer typed. It waits here until the new device has begun. */
  let typed: string | null = null;
  let isChecked = false;
  way.forget = () => (typed = null);

  way.go(async () => {
    // Its recovery key has to be the one the server has, as the new device
    // gets it from there.
    let stands = await checkKeys();
    while (undecided(stands)) {
      if (!(await way.pause())) return;
      if (!around.hidden()) stands = await checkKeys();
    }
    if (way.over) return;
    if (stands.is !== "ok") return way.end(stands.is);
    const kept = await way.signedIn();
    if (!kept || way.over) return;
    const keys = inUse(kept)?.[1];
    if (stands.keys !== "ready" || !keys?.recovery) return way.end("not-ready");
    const key = await accountKeyFrom(keys.key);
    const side = await startOldDevice({
      account: idFromHex(keys.account),
      key,
      recovery: keys.recovery,
      now: around.now(),
    });
    way.side = side;
    if (way.over) return void side.stop();

    // Until the server has this, it doesn't know this device as part of it, and
    // wouldn't show it the messages.
    const proof = toHex(key.proofForServer());
    let name = "";
    let left: number | undefined;
    const ready = () => tell({ is: "ready", name, ...(left && { left }) });
    for (;;) {
      // What the new device began last, until the digits for it are typed.
      for (let isThere = false; !isThere || !typed;) {
        const found = await way.ask("GET", "/pairing");
        if (!found || way.over) return;
        const { pairing, message } = found;
        const first = isHex(pairing, 16) ? messageOf([message], 1) : null;
        // The new device gave up.
        if (!first && isThere) return way.end("gone");
        if (first && pairing !== way.pairing) {
          way.pairing = pairing as string;
          const begun = await side.receive(first, around.now());
          if (begun.is === "ended") return way.end(begun.why);
          if (begun.is !== "ready") return way.end("changed");
          if (way.over) return;
          isThere = true;
          const isOther = name !== begun.name;
          name = begun.name;
          // The digits may be typed already.
          if (isOther && !typed) ready();
        }
        if ((!isThere || !typed) && !(await way.pause())) return;
      }
      isChecked = true;
      const answer = await side.type(typed, around.now());
      typed = null;
      if (answer.is === "ended") return way.end(answer.why);
      if (answer.is !== "answer") return way.end("changed");
      if (!(await way.pass(2, answer.send, { proof })) || way.over) return;
      const third = await way.message(3);
      if (!third) return;
      const found = await side.receive(third, around.now());
      if (found.is === "ended") return way.end(found.why);
      if (way.over) return;
      if (found.is === "handed-over") {
        tell({ is: "finishing" });
        const passed = await way.pass(4, found.send);
        // An answer after the ten minutes: the new device may be over by then,
        // so this ends on both.
        if (!passed || !way.goesOn()) return;
        return way.finish({ is: "added" });
      }
      if (found.is !== "wrong") return way.end("changed");
      ({ left } = found);
      isChecked = false;
      ready();
      // The new device then begins another run.
      if (!(await way.ask("DELETE", `/pairing/${way.pairing}`))) return;
    }
  });

  return {
    /** The digits as the writer typed them, also before `ready`. False if they
     *  aren't six; what follows comes through `tell`. */
    type(digits: string) {
      const six = sixDigits(digits);
      if (!six) return false;
      if (!typed && !isChecked && !way.over) {
        typed = six;
        tell({ is: "checking" });
        way.wake();
      }
      return true;
    },
    /** For Cancel and leaving the screen. After `added` it changes nothing. */
    stop: () => way.end("stopped"),
  };
}
