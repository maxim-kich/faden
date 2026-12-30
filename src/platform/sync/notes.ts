// Where sync keeps its notes (core/sync/notes.ts says what): a database of its
// own, apart from the writing. It has texts of the writing in it, and like the
// writing it is in no log. Not used by the app yet.
import {
  aboutName,
  changesOf,
  goesOn,
  isSpare,
  isSpareText,
  namesOf,
  readAbout,
  readNotes,
  setsIn,
  filesAtOnce,
  stored,
  type About,
  type Notes,
  type Unread,
} from "../../core/sync/notes";
import type { WritingDoc } from "../../types";
import { ownDatabase } from "../ownDatabase";

// New names: see tests/kept-names.test.js.
export const SYNC_DATABASE = "faden-sync";
export const SYNC_STORE = "notes";

const { transaction, changed, onChange } = ownDatabase(
  SYNC_DATABASE,
  SYNC_STORE,
);
/** Calls `tell` after each change, here or in another tab. */
export const onNotesChange = onChange;

const allOf = (set: string) => IDBKeyRange.bound(...namesOf(set), false, true);

/** The notes of a set of keys. Throws if the browser refuses. */
export const openNotes = (set: string): Promise<Notes | Unread | "nothing"> =>
  transaction(
    "readonly",
    (s) => [s.getAllKeys(allOf(set)), s.getAll(allOf(set))],
    ([names, values]) =>
      readNotes(
        set,
        new Map(names.map((n: string, i: number) => [n, values[i]])),
      ),
  );
/** Only whether anything may be sent, and by its counter whether anything
 *  changed. */
export const openAbout = (set: string): Promise<About | Unread | "nothing"> =>
  transaction(
    "readonly",
    (s) => [s.get(aboutName(set))],
    ([about]) => readAbout(about),
  );

/** Switches sending on or off, also for the first time. Off, what other tabs
 *  are in the middle of stores nothing more. The notes stay: without them,
 *  all that is on the server would be of nobody known. */
export async function switchSending(set: string, account: string, on: boolean) {
  const result = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(set))],
    ([value], s): About | Unread => {
      const before = readAbout(value);
      if (before === "newer" || before === "damaged") return before;
      if (typeof before === "object" && before.on === on) return before;
      const about: About =
        before === "nothing"
          ? { account, on, started: false, counter: 1 }
          : { ...before, on, counter: before.counter + 1 };
      s.put(stored(about), aboutName(set));
      return about;
    },
  );
  changed();
  return result;
}

/** Stores what became of `from`, all of it or nothing, and gives the notes to
 *  go on with. `changed`: they aren't those of `from` any more, or sending was
 *  switched off. Nothing is stored then, and what follows from them may not be
 *  sent. Throws if it can't be stored: that goes for this too. */
export function saveNotes(
  from: Notes,
  next: Pick<Notes, "progress" | "keys">,
): Promise<Notes | "changed"> {
  const about = {
    ...from.about,
    started: true,
    counter: from.about.counter + 1,
  };
  const to = { ...from, ...next, about };
  // Notes that were never stored have nothing to leave out.
  const changes = changesOf(from.about.started ? from : null, to);
  return transaction(
    "readwrite",
    (s) => [s.get(aboutName(from.set))],
    ([now], s) => {
      if (!goesOn(from, readAbout(now))) return "changed";
      for (const [name, record] of changes)
        if (record) s.put(record, name);
        else s.delete(name);
      s.put(stored(about), aboutName(from.set));
      return to;
    },
  );
}

/** Deletes the notes of each other set of `account` that `isOver` says yes to,
 *  as part of a transaction in which `names` are all there are. */
function forgetOthers(
  s: IDBObjectStore,
  names: string[],
  { set, account }: { set: string; account: string },
  isOver: (old: Notes | Unread | "nothing") => boolean = () => true,
) {
  for (const other of setsIn(names)) {
    if (other === set) continue;
    const asked = s.get(aboutName(other));
    asked.onsuccess = () => {
      const about = readAbout(asked.result);
      if (typeof about === "string" || about.account !== account) return;
      const values = s.getAll(allOf(other));
      values.onsuccess = () => {
        const own = names.filter((name) => setsIn([name])[0] === other).sort();
        const all = new Map(own.map((name, i) => [name, values.result[i]]));
        if (isOver(readNotes(other, all))) s.delete(allOf(other));
      };
    };
  }
}

/** For deleting the account: all its notes go, those of `set` also if this
 *  Faden can't read them. What another tab is in the middle of can't bring
 *  them back. */
export async function forgetNotes(set: string, account: string) {
  await transaction(
    "readwrite",
    (s) => [s.getAllKeys()],
    ([names], s) => {
      s.delete(allOf(set));
      forgetOthers(s, names, { set, account });
    },
  );
  changed();
}
/** Once something was sent with a new set of keys: the notes of the account's
 *  earlier sets go, except those that have words the writing hasn't
 *  (`isSpare`). `docs`: the writing as it is stored. */
export const forgetEarlier = (
  set: string,
  account: string,
  docs: readonly WritingDoc[],
): Promise<void> =>
  transaction(
    "readwrite",
    (s) => [s.getAllKeys(), s.get(aboutName(set))],
    ([names, value], s) => {
      const about = readAbout(value);
      if (typeof about === "string" || !about.started) return;
      forgetOthers(
        s,
        names,
        { set, account },
        (old) => typeof old === "object" && isSpare(old, docs),
      );
    },
  );

/** Deletes the texts of what was sent and isn't answered, of every set, for a
 *  save of the writing that has no room. Everything else about them stays, and
 *  the counter too: whoever goes on from the notes only knows more. Whether
 *  there were any. */
export const freeTexts = (): Promise<boolean> =>
  transaction(
    "readwrite",
    (s) => [s.getAllKeys()],
    ([names]: string[][], s) => {
      const texts = names.filter(isSpareText);
      for (const name of texts) s.delete(name);
      return texts.length > 0;
    },
  );

/** How many files may be planned at once (`filesAtOnce`). */
export async function roomForFiles(library: number) {
  let room: StorageEstimate = {};
  try {
    room = await navigator.storage.estimate();
  } catch {
    // The browser doesn't say.
  }
  return filesAtOnce(room, library);
}
