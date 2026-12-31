// The app's own storage on a store in memory, for the tests of what is stored.
import { loadTs } from "./load-ts.js";
import { asValue } from "./store-workspaces.js";

const { recordsBackend } = await loadTs("store/saved.ts");
const S = await loadTs("historyStorage.ts");
const { validateWorkspace } = await loadTs("workspace.ts");

export const clone = (v) => (v === undefined ? v : structuredClone(v));
export const size = (v) => (v === undefined ? 0 : JSON.stringify(v).length);

/** A store of keys and values whose transactions are kept or dropped
 *  whole. `fail(key)` aborts a transaction that writes `key`; with
 *  `limit`, one that would make it hold more than that (in characters of
 *  JSON) fails as a full browser's does. */
export function memory() {
  const map = new Map();
  const mem = {
    map,
    fail: null,
    limit: Infinity,
    /** How often a transaction read every record's value. */
    rangeReads: 0,
    /** Keys each kept transaction wrote or deleted. */
    written: [],
    transact: (mode, body) =>
      new Promise((resolve, reject) => {
        const work = new Map(map);
        const touched = new Set();
        let value;
        const write = (key) => {
          if (mode !== "readwrite") throw new Error("read-only transaction");
          if (mem.fail?.(key)) throw new Error("cut short");
          touched.add(key);
        };
        const kv = {
          read: (keys, under, then) => (
            under !== null && mem.rangeReads++,
            then(
              keys.map((k) => clone(work.get(k))),
              under === null
                ? []
                : [...work]
                    .filter(([k]) => k.startsWith(under))
                    .sort(([a], [b]) => (a < b ? -1 : 1))
                    .map(([k, v]) => [k, clone(v)]),
            )
          ),
          keys: (under, then) =>
            then([...work.keys()].filter((k) => k.startsWith(under)).sort()),
          put: (key, v) => {
            write(key);
            work.set(key, clone(v));
            let total = 0;
            if (mem.limit !== Infinity)
              for (const value of work.values()) total += size(value);
            if (total > mem.limit) {
              const e = new Error("Quota exceeded");
              e.name = "QuotaExceededError";
              throw e;
            }
          },
          delete: (key) => (write(key), work.delete(key)),
        };
        try {
          body(kv, (v) => (value = v));
        } catch (e) {
          return reject(e);
        }
        map.clear();
        for (const [k, v] of work) map.set(k, v);
        if (touched.size) mem.written.push([...touched]);
        resolve(value);
      }),
    dump: () => asValue([...map].sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  return mem;
}
/** The storage from before records, on the same store: what the browser
 *  build keeps as `browserBackend`, in short. */
export function beforeBackend(mem) {
  let seen;
  return {
    read: () =>
      mem.transact("readonly", (kv, done) =>
        kv.read([S.WORKSPACE_KEY, S.SAVE_ID_KEY], null, ([workspace, id]) => {
          const refs = S.referencedRefs(workspace);
          kv.read(
            refs.map((ref) => S.HISTORY_PREFIX + ref),
            null,
            (records) =>
              done({
                workspace,
                history: new Map(refs.map((ref, i) => [ref, records[i]])),
                accept: () => (seen = id),
              }),
          );
        }),
      ),
    commit: ({ workspace, put, remove }) =>
      mem
        .transact("readwrite", (kv, done) =>
          kv.read([S.WORKSPACE_KEY, S.SAVE_ID_KEY], null, ([saved, id]) => {
            if (S.isNewerFormat(saved)) throw new Error(S.NEWER_FORMAT_SAVED);
            if (id !== seen) throw new Error(S.SAVED_ELSEWHERE);
            for (const [ref, record] of put)
              kv.put(S.HISTORY_PREFIX + ref, record);
            kv.put(S.WORKSPACE_KEY, workspace);
            const named = new Set(S.referencedRefs(workspace));
            for (const ref of new Set([...remove, ...S.referencedRefs(saved)]))
              if (!named.has(ref)) kv.delete(S.HISTORY_PREFIX + ref);
            const next = `id-${Math.random()}`;
            kv.put(S.SAVE_ID_KEY, next);
            done(next);
          }),
        )
        .then((id) => void (seen = id)),
  };
}
/** The storage of a tab on `mem`. */
export const tab = (mem) =>
  S.createStorage(
    recordsBackend(mem.transact, validateWorkspace, beforeBackend(mem)),
    validateWorkspace,
  );
