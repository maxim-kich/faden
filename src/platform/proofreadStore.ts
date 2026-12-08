// Where each file's waiting suggestions are kept across reloads
// (src/core/proofreadKeep.ts says what): a database of their own in this
// browser or the desktop app, apart from the writing, so they are never in
// a backup, an export, History or the recovery download. One record per
// file, by the file's id.
//
// Order: everything done to one record runs in one chain, in the order it
// was asked for. A write asked for before a removal never lands after it.
import { createStore, type UseStore } from "idb-keyval";
import type { KeptFile, ProofreadStore } from "../core/proofreadKeep";

// New names: see tests/kept-names.test.js.
export const PROOFREADS_DATABASE = "faden-proofreads";
export const PROOFREADS_STORE = "proofreads";

/** What the store needs of a database. */
export type KeptRecords = {
  set(id: string, value: unknown): Promise<void>;
  del(id: string): Promise<void>;
  entries(): Promise<[string, unknown][]>;
};

/** The store over `records`. */
export function keptStore(records: KeptRecords) {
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
  const store: ProofreadStore = {
    put: (id: string, record: KeptFile) =>
      inOrder(id, () => records.set(id, record)),
    remove: (id: string) => inOrder(id, () => records.del(id)),
  };
  return {
    store,
    /** Everything kept, as stored: read with readKept. Nothing if the
     *  database can't be read. */
    async all(): Promise<[string, unknown][]> {
      try {
        return await records.entries();
      } catch {
        return [];
      }
    },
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
  entries: () =>
    use("readonly", async (s) => {
      const [ids, values] = await Promise.all([
        done(s.getAllKeys()),
        done(s.getAll()),
      ]);
      return ids.map((id, i): [string, unknown] => [String(id), values[i]]);
    }),
};

const device = keptStore(idb);
export const proofreadStore = device.store;
export const keptProofreads = device.all;
/** Whether anything is kept: then proofreading loads at start, to bring
 *  it back. False if the database can't be read. */
export const anyKept = () =>
  use("readonly", (s) => done(s.count())).then(
    (n) => n > 0,
    () => false,
  );
