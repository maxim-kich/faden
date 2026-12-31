// What an answer of the sync server means (docs/maintainers/locked-files.md
// has them all). Everything in it is checked: a server can be wrong, and a
// hotel's sign-in page answers as well.
import { isHex } from "../account/kept";

/** After each restore of the server its version numbers start this much
 *  higher (RESTORE_STEP in cloudflare/sync/limits.js). */
const RESTORE_STEP = 2 ** 32;
/** The number of a new version: above the one it builds on, and one that was
 *  never given before the server was last restored. */
export const nextVersion = (base: number, restored: number) =>
  Math.max(base + 1, restored * RESTORE_STEP);

/** How many entries a page of the list of changes has at most. */
const ENTRIES = 200;

export type Space = { used: number; limit: number };
/** An entry in the list of changes. */
export type Listed = {
  id: string;
  version: number;
  seq: number;
  state: "there" | "deleted" | "emptied";
  /** The item's own key, locked. */
  key: string;
  size: number;
  /** A deletion is in the list whole, locked. */
  locked?: string;
};

export type Refusal =
  /** Not now. No answer, and anything that isn't our server's, is this too.
   *  Never a reason to delete something or to take the writer for signed out. */
  | { is: "not-available" }
  /** Too many requests: in a minute. */
  | { is: "too-many" }
  /** Nothing can be saved for so long. Reading goes on. */
  | { is: "later" | "today"; seconds: number }
  | ({ is: "full" } & Space)
  | { is: "too-large" }
  /** The server has another version of the item, of so many bytes. */
  | { is: "newer"; version: number; size: number }
  /** It was put back to an older state, and has this number since. */
  | { is: "restored"; restored: number }
  /** There is no such item. */
  | { is: "gone" }
  /** It knows the item in this version, and its file is missing. */
  | { is: "lost"; version: number }
  /** The account has other keys, or none; or the proof was wrong. The
   *  connection is over, and `checkKeys` finds out which. */
  | { is: "other-keys" }
  /** This app asked wrongly. The same again gets the same answer. */
  | { is: "bad-request" };

type Json = Record<string, unknown> | null;
const isNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
/** Versions start at 1. */
const isVersion = (value: unknown): value is number =>
  isNumber(value) && value > 0;
/** One whose version numbers can still be told apart. */
const isRestored = (value: unknown): value is number =>
  isNumber(value) && (value + 1) * RESTORE_STEP - 1 <= Number.MAX_SAFE_INTEGER;
const notAvailable = { is: "not-available" } as const;

/** Why the server didn't do it. `id`: the item that was asked for, if any. */
export function readRefusal(
  status: number,
  said: Json,
  id: string | null = null,
): Refusal {
  const { seconds, restored, version, item } = said ?? {};
  switch (`${status} ${said?.error}`) {
    case "400 bad-request":
    case "411 no-length":
      return { is: "bad-request" };
    case "403 proof":
    case "409 other-set":
      return { is: "other-keys" };
    case "404 not-found":
      return { is: "gone" };
    case "404 lost":
      return isVersion(version) ? { is: "lost", version } : notAvailable;
    case "409 newer": {
      const has = (item ?? {}) as Record<string, unknown>;
      const { version, size } = has;
      return has.id === id && isVersion(version) && isNumber(size)
        ? { is: "newer", version, size }
        : notAvailable;
    }
    case "409 restored":
      return isRestored(restored) ? { is: "restored", restored } : notAvailable;
    case "413 full": {
      const space = readSpace(said);
      return space ? { is: "full", ...space } : notAvailable;
    }
    case "413 too-large":
      return { is: "too-large" };
    case "429 too-many":
      return { is: "too-many" };
    case "429 later":
    case "429 today":
      return isNumber(seconds)
        ? { is: said!.error as "later" | "today", seconds }
        : notAvailable;
  }
  return notAvailable;
}

const readSpace = (said: Json): Space | null =>
  isNumber(said?.used) && isNumber(said.limit)
    ? { used: said.used, limit: said.limit }
    : null;

/** What was saved as `version`: the space used now, or null if this isn't an
 *  answer to that. */
export const readSaved = (said: Json, version: number) =>
  said?.version === version ? readSpace(said) : null;

const isListed = (value: unknown): value is Listed => {
  const v = value as Record<string, unknown> | null;
  return (
    isHex(v?.id, 16) &&
    isVersion(v?.version) &&
    isNumber(v.seq) &&
    isHex(v.key, 61) &&
    isNumber(v.size) &&
    (v.locked === undefined || typeof v.locked === "string") &&
    (v.state === "there" || v.state === "deleted" || v.state === "emptied")
  );
};
export type Page = Space & {
  restored: number;
  changes: Listed[];
  /** Where to go on from. */
  next: number;
  more: boolean;
};
/** A page of the list of changes after place `after`. One that doesn't lead
 *  on would be read for ever, and one out of order would hide what it left
 *  behind. */
export function readPage(said: Json, after: number): Page | null {
  const space = readSpace(said);
  const { restored, changes, next, more } = said ?? {};
  if (
    !space ||
    !isRestored(restored) ||
    !Array.isArray(changes) ||
    changes.length > ENTRIES ||
    !changes.every(isListed) ||
    changes.some(({ seq }, i) => seq <= (changes[i - 1]?.seq ?? after)) ||
    !isNumber(next) ||
    typeof more !== "boolean" ||
    next < after ||
    (more && next === after)
  )
    return null;
  return { ...space, restored, changes, next, more };
}

/** One item as it came: its state is the server's word, and only what is
 *  locked in it says whether something was deleted. */
export type Fetched = {
  version: number;
  state: Listed["state"];
  key: string;
  locked: Uint8Array;
};
export function readItem(
  header: (name: string) => string | null,
  locked: Uint8Array,
): Fetched | null {
  const said = header("Faden-Version");
  const version = /^[1-9][0-9]*$/.test(said ?? "") ? Number(said) : null;
  const state = header("Faden-State");
  const key = header("Faden-Key");
  if (
    !isNumber(version) ||
    !isHex(key, 61) ||
    (state !== "there" && state !== "deleted" && state !== "emptied")
  )
    return null;
  return { version, state, key, locked };
}
