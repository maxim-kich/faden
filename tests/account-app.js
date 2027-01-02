// What the tests of the app's part of accounts share: devices that run the
// app's own code (src/platform/account/), each on a small stand-in for the
// browser's database, and ask the server's own code (tests/account-site.js).
// tests/browser/account-store.spec.ts has the real databases.
import { account as handle } from "../cloudflare/account/index.js";
import { isSyncPath, sync } from "../cloudflare/sync/index.js";
import { loadChanged } from "./load-ts.js";
import { SITE } from "./account-site.js";

/** What each device has stored, by the name of its database. */
const databases = new Map();
globalThis.IDBKeyRange = { bound: (from, to) => ({ from, to }) };
/** The names in a range, without its end. */
const namesIn = (map, range) =>
  [...map.keys()]
    .filter((n) => !range || (n >= range.from && n < range.to))
    .sort();
/** Enough of IndexedDB for one store: one transaction after the other, and
 *  what it changed counts only once it is complete. */
globalThis.indexedDB = {
  open(name) {
    const d = {
      stored: new Map(),
      refused: false,
      /** A full disk may refuse to delete, once. */
      refusesOnce: false,
      turn: Promise.resolve(),
      /** What another tab does before each of the next transactions. */
      before: [],
      /** Asked around each transaction. True: the page is closed there. */
      closed: () => false,
    };
    databases.set(name, d);
    const db = {
      transaction() {
        const requests = [];
        let copy;
        const request = (run) => {
          const r = {};
          requests.push(() => {
            r.result = run();
            r.onsuccess?.();
          });
          return r;
        };
        const store = {
          // In the order of the names, as a browser gives them.
          getAllKeys: (range) => request(() => namesIn(copy, range)),
          getAll: (range) =>
            request(() =>
              structuredClone(namesIn(copy, range).map((n) => copy.get(n))),
            ),
          get: (name) => request(() => structuredClone(copy.get(name))),
          put(value, name) {
            if (d.refused)
              throw new DOMException("Full.", "QuotaExceededError");
            const taken = structuredClone(value);
            return request(() => copy.set(name, taken));
          },
          delete: (which) =>
            request(() => {
              if (d.refusesOnce) {
                d.refusesOnce = false;
                tx.error = new DOMException("Full.", "QuotaExceededError");
                return tx.abort();
              }
              if (typeof which === "string") copy.delete(which);
              else for (const n of namesIn(copy, which)) copy.delete(n);
            }),
          clear() {
            if (d.refused) throw new DOMException("Refused.", "UnknownError");
            return request(() => copy.clear());
          },
        };
        let aborted = false;
        const tx = { db, objectStore: () => store };
        tx.abort = () => (aborted = true);
        store.transaction = tx;
        d.turn = d.turn.then(() => {
          d.before.shift()?.();
          if (d.closed()) return;
          copy = new Map(d.stored);
          while (requests.length && !aborted) requests.shift()();
          if (aborted) return tx.onabort?.();
          d.stored = copy;
          if (!d.closed()) tx.oncomplete?.();
        });
        return tx;
      },
    };
    const opened = { result: db };
    queueMicrotask(() => opened.onsuccess?.());
    return opened;
  },
};
globalThis.BroadcastChannel = class {
  postMessage() {}
};
/** How each device reaches the server. */
globalThis.fetchOf = {};

let count = 0;
/** A device with an app of its own. `net` may stand between it and the site
 *  `w`: it gets what is asked and `send`, which reaches the server. */
export async function device(w, more = []) {
  const name = `device-${++count}`;
  const changes = [
    {
      path: "platform/account/store.ts",
      from: '"faden-account"',
      to: `"${name}"`,
    },
    {
      path: "platform/sync/notes.ts",
      from: '"faden-sync"',
      to: `"${name}-sync"`,
    },
    {
      path: "platform/account/requests.ts",
      from: "await fetch(",
      to: `await globalThis.fetchOf["${name}"](`,
    },
    {
      path: "platform/account/connection.ts",
      from: "await fetch(",
      to: `await globalThis.fetchOf["${name}"](`,
    },
  ];
  changes.push(...more);
  const cache = new Map();
  const load = (path) => loadChanged(path, changes, cache);
  const d = {
    ...(await load("platform/account/store.ts")),
    ...(await load("platform/account/account.ts")),
    ...(await load("platform/account/who.ts")),
    ...(await load("platform/account/keys.ts")),
    ...(await load("platform/account/adding.ts")),
    ...(await load("platform/account/connection.ts")),
    ...(await load("platform/sync/requests.ts")),
    ...(await load("platform/sync/notes.ts")),
    ...(await load("core/sync/items.ts")),
    /** Only for who asks, as below. */
    watch: () => load("platform/account/watch.ts"),
    /** The rounds of sync, only for who asks: with all the rules they take
     *  much memory. */
    rounds: async () => ({
      ...(await load("platform/sync/round.ts")),
      ...(await load("core/sync/sending.ts")),
      ...(await load("platform/sync/driver.ts")),
      ...(await load("platform/sync/fetching.ts")),
      ...(await load("platform/sync/news.ts")),
      ...(await load("core/sync/news.ts")),
      ...(await load("sync/round.ts")),
      ...(await load("sync/progress.ts")),
    }),
    /** What locks the items, by itself. */
    locks: await load("keys/index.ts"),
    /** The site it asks. */
    w,
    asked: [],
    /** What it asked and has no answer to yet. */
    waiting: new Set(),
    net: (_asked, send) => send(),
    db: () => databases.get(name),
    syncDb: () => databases.get(`${name}-sync`),
  };
  globalThis.fetchOf[name] = async (path, { signal, ...init }) => {
    const isSync = isSyncPath(path);
    const asked = `${init.method} ${isSync ? path : path.slice("/api/account".length)}`;
    d.asked.push(asked);
    const send = () =>
      (isSync ? sync : handle)(
        new Request(SITE + path, {
          ...init,
          headers: {
            ...init.headers,
            "CF-Connecting-IP": "192.0.2.1",
            // A browser adds it by itself.
            ...(init.body && {
              "Content-Length": String(new Blob([init.body]).size),
            }),
          },
        }),
        d.w.env,
        { waitUntil: (job) => d.w.jobs.push(job) },
        isSync ? () => d.w.now : d.w.now,
      );
    const stopped = new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason)),
    );
    stopped.catch(() => {});
    const one = {};
    d.waiting.add(one);
    const answer = await Promise.race([
      (async () => d.net(asked, send, init))(),
      stopped,
    ]).finally(() => d.waiting.delete(one));
    const text = () => Promise.race([answer.text(), stopped]);
    const body = answer.body && {
      getReader() {
        const reader = answer.body.getReader();
        return { read: () => Promise.race([reader.read(), stopped]) };
      },
    };
    return {
      status: answer.status,
      headers: answer.headers,
      text,
      body,
    };
  };
  return d;
}

/** The request never arrives. */
export const lost = () => Promise.reject(new TypeError("Failed to fetch"));
/** It does, and the answer is lost. */
export const unanswered = async (_asked, send) => {
  await send();
  return lost();
};
/** `net` for the first request like `what`; the others go through. */
export const once = (what, net) => {
  let done = false;
  return (asked, send) => {
    if (done || !asked.startsWith(what)) return send();
    done = true;
    return net(asked, send);
  };
};
