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
  startNewDevice,
  startOldDevice,
  toHex,
  type AccountKey,
  type Ended,
  type Typed,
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
    /** A message isn't what the other device sent. `changed` is said only of
     *  the sign-in and its keys on this one. */
    | "altered"
    /** On the device that has the keys: it hasn't, or the server hasn't
     *  confirmed them. `checkKeys` says more. */
    | "not-ready";
};
/** What the new device shows. */
export type NewView =
  /** Once the old device can take them. */
  | { is: "digits"; digits: string }
  /** Does the other device say that this one was added? */
  | { is: "question" }
  /** After Yes: the key is on its way into the store. */
  | { is: "finishing" }
  /** It is stored. */
  | { is: "added" }
  | Over;
/** What the old device shows. */
export type OldView =
  /** The digits can be typed. `name` is what the new device calls itself, or
   *  what the server wrote: plain text on one line, apart from other words. */
  | { is: "ready"; name: string }
  /** The digits were right: the key is on its way to the server. */
  | { is: "finishing" }
  /** The server has it for the new device, whose question can be answered. */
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
  /** The messages say that it is over. */
  endOf({ why }: Ended) {
    this.end(why === "changed" ? "altered" : why);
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
   *  decided. Anything but its yes ends the pairing. Null once it is over. */
  async ask(method: string, path: string, body?: object) {
    while (this.goesOn()) {
      if (method !== "GET" || !this.around.hidden()) {
        const answer = await askSignedIn(method, path, body, this.token);
        if (answer.is === "ok") return answer.body;
        if (!undecided(answer)) {
          this.end(answer.is);
          return null;
        }
      }
      await this.pause();
    }
    return null;
  }
  /** Asks until the server has message `number`. */
  async message(number: number) {
    for (;;) {
      const found = await this.ask("GET", `/pairing/${this.pairing}`);
      if (!found || this.over) return null;
      const message = messageOf(found.messages, number);
      if (message) return message;
      if (!(await this.pause())) return null;
    }
  }
  pass(number: number, message: Uint8Array, more?: object) {
    const path = `/pairing/${this.pairing}/${number}`;
    const body = { message: toHex(message), ...more };
    return this.ask("PUT", path, body);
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

/** The new device's side: for a press of Add this device. `yes` is for the
 *  writer's press alone, after they saw "Added" on the other device. */
export function addThisDevice(
  tell: (view: NewView) => void,
  around: Around = page,
) {
  const way = new Way<NewView>(tell, around);
  let side: Awaited<ReturnType<typeof startNewDevice>> | null = null;
  let handed: { account: AccountKey; recovery: number } | null = null;
  way.forget = () => (handed = null);

  way.go(async () => {
    const kept = await way.signedIn();
    if (!kept || way.over) return;
    side = await startNewDevice({
      account: idFromHex(kept.session!.account),
      name: deviceName(navigator.userAgent, navigator.maxTouchPoints),
      now: around.now(),
    });
    way.side = side;
    // Stopped while it was made.
    if (way.over) return void side.stop();
    const message = toHex(side.send);
    const begun = await way.ask("POST", "/pairing", { message });
    if (!begun) return;
    const { pairing } = begun;
    if (!isHex(pairing, 16)) return way.end("not-available");
    way.pairing = pairing;
    if (way.over) return way.remove();

    const second = await way.message(2);
    if (!second) return;
    const shown = await side.receive(second, around.now());
    if (shown.is === "ended") return way.endOf(shown);
    if (shown.is !== "digits") return way.end("altered");
    if (!(await way.pass(3, shown.send)) || way.over) return;
    tell({ is: "digits", digits: shown.digits });

    const fourth = await way.message(4);
    if (!fourth) return;
    const asks = await side.receive(fourth, around.now());
    if (asks.is === "ended") return way.endOf(asks);
    if (way.over) return;
    tell({ is: "question" });
    while (!handed) if (!(await way.pause())) return;
    tell({ is: "finishing" });
    await store(handed);
  });

  /** Keeps the key, with the locked one the server has: without that this
   *  device couldn't add another. */
  async function store({ account, recovery }: NonNullable<typeof handed>) {
    const found = await way.ask("GET", "");
    if (!found || way.over) return;
    const keys = found.keys as { set: unknown; recovery: unknown } | null;
    const set = toHex(account.set);
    // Meanwhile the account got other keys, or lost them.
    if (keys?.set !== set) return way.end("overtaken");
    if (!isHex(keys.recovery, 97)) return way.end("not-available");
    const locked = bytesOf(keys.recovery);
    const number = await checkRecovery(account, locked).catch(() => 0);
    if (number < recovery) return way.end("altered");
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
    async yes() {
      const said = await side?.yes(around.now());
      if (said?.is === "added") {
        if (way.over) return;
        handed = said;
        way.wake();
      } else if (said?.is === "ended" && said.why !== "done") way.endOf(said);
    },
    /** For No, Cancel and leaving the screen. */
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
  let side: Awaited<ReturnType<typeof startOldDevice>> | null = null;
  let handover: Uint8Array | null = null;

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
    side = await startOldDevice({
      account: idFromHex(keys.account),
      key,
      recovery: keys.recovery,
      now: around.now(),
    });
    way.side = side;
    if (way.over) return void side.stop();

    let first: Uint8Array | null = null;
    while (!first) {
      const found = await way.ask("GET", "/pairing");
      if (!found || way.over) return;
      const { pairing, message } = found;
      first = isHex(pairing, 16) ? messageOf([message], 1) : null;
      if (first) way.pairing = pairing as string;
      else if (!(await way.pause())) return;
    }
    const reply = await side.receive(first, around.now());
    if (reply.is === "ended") return way.endOf(reply);
    if (reply.is !== "answer") return way.end("altered");
    // Until the server has this, it doesn't know this device as part of it, and
    // wouldn't show it the messages.
    const proof = toHex(key.proofForServer());
    if (!(await way.pass(2, reply.send, { proof })) || way.over) return;

    const third = await way.message(3);
    if (!third) return;
    const ready = await side.receive(third, around.now());
    if (ready.is === "ended") return way.endOf(ready);
    if (ready.is !== "ready") return way.end("altered");
    if (way.over) return;
    tell(ready);
    // Meanwhile the new device may give up.
    while (!handover) {
      if (!(await way.pause())) return;
      if (!handover && !(await way.message(3))) return;
    }
    const passed = await way.pass(4, handover);
    // An answer after the ten minutes: the new device may be over by then, so
    // this ends on both.
    if (!passed || !way.goesOn()) return;
    way.finish({ is: "added" });
  });

  return {
    /** The digits as the writer typed them. Gives what was wrong with them;
     *  what follows if they are right comes through `tell`. */
    async type(
      digits: string,
    ): Promise<Exclude<Typed, { send: unknown }> | null> {
      const typed = await side?.type(digits, around.now());
      if (!typed) return { is: "not-yet" };
      if (typed.is === "ended") way.endOf(typed);
      else if (typed.is !== "handed-over") return typed;
      else {
        handover = typed.send;
        if (!way.over) tell({ is: "finishing" });
        way.wake();
      }
      return null;
    },
    /** For Cancel and leaving the screen. After `added` it changes nothing. */
    stop: () => way.end("stopped"),
  };
}
