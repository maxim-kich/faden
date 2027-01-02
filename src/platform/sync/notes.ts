// Where sync keeps its notes (core/sync/notes.ts says what): a database of its
// own, apart from the writing. It has texts of the writing in it, and like the
// writing it is in no log.
import type { Joined } from "../../core/sync/joined";
import {
  aboutName,
  byTime,
  changesOf,
  clearedNames,
  firstCounter,
  goesOn,
  isSpare,
  isSpareText,
  namedIn,
  namesOf,
  ownerIn,
  restName,
  SPARED,
  sparesIn,
  stillSpared,
  joinedName,
  laterName,
  readAbout,
  readKept,
  readNotes,
  isAgreed,
  isUndecided,
  OFF,
  offIn,
  setsIn,
  filesAtOnce,
  stored,
  withAnswer,
  type About,
  type Notes,
  type Unread,
} from "../../core/sync/notes";
import type { Kept, Later, Off } from "../../core/sync/news";
import {
  sparedVersions,
  type Answered,
  type Progress,
} from "../../sync/progress";
import type { WritingDoc } from "../../types";
import { forSync } from "../../core/account/kept";
import { readStore } from "../account/store";
import { ownDatabase } from "../ownDatabase";

// New names: see tests/kept-names.test.js.
export const SYNC_DATABASE = "faden-sync";
export const SYNC_STORE = "notes";

const { transaction, changed, onChange } = ownDatabase(
  SYNC_DATABASE,
  SYNC_STORE,
);
/** Calls `tell` once sending was switched on or off, the writer answered or the
 *  notes were deleted, here or in another tab. What a round stores isn't told:
 *  whoever goes on from the notes finds that by their counter. */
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
 *  all that is on the server would be of nobody known. Where they can't be read
 *  they are left alone, and off holds for later keys. */
export async function switchSending(set: string, account: string, on: boolean) {
  const result = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(set)), s.get(OFF)],
    ([value, was], s): About | Unread => {
      const before = readAbout(value);
      const off = offIn(was);
      if (!on && !off.has(account)) putOffs(s, off.set(account, "writer"));
      if (before === "newer" || before === "damaged") return before;
      if (on && off.delete(account)) putOffs(s, off);
      if (typeof before === "object" && before.on === on) return before;
      const about: About =
        before === "nothing"
          ? { account, on, started: false, counter: firstCounter() }
          : { ...before, on, counter: before.counter + 1 };
      // Another day it is another question.
      if (about.joins) about.joins = { ...about.joins, device: null };
      s.delete(laterName(set));
      s.put(stored(about), aboutName(set));
      return about;
    },
  );
  changed();
  return result;
}

/** Switches sending on for an account whose keys are ready, if nobody ever
 *  switched it on or off. */
export async function startSending(set: string, account: string) {
  const isStored = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(set)), s.get(OFF)],
    ([value, was], s) => {
      const off = offIn(was).get(account);
      if (!isUndecided({ about: readAbout(value), off })) return false;
      const counter = firstCounter();
      const about: About = { account, on: true, started: false, counter };
      s.put(stored(about), aboutName(set));
      return true;
    },
  );
  if (isStored) changed();
}

/** Stores the writer's answer to `many-deleted`, and the next round, which
 *  starts at once, goes by it. One that is under way stores nothing more.
 *  False if nothing was stored: whoever asked looks at the question again. */
export async function answerDeletions(
  set: string,
  answered: Answered & { restored: number },
) {
  const isStored = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(set)), s.get(restName(set))],
    ([value, rest], s) => {
      const about = readAbout(value);
      const record = withAnswer(rest, answered);
      if (typeof about === "string" || !about.on || !record) return false;
      s.put(record, restName(set));
      s.delete(laterName(set));
      const counter = about.counter + 1;
      s.put(stored({ ...about, counter }), aboutName(set));
      return true;
    },
  );
  if (isStored) changed();
  return isStored;
}

/** Stores that the writer agrees to `join`, and the next round, which starts at
 *  once, joins. `copy`: the id for the copy of the writing from before. False if
 *  nothing was stored, as nobody is asked any more. */
export async function answerJoin(set: string, copy: string) {
  const kept = await readStore();
  const device = typeof kept === "object" ? kept.session?.device : undefined;
  if (!device) return false;
  const isStored = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(set))],
    ([value], s) => {
      const about = readAbout(value);
      if (typeof about === "string" || !about.on) return false;
      // Joining is under way, or there is nothing to join.
      if (about.started && (!about.joins || isAgreed(about, device)))
        return false;
      const counter = about.counter + 1;
      // One that is there from a yes before is replaced, if it may be.
      const joins = { copy, ...about.joins, device };
      s.put(stored({ ...about, joins, counter }), aboutName(set));
      return true;
    },
  );
  if (isStored) changed();
  return isStored;
}

// ---- What the screens are told ----

/** What the news go by (core/sync/news.ts). */
export const openNews = (set: string, account: string): Promise<Kept> =>
  transaction(
    "readonly",
    (s) =>
      [aboutName(set), restName(set), joinedName(set), laterName(set), OFF].map(
        (name) => s.get(name),
      ),
    (values) => readKept(account, values),
  );
/** Changes one record, if `next` gives another one; null deletes it. Whether it
 *  did. The notes that a round goes by stay as they are. */
async function changeTold(
  name: string,
  next: (value: unknown) => object | null | undefined,
) {
  const isStored = await transaction(
    "readwrite",
    (s) => [s.get(name)],
    ([value], s) => {
      const record = next(value);
      if (record) s.put(record, name);
      else if (record === null) s.delete(name);
      return record !== undefined;
    },
  );
  if (isStored) changed();
  return isStored;
}
/** The writer answers the question another time. False if it is over, as sync
 *  was switched off or its notes are gone. */
export async function putOff(set: string, later: Later) {
  const isStored = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(set))],
    ([value], s) => {
      const about = readAbout(value);
      if (typeof about === "string" || !about.on) return false;
      s.put(stored(later), laterName(set));
      return true;
    },
  );
  if (isStored) changed();
  return isStored;
}
export const forgetLater = (set: string) =>
  changeTold(laterName(set), (value) => (value ? null : undefined));
/** The writer has read what came in after joining. */
export const closeJoined = (set: string) =>
  changeTold(joinedName(set), (value) =>
    (value as Joined | undefined)?.done ? null : undefined,
  );
/** The writer knows that sync is off, and leaves it. */
export const leaveOff = (account: string) =>
  changeTold(OFF, (value) => {
    const all = offIn(value);
    if (all.get(account) !== "new") return undefined;
    return stored({ accounts: all.set(account, "told") });
  });
function putOffs(s: IDBObjectStore, accounts: Map<string, Off>) {
  if (accounts.size) s.put(stored({ accounts }), OFF);
  else s.delete(OFF);
}

/** Stores what became of `from`, all of it or nothing, and gives the notes to
 *  go on with. `changed`: they aren't those of `from` any more, or sending was
 *  switched off. Nothing is stored then, and what follows from them may not be
 *  sent. Throws if it can't be stored: that goes for this too. `joined`:
 *  nothing of `joins` is left to do. */
export async function saveNotes(
  from: Notes,
  next: Pick<Notes, "progress" | "keys"> & Partial<Notes>,
  joined = false,
): Promise<Notes | "changed"> {
  const isNews = !!next.joined?.done && !from.joined?.done;
  const about: About = {
    ...from.about,
    started: true,
    counter: from.about.counter + 1,
  };
  if (joined) delete about.joins;
  const to = { ...from, ...next, about };
  // Notes that were never stored have nothing to leave out.
  const changes = changesOf(from.about.started ? from : null, to);
  const result = await transaction(
    "readwrite",
    (s) => [s.get(aboutName(from.set))],
    ([now], s): Notes | "changed" => {
      if (!goesOn(from, readAbout(now))) return "changed";
      for (const [name, record] of changes)
        if (record) s.put(record, name);
        else s.delete(name);
      s.put(stored(about), aboutName(from.set));
      return to;
    },
  );
  // The writer is told, in all tabs.
  if (isNews && result !== "changed") changed();
  return result;
}

/** For deleting the account on this device: all its notes go. What another tab
 *  is in the middle of can't bring them back. `keys`: those that are kept here,
 *  as they say whose a set is where its notes can't be read. If nothing says
 *  that, they go too: no words may stay behind that the writer deleted. Only
 *  which versions stay whole is kept (`SPARED`), without anything of the
 *  account. */
export const forgetNotes = (
  account: string,
  keys: ReadonlyMap<string, { account: string }>,
) =>
  forgetSets(
    (set, owner) => (owner ?? keys.get(set)?.account ?? account) === account,
    account,
  );
/** Before a restore: an older text would be sent as if it had just been
 *  written, and take the place of a newer one everywhere. Without notes nothing
 *  is sent or taken in, by any tab, until the writer switches sync on again,
 *  and then nothing here counts as in common with the server. Also those of
 *  other accounts, and those this Faden can't read: whoever signs in again
 *  would go on from them. Where sync was on, it is kept why it is off: it doesn't
 *  go on by itself then. */
export const forgetSync = () => forgetSets(() => true);

/** Whether there are notes of any set. */
export const hasSets = () =>
  transaction(
    "readonly",
    (s) => [s.getAllKeys()],
    ([names]) => setsIn(names).length > 0,
  );

/** `deleted`: the account that is deleted; without one it is a restore. */
async function forgetSets(
  goes: (set: string, owner?: string) => boolean,
  deleted?: string,
) {
  await transaction(
    "readwrite",
    (s) => [s.getAllKeys(), s.get(SPARED), s.get(OFF)],
    ([names, spared, was], s) => {
      const gone: Progress[] = [];
      const off = offIn(was);
      if (deleted && off.delete(deleted)) putOffs(s, off);
      for (const set of setsIn(names)) {
        const [about, rest] = [s.get(aboutName(set)), s.get(restName(set))];
        rest.onsuccess = () => {
          if (!goes(set, ownerIn(about.result))) return;
          gone.push(sparesIn(rest.result));
          s.delete(allOf(set));
          // If the writer had switched it off, that stands there already.
          const owner = ownerIn(about.result);
          if (!deleted && owner && !off.has(owner))
            putOffs(s, off.set(owner, "new"));
          // The writing stays, and with it the versions they spared.
          const still = stillSpared(spared, gone, Date.now());
          if (still) s.put(still, SPARED);
          else s.delete(SPARED);
        };
      }
    },
  );
  changed();
}

/** Once something was sent with a new set of keys: the notes of the account's
 *  earlier sets go, except those with words that the writing hasn't
 *  (`isSpare`), and those this Faden can't read. Which set is in use is looked
 *  up here: a tab that still has the old keys must not take the new ones'
 *  notes away. `docs`: the writing as it is stored. */
export async function forgetEarlier(docs: readonly WritingDoc[]) {
  const kept = await readStore();
  const now = typeof kept === "object" ? forSync(kept) : null;
  if (now?.is !== "ok") return;
  await transaction(
    "readwrite",
    (s) => [s.getAllKeys(), s.get(aboutName(now.set))],
    ([names, value], s) => {
      const about = readAbout(value);
      if (typeof about === "string" || !about.started) return;
      for (const set of setsIn(names)) {
        if (set === now.set) continue;
        const values = s.getAll(allOf(set));
        values.onsuccess = () => {
          const own = names.filter((name: string) => setsIn([name])[0] === set);
          const old = readNotes(
            set,
            new Map(
              own.map((name: string, i: number) => [name, values.result[i]]),
            ),
          );
          if (
            typeof old === "object" &&
            old.about.account === now.account &&
            isSpare(old, docs)
          )
            s.delete(allOf(set));
        };
      }
    },
  );
}

/** What the notes of each set here say of versions that stay whole, also those
 *  that can't be read otherwise. The texts in them are not loaded. */
const allSpares = () =>
  transaction(
    "readonly",
    (s) => [s.getAllKeys()],
    ([names], s) => {
      const found: { owner?: string; progress: Progress }[] = [];
      const before = s.get(SPARED);
      before.onsuccess = () =>
        found.push({ progress: sparesIn(before.result) });
      for (const set of setsIn(names)) {
        const [about, rest] = [s.get(aboutName(set)), s.get(restName(set))];
        rest.onsuccess = () =>
          found.push({
            owner: ownerIn(about.result),
            progress: sparesIn(rest.result),
          });
      }
      return found;
    },
  );
/** `namedThere`, by the notes of every set. */
const allNamed = () =>
  transaction(
    "readonly",
    (s) => [s.getAllKeys()],
    ([names]: string[][], s) => {
      const ids: string[] = [];
      for (const set of setsIn(names))
        for (const kind of ["prints", "version"]) {
          const from = `${set}.${kind}.`;
          const own = names.filter((name) => name.startsWith(from));
          const all = s.getAll(IDBKeyRange.bound(from, `${set}.${kind}/`));
          all.onsuccess = () =>
            own.forEach((name, i) => ids.push(...namedIn(name, all.result[i])));
        }
      return ids;
    },
  );
/** The ids of the versions that stay whole (`sparedVersions`, `namedThere`), by
 *  the notes of every set: once nobody is signed in, nothing says which was in
 *  use. `days`: how long this device keeps automatic versions. */
export const sparedHere = async (now: number, days: number) => [
  ...(await allSpares()).flatMap(({ progress }) =>
    sparedVersions(progress, now, days),
  ),
  ...(await allNamed()),
];
/** All cleared names that the notes of an account's sets have. Of two times
 *  the later one counts. */
export async function clearedBefore(account: string) {
  const all = (await allSpares())
    .filter(({ owner }) => owner === account)
    .flatMap(({ progress }) => clearedNames(progress))
    .sort(byTime);
  return new Map(all);
}

/** Deletes the texts of what was sent and isn't answered, of every set, for a
 *  save of the writing that has no room. Everything else about them stays, and
 *  the counter too: whoever goes on from the notes only knows more. Whether
 *  there were any. */
export async function freeTexts(): Promise<boolean> {
  const free = () =>
    transaction(
      "readwrite",
      (s) => [s.getAllKeys()],
      ([names]: string[][], s) => {
        const texts = names.filter(isSpareText);
        for (const name of texts) s.delete(name);
        return texts.length > 0;
      },
    );
  // On a full disk Firefox may refuse this too, and then take it.
  return free().catch(free);
}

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
