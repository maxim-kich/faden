// Where proofreads are kept across reloads (src/core/proofreadKeep.ts says
// what): a database of their own in this browser or the desktop app, apart
// from the writing, so they are never in a backup, an export, History or
// the recovery download. Loaded with proofreading.
//
// Two tabs: each record belongs to the one tab that holds its lock (Web
// Locks, by the record's id): the tab that started the proofread, or the
// first to read it back after a reload. Another tab leaves it alone, so
// a proofread never goes on in two tabs, and suggestions decided in one
// tab are never shown in another.
import { createStore } from "idb-keyval";
import type { KeptRecord, ProofreadStore } from "../core/proofreadKeep";
import { PROOFREADS_KEPT_KEY } from "./proofreadKept";

// New names: see tests/kept-names.test.js.
export const PROOFREADS_DATABASE = "faden-proofreads";
export const PROOFREADS_STORE = "proofreads";

const db = createStore(PROOFREADS_DATABASE, PROOFREADS_STORE);

// Only idb-keyval's createStore, which the app loads at start anyway: its
// other helpers would join the code every start loads.
const done = <T>(request: IDBRequest<T> | IDBTransaction) =>
  new Promise<T>((resolve, reject) => {
    if (request instanceof IDBTransaction) {
      request.oncomplete = () => resolve(undefined as T);
      request.onabort = request.onerror = () => reject(request.error);
    } else {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }
  });
const set = (id: string, value: unknown) =>
  db("readwrite", (s) => {
    s.put(value, id);
    return done(s.transaction);
  });
const del = (id: string) =>
  db("readwrite", (s) => {
    s.delete(id);
    return done(s.transaction);
  });
const count = () => db("readonly", (s) => done(s.count()));
async function entries(): Promise<[string, unknown][]> {
  return db("readonly", async (s) => {
    const [ids, values] = await Promise.all([
      done(s.getAllKeys()),
      done(s.getAll()),
    ]);
    return ids.map((id, i): [string, unknown] => [String(id), values[i]]);
  });
}

/** Locks this tab holds, each with how to let it go. */
const held = new Map<string, () => void>();

/**
 * Takes the record's lock if no tab has it. "held": this tab has it now;
 * "taken": another tab does; "none": this browser has no locks, so no tab
 * can be sure it is the only one.
 */
export function hold(id: string): Promise<"held" | "taken" | "none"> {
  if (held.has(id)) return Promise.resolve("held");
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return Promise.resolve("none");
  // One request at a time per record: a second would find this tab's own.
  let asking = asked.get(id);
  if (!asking) {
    asking = new Promise((resolve) => {
      locks
        .request(`faden-proofread-${id}`, { ifAvailable: true }, (lock) => {
          asked.delete(id);
          if (!lock) return resolve("taken");
          resolve("held");
          // Held until the record goes, or the tab closes.
          return new Promise<void>((release) => held.set(id, release));
        })
        .catch(() => {
          asked.delete(id);
          resolve("none");
        });
    });
    asked.set(id, asking);
  }
  return asking;
}
/** Requests for a lock not yet answered. */
const asked = new Map<string, Promise<"held" | "taken" | "none">>();

function release(id: string) {
  held.get(id)?.();
  held.delete(id);
}

function flag(on: boolean) {
  try {
    if (on) localStorage.setItem(PROOFREADS_KEPT_KEY, "1");
    else localStorage.removeItem(PROOFREADS_KEPT_KEY);
  } catch {
    // Then proofreads load when first used instead of at start.
  }
}

/** Writes started in this tab, and those under way: the flag stays while
 *  any is, or when one started while the store was counted. */
let writes = 0;
let writing = 0;

/** Clears the flag once nothing is kept. */
async function settle() {
  const before = writes;
  if (!writing && !(await count()) && !writing && writes === before)
    flag(false);
}

export const proofreadStore: ProofreadStore = {
  async put(id: string, record: KeptRecord) {
    writes++;
    writing++;
    flag(true);
    try {
      // Another tab's: never written over.
      if ((await hold(id)) === "taken") return;
      await set(id, record);
    } finally {
      writing--;
    }
  },
  async remove(id: string) {
    await del(id);
    release(id);
    await settle();
  },
};

/** Everything kept, as stored: read with readKept. Nothing if the
 *  database can't be read. */
export async function keptProofreads(): Promise<[string, unknown][]> {
  try {
    return await entries();
  } catch {
    return [];
  }
}

/** Removes kept records that can't be used, or whose document is gone.
 *  Best effort. */
export async function discardKept(ids: readonly string[]) {
  try {
    for (const id of ids) {
      await del(id);
      release(id);
    }
    await settle();
  } catch {
    // Tried again at the next start.
  }
}
