// The keys of the signed-in account: the first ones, a new recovery key,
// opening them with the recovery key, and putting them back if the server lost
// them.
//
// The code of a recovery key is made here and shown to the writer, and what it
// opens stays in memory with it. Only once the writer has saved the code are
// those bytes stored, and then exactly they are sent, again and again until
// the server answers. So no code that is called saved is ever replaced by one
// nobody has seen, wherever the page is closed.
import type { Problem } from "../../core/account/answers";
import {
  firstKeys,
  inUse,
  isHex,
  keysCame,
  nameCame,
  newRecovery,
  readName,
  same,
  serverHas,
  serverNamed,
  told,
  toServer,
  type Kept,
  type Notice,
  type Rule,
  numberOf,
} from "../../core/account/kept";
import {
  accountKeyFrom,
  checkCode,
  checkRecovery,
  idFromHex,
  KeysError,
  makeAccountKey,
  makeRecovery,
  openRecovery,
  toHex,
  type AccountKey,
} from "../../keys/index";
import { askSignedIn, look } from "./requests";
import { change } from "./store";

export type Standing = {
  is: "ok";
  keys:
    /** The account has none: the writer makes the first with
     *  `newRecoveryKey`. */
    | "first"
    /** It has some, and they aren't here: another device or the recovery key
     *  brings them. */
    | "needed"
    /** They are here, and the server hasn't confirmed what it gets from here.
     *  The writer keeps the code saved last and the one before. Which of them
     *  is valid isn't known: with first keys, or a server that was put back,
     *  perhaps none yet. */
    | "waiting"
    /** They are here, and the last code the server took opens them. */
    | "ready"
    /** They are here, but what the server keeps for the recovery key wasn't
     *  made with them. It may open nothing. */
    | "unsure";
  /** What the writer has to be told about the recovery key. Stays until
   *  `toldNotice`. */
  notice: Notice | null;
};

const bytesOf = (hex: string) =>
  Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
const notOurs: Problem = { is: "not-available" };
/** Nothing was decided: the same may be asked again. */
const undecided = ({ is }: { is: string }) =>
  is === "no-answer" || is === "not-available" || is === "wait";

/** Changes what is kept, or says why it can't be. */
const keep = <No extends string>(
  rule: Rule<No>,
): Promise<{ is: "ok"; kept: Kept } | Problem> =>
  change(rule).then(
    (kept) =>
      typeof kept === "object"
        ? { is: "ok" as const, kept }
        : {
            is:
              kept === "newer" || kept === "damaged"
                ? (kept as "newer" | "damaged")
                : ("changed" as const),
          },
    () => ({ is: "not-kept" }),
  );

/** `run`, with what src/keys refuses as a problem. */
const withCrypto = async <T>(run: () => Promise<T>): Promise<T | Problem> => {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof KeysError)) throw error;
    return error.reason === "newer-format" ? { is: "newer" } : notOurs;
  }
};

/** Asks which keys the account has, and notes their name, and the writer's. */
async function askWhich(only?: string) {
  const answer = await askSignedIn("GET", "", undefined, only);
  if (answer.is !== "ok") return answer;
  const { token } = answer;
  const keys = answer.body.keys as { set: unknown; recovery: unknown } | null;
  const { set, recovery } = keys ?? {};
  if (keys !== null && !(isHex(set, 16) && isHex(recovery, 97))) return notOurs;
  const server = keys && {
    set: set as string,
    recovery: bytesOf(recovery as string),
  };
  const name = readName(answer.body.name);
  const noted = await keep((kept) => {
    const named = serverNamed(token, server && server.set)(kept);
    return named === "changed" ? named : nameCame(token, name)(named);
  });
  return noted.is === "ok" ? { ...noted, token, server } : noted;
}

/** Whether `recovery` was made with `key`. What wasn't is never kept. */
const madeWith = (key: AccountKey, recovery: Uint8Array) =>
  checkRecovery(key, recovery).then(
    () => true,
    (error) => {
      if (error instanceof KeysError && error.reason === "damaged")
        return false;
      throw error;
    },
  );

/**
 * How the account's keys stand. The server is asked, and gets what is newer
 * here: a recovery key whose code was saved, or all of it after it was put
 * back to an older state. To be called after signing in and whenever something
 * waits; twice at once does no harm.
 */
export const checkKeys = () => checkFor();
const checkFor = (only?: string) =>
  withCrypto(async (): Promise<Standing | Problem> => {
    const now = await settle(only);
    return now.is === "ok"
      ? { is: "ok", keys: now.keys, notice: now.notice }
      : now;
  });
/** `only`: for this sign-in and no other. Gives the one it was. */
async function settle(
  only?: string,
): Promise<(Standing & { token: string }) | Problem> {
  // Another device may be first in between, but not again and again.
  for (let turn = 0; turn < 3; turn++) {
    const found = await askWhich(only);
    if (found.is !== "ok") return found;
    const { token, server } = found;
    only = token;
    let { kept } = found;
    const stand = (keys: Standing["keys"]) => ({
      is: "ok" as const,
      token,
      keys,
      notice: kept.session?.notice ?? null,
    });
    const own = inUse(kept);
    if (!own) return stand(server ? "needed" : "first");
    const [set, { key: bytes }] = own;
    const key = await accountKeyFrom(bytes);
    if (toHex(key.set) !== set) return { is: "damaged" };
    if (server) {
      if (!(await madeWith(key, server.recovery))) return stand("unsure");
      const noted = await keep(serverHas(token, set, server.recovery));
      if (noted.is !== "ok") return noted;
      kept = noted.kept;
    }
    const newest = toServer(kept.keys.get(set)!);
    if (!newest) return { is: "damaged" };
    if (server && same(newest, server.recovery)) return stand("ready");
    const recovery = toHex(newest);
    const proof = toHex(key.proofForServer());
    const mine = { set, recovery, proof };
    const sent = await askSignedIn("PUT", "/keys", mine, token);
    if (sent.is === "overtaken") continue;
    if (sent.is === "proof") return stand("unsure");
    if (undecided(sent)) return stand("waiting");
    if (sent.is !== "ok") return sent;
    // Only the server's own words confirm it.
    if (sent.body.set !== set || sent.body.recovery !== recovery)
      return stand("waiting");
    const taken = await keep((now) => {
      const named = serverNamed(token, set)(now);
      return named === "changed" ? named : serverHas(token, set, newest)(named);
    });
    if (taken.is !== "ok") return taken;
    kept = taken.kept;
    return stand("ready");
  }
  return notOurs;
}

/**
 * Makes a recovery key: with the account's first keys, or a new one. `code` is
 * for the writer's eyes only, and `number` tells it from others. Until `save`
 * nothing is stored or sent, and closing the page changes nothing. A notice
 * isn't passed on here: a screen calls `checkKeys` first and shows it. With
 * `first`, only the account's first keys are made: `changed` if it has some.
 * With `new`, only another recovery key for those here.
 *
 * `save`: the writer says that they have saved the code. It answers for this
 * code alone, whatever other tabs and devices do:
 * - `ready`: it counts.
 * - `waiting`: it is stored, may be with the server already, and `checkKeys`
 *   sends it: until then the writer keeps this code and the one before.
 * - `unsure`: as in `Standing`.
 * - `notice: "refused"`, or anything that isn't `ok`: it isn't valid and never
 *   will be. The writer has to be told. After `not-kept` it may be saved again.
 */
export const newRecoveryKey = (only?: "first" | "new") =>
  withCrypto(
    async (): Promise<
      | {
          is: "ok";
          code: string;
          number: number;
          save(): Promise<Standing | Problem>;
        }
      | Problem
    > => {
      const stands = await settle();
      if (stands.is !== "ok") return stands;
      const now = await look();
      if (now.is !== "ok") return now;
      const { token } = stands;
      const { session } = now.kept;
      const own = inUse(now.kept);
      if (only && (only === "new") !== !!own) return { is: "changed" };
      // Not while another waits, nor where another tab was first.
      if (session?.token !== token || stands.keys !== (own ? "ready" : "first"))
        return { is: "changed" };
      const { account } = session;
      const key = await (own ? accountKeyFrom(own[1].key) : makeAccountKey());
      const { code, number, locked } = await makeRecovery(
        key,
        own && own[1].recovery,
      );
      const set = toHex(key.set);
      const store = () =>
        keep<string>(
          own
            ? newRecovery(token, set, locked)
            : firstKeys(token, set, key.bytesToKeep(), locked),
        );
      /** Stored once and never again: by then another may be in its place. */
      let stored: ReturnType<typeof store> | null = null;
      const save = async (): Promise<Standing | Problem> => {
        const first = await (stored ??= store());
        if (first.is !== "ok") {
          if (first.is === "not-kept") stored = null;
          return first;
        }
        const waiting: Standing = { is: "ok", keys: "waiting", notice: null };
        const before = await look();
        const by = before.is === "ok" ? before.kept.session : null;
        // Perhaps with another sign-in by now, but to this account only.
        const after =
          by?.account === account && by.token ? await checkFor(by.token) : null;
        const held = await look();
        if (held.is !== "ok" || held.kept.session?.account !== account)
          return waiting;
        const stand = after?.is === "ok" ? after.keys : null;
        const refused = { ...waiting, notice: "refused" } as const;
        const mine = held.kept.keys.get(set);
        if (!mine) {
          // Gone because the account has other keys; or signed out and in
          // again, and the server may have taken it before.
          const named = held.kept.session.set;
          return named && named !== set
            ? { ...refused, keys: "needed" }
            : waiting;
        }
        const counts = same(mine.recovery, locked);
        if (!counts && !same(mine.toSend, locked))
          return { ...refused, keys: "ready" };
        if (stand === "unsure") return { ...waiting, keys: stand };
        // Not from what was known before: a newer code that waits here may be
        // with the server by now, or another device's.
        return counts && !mine.toSend && stand === "ready"
          ? { ...waiting, keys: "ready" }
          : waiting;
      };
      return { is: "ok", code, number, save };
    },
  );

/** The one of `codes` without a typing mistake; null for none or several. */
export async function onlyKeyOf(codes: string[]) {
  const whole = new Set<string>();
  for (const code of codes)
    await checkCode(code).then(
      () => whole.add(code),
      () => {},
    );
  return whole.size === 1 ? [...whole][0] : null;
}

/** Opens the account's keys with the recovery key, as the writer typed it. A
 *  typing mistake is told before anything is asked. `own`: the number of a newer
 *  one that was saved in this browser, and that counts now instead. `newer`:
 *  there is one, and what became of the two isn't known for certain. */
export const openWithRecoveryKey = (typed: string) =>
  withCrypto(
    async (): Promise<
      | (Standing & { own?: number; newer?: true })
      | Problem
      | {
          is:
            | "mistyped"
            /** Another key's code, or the server's bytes were changed. */
            | "cannot-open";
        }
    > => {
      try {
        await checkCode(typed);
        const found = await askWhich();
        if (found.is !== "ok") return found;
        const { token, server } = found;
        // Lost on the server: there is nothing to open.
        if (!server) return await checkFor(token);
        const { set, recovery } = server;
        const { account } = await openRecovery(typed, idFromHex(set), recovery);
        const came = await keep((kept) => {
          const now = keysCame(
            token,
            set,
            account.bytesToKeep(),
            recovery,
          )(kept);
          // The writer has a code that counts, whatever became of another.
          return now === "changed" ? now : told("refused")(now);
        });
        if (came.is !== "ok") return came;
        const before = came.kept.keys.get(set);
        // One saved here may still wait. It is sent now and not later, over the
        // code just typed, without a word.
        const after = await checkFor(token);
        const held = await look();
        const own = held.is === "ok" ? held.kept.keys.get(set) : null;
        if (after.is === "signed-out") return after;
        // Another tab signed out, and the keys went with it.
        if (held.is === "ok" && !own) return { is: "changed" };
        const stands: Standing =
          after.is === "ok"
            ? after
            : {
                is: "ok",
                keys: own?.toSend ? "waiting" : "ready",
                notice: null,
              };
        if (!own || same(own.recovery, recovery)) return stands;
        // The server has another one by now than the one that was typed.
        const mine = !!before?.toSend && same(own.recovery, before.toSend);
        // Known here before, as after the server was put back: nothing says who
        // made it.
        const known = same(own.recovery, before?.recovery ?? null);
        if (stands.keys !== "ready" || known) return { ...stands, newer: true };
        return mine
          ? { ...stands, own: numberOf(own.recovery) }
          : { ...stands, notice: stands.notice ?? "replaced" };
      } catch (error) {
        const reason = error instanceof KeysError && error.reason;
        switch (reason) {
          case "code-character":
          case "code-short":
          case "code-long":
          case "code-mistyped":
            return { is: "mistyped" };
          case "cannot-open":
          case "damaged":
            return { is: "cannot-open" };
        }
        throw error;
      }
    },
  );

/** The writer has read `shown`. A notice that came since stays. */
export const toldNotice = (shown: Notice) =>
  keep(told(shown)).then(({ is }) => ({ is }));
