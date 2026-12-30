// Where a signed-in device keeps its sign-in and its account's keys
// (core/account/kept.ts says what): a database of its own, apart from the
// writing (platform/ownDatabase.ts). It is in no backup and no export.
//
// The keys are plain bytes, because the writing lies unlocked beside them:
// hiding them would protect nothing. Never log what is in here.
import {
  readKept,
  recordsOf,
  stored,
  type Kept,
  type Rule,
} from "../../core/account/kept";
import { ownDatabase } from "../ownDatabase";
import { markSignedIn as mark } from "./start";

// New names: see tests/kept-names.test.js.
export const ACCOUNT_DATABASE = "faden-account";
export const ACCOUNT_STORE = "kept";

const { transaction, changed, onChange } = ownDatabase(
  ACCOUNT_DATABASE,
  ACCOUNT_STORE,
);
/** Calls `tell` after each change, here or in another tab. */
export const onKeptChange = onChange;

/** Runs `body` with everything stored, in one transaction. */
const withAll = <T>(
  mode: IDBTransactionMode,
  body: (all: Map<string, unknown>, s: IDBObjectStore) => T,
) =>
  transaction(
    mode,
    (s) => [s.getAllKeys(), s.getAll()],
    ([names, values], s) =>
      body(new Map(names.map((n: string, i: number) => [n, values[i]])), s),
  );

/** What is kept. Throws if the browser refuses. */
export async function readStore(): Promise<Kept | "newer" | "damaged"> {
  const kept = await withAll("readonly", (all) => readKept(all));
  if (typeof kept === "object") mark(!!kept.session);
  return kept;
}

/** Changes what is kept as `rule` says, or gives its reason not to. Nothing
 *  is changed in what this Faden can't read. Throws if it can't be stored. */
export async function change<No extends string>(
  rule: Rule<No>,
): Promise<Kept | No | "newer" | "damaged"> {
  let wrote = false;
  const result = await withAll("readwrite", (all, s) => {
    const before = readKept(all);
    if (typeof before === "string") return before;
    const after = rule(before);
    if (typeof after === "string") return after;
    const [old, next] = [recordsOf(before), recordsOf(after)];
    // Before it is stored: a page that stops in between then only looks once
    // more, and never forgets that somebody signed in.
    if (after.session) mark(true);
    for (const [name, record] of next)
      if (old.get(name) !== record) {
        s.put(stored(record), name);
        wrote = true;
      }
    for (const name of old.keys())
      if (!next.has(name)) {
        s.delete(name);
        wrote = true;
      }
    return after;
  });
  if (typeof result === "object") mark(!!result.session);
  if (wrote) changed();
  return result;
}

/** For signing out, deleting the account and Forget on this device, and only
 *  for the writer's press: everything goes, also the keys of an account that
 *  was signed in before, and what this Faden can't read. Gives what was there,
 *  so that the server can be told which sign-in is over. With `only`, nothing
 *  goes unless that account is the one signed in, or signed out by the server. */
export async function forgetAll(
  only?: string,
): Promise<Kept | "newer" | "damaged"> {
  let kept = false;
  const before = await withAll("readwrite", (all, s) => {
    const there = readKept(all);
    kept =
      !!only && !(typeof there === "object" && there.session?.account === only);
    if (!kept) s.clear();
    return there;
  });
  if (kept) return before;
  mark(false);
  changed();
  return before;
}
