// Where a signed-in device keeps its sign-in and its account's keys
// (core/account/kept.ts says what): a database of its own, apart from the
// writing. Nothing here opens the writing's database, and saving the writing
// never waits for this one. It is in no backup and no export.
//
// The keys are plain bytes, because the writing lies unlocked beside them:
// hiding them would protect nothing. Never log what is in here.
//
// Not used by the app yet.
import { createStore } from "idb-keyval";
import {
  readKept,
  recordsOf,
  stored,
  type Kept,
  type Rule,
} from "../../core/account/kept";

// New names: see tests/kept-names.test.js.
export const ACCOUNT_DATABASE = "faden-account";
export const ACCOUNT_STORE = "kept";
/** Whether somebody signed in here, so that the start needn't open a database
 *  to learn that nobody did. The database is what counts. */
export const ACCOUNT_KEY = "faden.account";

let store = createStore(ACCOUNT_DATABASE, ACCOUNT_STORE);
/** Another tab wants to delete or upgrade the database: this one is not in
 *  its way, and opens it again when it is next needed. */
const makeWay = (db: IDBDatabase) => {
  db.onversionchange = () => {
    db.close();
    store = createStore(ACCOUNT_DATABASE, ACCOUNT_STORE);
  };
};

const listeners = new Set<() => void>();
const tellHere = () => listeners.forEach((tell) => queueMicrotask(tell));
/** Tells the other tabs to look again, and nothing else. */
let channel: BroadcastChannel | undefined;
const otherTabs = () => {
  if (!channel) {
    channel = new BroadcastChannel(ACCOUNT_DATABASE);
    channel.onmessage = tellHere;
  }
  return channel;
};
/** What was stored is stored, whether or not anybody can be told. */
const changed = () => {
  tellHere();
  try {
    otherTabs().postMessage(null);
  } catch {
    // The other tabs find out at their next request.
  }
};
/** Calls `tell` after each change, here or in another tab. */
export function onKeptChange(tell: () => void) {
  try {
    otherTabs();
  } catch {
    // Only this tab's changes, then.
  }
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

/** Without `localStorage` only the start doesn't know: opening the account
 *  finds the sign-in all the same. */
function mark(signedIn: boolean) {
  try {
    if (signedIn) localStorage.setItem(ACCOUNT_KEY, "1");
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // As above.
  }
}

/** Runs `body` with everything stored, in one transaction. Done once the
 *  browser says that what it wrote is on the disk: only then may something be
 *  sent that relies on it. Rejects if it can't be, also where the browser
 *  throws at once. */
const transaction = async <T>(
  mode: IDBTransactionMode,
  body: (all: Map<string, unknown>, s: IDBObjectStore) => T,
): Promise<T> =>
  store(
    "readonly",
    (opened) =>
      new Promise<T>((resolve, reject) => {
        const { db } = opened.transaction;
        makeWay(db);
        const tx = db.transaction(ACCOUNT_STORE, mode, {
          durability: "strict",
        });
        const s = tx.objectStore(ACCOUNT_STORE);
        const names = s.getAllKeys();
        const values = s.getAll();
        let result: T;
        let failed: unknown;
        values.onsuccess = () => {
          try {
            result = body(
              new Map(
                names.result.map((n, i) => [String(n), values.result[i]]),
              ),
              s,
            );
          } catch (error) {
            failed = error;
            tx.abort();
          }
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failed ?? tx.error);
      }),
  );

/** What is kept. Throws if the browser refuses. */
export async function readStore(): Promise<Kept | "newer" | "damaged"> {
  const kept = await transaction("readonly", (all) => readKept(all));
  if (typeof kept === "object") mark(!!kept.session);
  return kept;
}

/** Changes what is kept as `rule` says, or gives its reason not to. Nothing
 *  is changed in what this Faden can't read. Throws if it can't be stored. */
export async function change<No extends string>(
  rule: Rule<No>,
): Promise<Kept | No | "newer" | "damaged"> {
  let wrote = false;
  const result = await transaction("readwrite", (all, s) => {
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
  const before = await transaction("readwrite", (all, s) => {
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
