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
//
// Order: everything done to one record (taking its lock, writing it,
// removing it, letting the lock go) runs in one chain, in the order it was
// asked for. A write asked for before a removal never lands after it.
import { createStore, type UseStore } from "idb-keyval";
import type { KeptRecord, ProofreadStore } from "../core/proofreadKeep";
import { PROOFREADS_KEPT_KEY } from "./proofreadKept";

// New names: see tests/kept-names.test.js.
export const PROOFREADS_DATABASE = "faden-proofreads";
export const PROOFREADS_STORE = "proofreads";

/** What the store needs of a database. */
export type KeptRecords = {
  get(id: string): Promise<unknown>;
  set(id: string, value: unknown): Promise<void>;
  del(id: string): Promise<void>;
  count(): Promise<number>;
  entries(): Promise<[string, unknown][]>;
};

/** What the store needs of Web Locks. */
export type KeptLocks = Pick<LockManager, "request">;

export type HoldResult = "held" | "taken";

/**
 * The store over `records`, with `locks` (none: this browser has no Web
 * Locks) and `flag`, which marks whether anything may be kept.
 */
export function keptStore(
  records: KeptRecords,
  locks: KeptLocks | undefined,
  flag: (on: boolean) => void,
) {
  /** Locks this tab holds, each with how to let it go. */
  const held = new Map<string, () => void>();
  /** Each record's chain: the last thing asked of it. */
  const chains = new Map<string, Promise<unknown>>();
  /** Runs `step` after everything asked of record `id` before it. */
  function inOrder<T>(id: string, step: () => Promise<T>): Promise<T> {
    // The chain holds only what has settled, failed or not, so a step
    // that fails never stops the next one.
    const result = (chains.get(id) ?? Promise.resolve()).then(step);
    const tail = result.catch(() => {});
    chains.set(id, tail);
    void tail.then(() => {
      if (chains.get(id) === tail) chains.delete(id);
    });
    return result;
  }

  /** Takes the lock now, in the chain. */
  function take(id: string): Promise<HoldResult> {
    if (held.has(id)) return Promise.resolve("held");
    if (!locks) return Promise.resolve("taken");
    return new Promise((resolve) => {
      locks
        .request(`faden-proofread-${id}`, { ifAvailable: true }, (lock) => {
          if (!lock) return resolve("taken");
          // Held until the record goes, or the tab closes.
          return new Promise<void>((release) => {
            held.set(id, release);
            resolve("held");
          });
        })
        .catch(() => resolve("taken"));
    });
  }
  function release(id: string) {
    held.get(id)?.();
    held.delete(id);
  }

  /** Writes started in this tab, and those under way: the flag stays
   *  while any is, or when one started while the store was counted. */
  let writes = 0;
  let writing = 0;
  async function settle() {
    const before = writes;
    if (!writing && !(await records.count()) && !writing && writes === before)
      flag(false);
  }

  /** Each record's write not yet started: a newer one takes its place,
   *  so a record written again with every keystroke is written once per
   *  turn of its chain, the latest state each time. */
  const waiting = new Map<
    string,
    { record: KeptRecord; done: Promise<void> | null }
  >();

  const store: ProofreadStore = {
    put(id: string, record: KeptRecord) {
      // Without Web Locks no tab can be sure a record is its own alone:
      // nothing is kept, and nothing comes back.
      if (!locks)
        return Promise.reject(new Error("This browser can't keep proofreads."));
      const queued = waiting.get(id);
      if (queued?.done) {
        queued.record = record;
        return queued.done;
      }
      const entry: { record: KeptRecord; done: Promise<void> | null } = {
        record,
        done: null,
      };
      waiting.set(id, entry);
      writes++;
      writing++;
      flag(true);
      entry.done = inOrder(id, async () => {
        if (waiting.get(id) === entry) waiting.delete(id);
        try {
          // Another tab's: never written over.
          if ((await take(id)) === "taken") return;
          await records.set(id, entry.record);
          // Again, in case another tab cleared it while this one wrote.
          flag(true);
        } finally {
          writing--;
        }
      });
      return entry.done;
    },
    remove(id: string) {
      // A write asked for after this one comes after it.
      waiting.delete(id);
      return inOrder(id, async () => {
        try {
          await records.del(id);
        } finally {
          release(id);
        }
        await settle();
      });
    },
  };

  return {
    store,
    /** Takes the record's lock if no tab has it. "held": this tab has it
     *  now; "taken": another tab does (or this browser has no locks). */
    hold: (id: string) => inOrder(id, () => take(id)),
    /**
     * Takes the record's lock (`hold`) and, unless another tab has it,
     * reads the record as stored at that moment: what a tab brings back is
     * decided from this alone, never from what it read before it held the
     * lock (the tab that had it may have removed it, or sent more
     * requests, meanwhile). `record` is undefined when it is gone.
     */
    claim: (id: string) =>
      inOrder(id, async () => {
        const owned = await take(id);
        if (owned === "taken") return { owned } as const;
        const record: unknown = await records.get(id).catch(() => undefined);
        return { owned, record };
      }),
    /** Everything kept, as stored: read with readKept. Nothing if the
     *  database can't be read. */
    async all(): Promise<[string, unknown][]> {
      if (!locks) return [];
      try {
        return await records.entries();
      } catch {
        return [];
      }
    },
    /** Removes records that can't be used, or whose document is gone.
     *  Best effort: tried again at the next start. */
    discard: (ids: readonly string[]) =>
      Promise.all(ids.map((id) => store.remove(id).catch(() => {}))).then(
        () => {},
      ),
  };
}

// The device's: IndexedDB through idb-keyval's createStore only, which the
// app loads at start anyway (its other helpers would join the code every
// start loads), opened when first used.
let db: UseStore | null = null;
const use: UseStore = (mode, callback) =>
  (db ??= createStore(PROOFREADS_DATABASE, PROOFREADS_STORE))(mode, callback);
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
const idb: KeptRecords = {
  get: (id) => use("readonly", (s) => done(s.get(id))),
  set: (id, value) =>
    use("readwrite", (s) => {
      s.put(value, id);
      return done(s.transaction);
    }),
  del: (id) =>
    use("readwrite", (s) => {
      s.delete(id);
      return done(s.transaction);
    }),
  count: () => use("readonly", (s) => done(s.count())),
  entries: () =>
    use("readonly", async (s) => {
      const [ids, values] = await Promise.all([
        done(s.getAllKeys()),
        done(s.getAll()),
      ]);
      return ids.map((id, i): [string, unknown] => [String(id), values[i]]);
    }),
};

function flag(on: boolean) {
  try {
    if (on) localStorage.setItem(PROOFREADS_KEPT_KEY, "1");
    else localStorage.removeItem(PROOFREADS_KEPT_KEY);
  } catch {
    // Then proofreads load when first used instead of at start.
  }
}

const device = keptStore(
  idb,
  typeof navigator === "undefined" ? undefined : navigator.locks,
  flag,
);
export const proofreadStore = device.store;
export const hold = device.hold;
export const claimKept = device.claim;
export const keptProofreads = device.all;
export const discardKept = device.discard;
