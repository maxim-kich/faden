// A database of its own for what isn't the writing: what an account needs on
// this device, and sync's notes. Nothing here opens the writing's database,
// and saving the writing never waits for one of these. They share the room the
// browser gives, though.
import { createStore } from "idb-keyval";

export function ownDatabase(database: string, name: string) {
  let store = createStore(database, name);
  /** Another tab wants to delete or upgrade the database: this one is not in
   *  its way, and opens it again when it is next needed. */
  const makeWay = (db: IDBDatabase) => {
    db.onversionchange = () => {
      db.close();
      store = createStore(database, name);
    };
  };

  const listeners = new Set<() => void>();
  const tellHere = () => listeners.forEach((tell) => queueMicrotask(tell));
  /** Tells the other tabs to look again, and nothing else. */
  let channel: BroadcastChannel | undefined;
  const otherTabs = () => {
    if (!channel) {
      channel = new BroadcastChannel(database);
      channel.onmessage = tellHere;
    }
    return channel;
  };

  let removing: Promise<void> | null = null;
  /** Another tab holds the database that is being deleted. */
  let held = false;
  const waiting = new Set<() => void>();

  return {
    /** Runs `body` with what `ask` asked for, in one transaction. Done once the
     *  browser says that what it wrote is on the disk: only then may something
     *  be sent that relies on it. Rejects if it can't be, also where the
     *  browser throws at once. */
    transaction: async <T>(
      mode: IDBTransactionMode,
      ask: (s: IDBObjectStore) => IDBRequest[],
      body: (found: any[], s: IDBObjectStore) => T,
    ): Promise<T> => {
      // It would wait until the other tab lets go.
      if (held) throw new DOMException("Being deleted.", "InvalidStateError");
      return store(
        "readonly",
        (opened) =>
          new Promise<T>((resolve, reject) => {
            const { db } = opened.transaction;
            makeWay(db);
            const tx = db.transaction(name, mode, { durability: "strict" });
            const s = tx.objectStore(name);
            const asked = ask(s);
            let result: T;
            let failed: unknown;
            asked.at(-1)!.onsuccess = () => {
              try {
                result = body(
                  asked.map((request) => request.result),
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
    },
    /** Deletes the whole database. The other tabs make way. One that hangs may
     *  not: then `waits` is called, and it is deleted once that tab is gone,
     *  as nobody can take that back. */
    remove(waits: () => void) {
      let late: ReturnType<typeof setTimeout>;
      if (held) waits();
      waiting.add(waits);
      return (removing ??= new Promise<void>((done, failed) => {
        const asked = indexedDB.deleteDatabase(database);
        const blocked = () => {
          clearTimeout(late);
          held = true;
          waiting.forEach((tell) => tell());
        };
        asked.onblocked = blocked;
        // Firefox doesn't always say so.
        late = setTimeout(blocked, 3000);
        asked.onerror = () => failed(asked.error);
        asked.onsuccess = () => done();
      }).finally(() => {
        clearTimeout(late);
        removing = null;
        held = false;
        waiting.clear();
        store = createStore(database, name);
      }));
    },
    /** What was stored is stored, whether or not anybody can be told. */
    changed() {
      tellHere();
      try {
        otherTabs().postMessage(null);
      } catch {
        // The other tabs find out when they next look.
      }
    },
    /** Calls `tell` after each change, here or in another tab. */
    onChange(tell: () => void) {
      try {
        otherTabs();
      } catch {
        // Only this tab's changes, then.
      }
      listeners.add(tell);
      return () => void listeners.delete(tell);
    },
  };
}
