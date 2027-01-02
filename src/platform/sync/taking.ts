// Takes in what other devices sent, a batch at a time (fetching.ts), by the
// rules (`planBatch`, src/sync/round.ts). Each step is stored before the next,
// and stopping between any two is harmless:
//   1. What another device deleted is copied to Trash.
//   2. The notes say what is expected, beside what was so far.
//   3. The writing is changed on the page and saved by the app's own save, in
//      one step that goes ahead only if nothing was typed meanwhile.
//   4. The notes say that it is in common.
// 3 stores the batch's id too: after a stop, that says whether it was stored
// (`hasBatch`), and `settle` goes by it.
import {
  withCleared,
  withDeletions,
  type End,
  type InTrash,
} from "../../core/sync/sending";
import { nothingJoined, settleJoined, withBatch } from "../../core/sync/joined";
import type { Notes } from "../../core/sync/notes";
import type { NameOf } from "../../sync/files";
import {
  finish,
  settle,
  sparedVersions,
  type Progress,
} from "../../sync/progress";
import { missing, planBatch, type Batch } from "../../sync/round";
import type { Workspace, WritingDoc } from "../../types";
import type { Connection } from "../account/connection";
import { fetching, type Ids } from "./fetching";

/** How a change of the writing went. "stored": it is on the disk. Of all others
 *  the writing on the page is what it was, or the writer's own went on. */
export type Written = "stored" | "busy" | "behind" | "no-room";
/** A deleted file, as Trash keeps it. */
type Copy = Batch["trash"][number];
/** What taking in needs of the app. */
export type Taking = {
  /** Waits until the writer pauses; false if they don't for long. */
  quiet(): Promise<boolean>;
  /** Whether the page has anything that isn't stored. */
  isUnsaved(): boolean;
  /** Whether the batch `id` of the notes of `set` is stored. If not, it never
   *  will be, by any tab: so not to be asked while this page may have it
   *  unsaved. Throws if another tab saved writing that this one doesn't have.
   *  "newer", "damaged" or "old-storage": nobody can say, and nothing may be
   *  taken in; without an `id` only that is asked. */
  hasBatch(
    set: string,
    id?: string,
  ): Promise<boolean | "newer" | "damaged" | "old-storage">;
  /** Puts `after` in the place of `before`, the writing it was worked out
   *  from, and saves it, if nothing was typed meanwhile. All of it is stored or
   *  nothing, and the id of the `batch` with it (src/syncPage.ts). `deleted`:
   *  the files that go to Trash, and the name of the device each was deleted
   *  on. */
  write(
    before: Workspace,
    after: Workspace,
    batch: { set: string; id: string },
    deleted: ReadonlyMap<string, string>,
  ): Promise<Written>;
  trash: {
    /** Done once all are stored; if it fails, none is. Gives the ids that
     *  weren't in Trash before. */
    keep(entries: readonly Copy[]): Promise<readonly string[]>;
    remove(id: string): Promise<void>;
  };
  /** Copies of the whole writing, as a restore keeps them. */
  copies: {
    newId(): string;
    /** Done once it is stored, in place of one with that id. */
    keep(id: string, writing: Workspace): Promise<void>;
    /** It is needed: listed from now on, among the newest few. */
    count(id: string): Promise<unknown>;
    drop(id: string): Promise<unknown>;
  };
  nameOf: NameOf;
  isKept(markdown: string): boolean;
  /** An empty file, for when the last one goes. */
  blank(): WritingDoc;
  /** Which Faden this is. */
  version: string;
};
/** What a tab remembers of it from one round to the next. */
export type Taken = {
  ids: Ids;
  /** What the server refused to replace, by the version it has. */
  refused: Map<string, number>;
  /** The keys of what was asked for and isn't there. */
  none: Set<string>;
  /** Without room, nothing is taken in before then. */
  until: number;
};
export const nothingTaken = (): Taken => ({
  ids: new Map(),
  refused: new Map(),
  none: new Set(),
  until: 0,
});
/** What still holds once the server was put back: its versions and what it has
 *  are others. */
export const takenAgain = ({ ids }: Taken): Taken => ({
  ...nothingTaken(),
  ids,
});
/** For how long it waits then, in ms. */
const NO_ROOM_LASTS = 15 * 60_000;
/** Only what comes in finds no room. */
export const noRoom = (taken: Taken, now: number): End => {
  taken.until = now + NO_ROOM_LASTS;
  return { is: "no-room", toTake: true };
};

const isFull = (error: unknown) =>
  (error as Error | null)?.name === "QuotaExceededError";

type Round = {
  by: Connection;
  /** The writer agreed to join, and nothing here has changed by it yet: the id
   *  for the copy of the writing from before. */
  joining(): string | undefined;
  /** That is over, and the notes say so as they are stored next. */
  joined(): void;
  stored(): Workspace | null;
  trash(): Promise<readonly InTrash[]>;
  /** Whether a file was sent without an answer and deleted since, and the
   *  server wasn't asked about it. */
  isUnsure(
    p: Progress,
    docs: readonly WritingDoc[],
    trash: readonly InTrash[],
  ): boolean;
  spare(ids: readonly string[]): void;
  device: string;
  newId(): string;
  now(): number;
  notes(): Notes;
  /** Stores what becomes of the notes, before anything else is done. */
  store(
    next: (p: Progress) => Progress,
    also?: Partial<Pick<Notes, "keys" | "unread" | "joined">>,
  ): Promise<void>;
  /** How many files may come at once beside this writing; 0 without room. */
  room(docs: readonly WritingDoc[]): Promise<number>;
};

/** Takes in all there is. Null if it did, else why not. */
export async function takeIn(
  round: Round,
  { quiet, write, trash: bin, copies, ...taking }: Taking,
  taken: Taken,
): Promise<End | null> {
  const { nameOf, isKept, blank, version } = taking;
  const { by, stored, spare, device, now, notes, store, joining } = round;
  const full = (): End =>
    joining() ? { is: "no-room", toJoin: true } : noRoom(taken, now());
  // That was before the writer agreed.
  if (joining()) taken.until = 0;
  const left = taken.until - now();
  if (left > 0 && left <= NO_ROOM_LASTS) return { is: "no-room", toTake: true };
  const most = await round.room(stored()?.docs ?? []);
  const from = fetching(by, taken.ids, most || 1);
  /** How often in a row the writer was faster. */
  let missed = 0;
  for (;;) {
    const writing = stored();
    if (!writing) return { is: "behind" };
    const { docs } = writing;
    const trash = await round.trash().catch(() => null);
    // A file that comes back would lack what was written before it was deleted.
    if (!trash) return { is: "busy" };
    // Nor may one come back that is only not known to be on the server.
    if (round.isUnsure(notes().progress, docs, trash)) return { is: "busy" };
    // What the writer deleted here, and the names they cleared, are noted
    // before anything comes.
    // No batch is under way: each ends below, or the round does.
    const settled = settle(notes().progress, docs, false);
    const at = new Date(now()).toISOString();
    const isAnew = !!joining() && !!notes().about.joins?.again;
    const noted = withDeletions(settled, docs, trash, isAnew);
    const p = withCleared(noted, docs, at);
    let got = await from.next(p, docs);
    if (!got) {
      const keys = missing(docs, p, taken.refused);
      const asked = keys.filter((key) => !taken.none.has(key));
      const again = [...(notes().unread ?? [])].flatMap(([id, by]) =>
        by === version ? [] : [id],
      );
      if (!asked.length && !again.length) {
        const copy = joining();
        if (copy) {
          // All of it was here already.
          await copies.drop(copy);
          round.joined();
          await store((p) => p);
        }
        return null;
      }
      const named = await from.named(asked, p, docs, again);
      if (named.is === "arrived") {
        for (const key of named.none) taken.none.add(key);
        // Once is enough, whatever number it comes with.
        for (const key of asked)
          if (named.asked.includes(taken.ids.get(key)!))
            taken.refused.delete(key);
      }
      got = named;
    }
    if (got.is !== "arrived") return got;

    const { incoming, keyOf, asked } = got;
    const unread = new Map(notes().unread);
    const had = unread.size;
    for (const id of asked) unread.delete(id);
    for (const id of got.unread) unread.set(id, version);
    const also = {
      keys: got.keys,
      ...((got.unread.length || unread.size < had) && { unread }),
    };
    if (!incoming.length) {
      await store((p) => p, also);
      continue;
    }
    // What this device sent itself changes nothing on the page.
    const isOwn = incoming.every(({ unit }) => unit.kind === "skipped");
    if (!isOwn && !(await quiet())) return { is: "busy" };
    if (stored() !== writing) {
      if (++missed > 2) return { is: "busy" };
      continue;
    }
    const batch = planBatch({
      batch: round.newId(),
      workspace: writing,
      progress: p,
      incoming,
      keyOf,
      trashed: (file) =>
        trash
          .flatMap((one) => (one.trace === undefined ? [one] : []))
          .filter(({ doc }) => doc.id === file)
          .sort((a, b) => b.deletedAt - a.deletedAt)[0]?.doc,
      device,
      now: new Date(now()).toISOString(),
      nameOf,
      isKept,
      blank,
    });
    const { joined: counted } = notes();
    /** What joining changed here so far. */
    const before =
      counted && !counted.done
        ? counted
        : joining()
          ? nothingJoined()
          : undefined;
    const sum =
      before &&
      withBatch(before.sum, docs, batch.workspace.docs, {
        deleted: incoming.flatMap(({ unit }) =>
          unit.kind === "deleted" ? [unit.file] : [],
        ),
        met: batch.progress.expecting?.clashes.keys() ?? [],
      });
    if (batch.workspace === writing) {
      // Nothing to wait for.
      await store(() => finish(batch.progress, docs), {
        ...also,
        ...(sum && { joined: { sum } }),
      });
      missed = 0;
      continue;
    }
    // Without room for what comes in, the writer's next sentence has none.
    if (!(await round.room(batch.workspace.docs))) return full();
    // Just before the first change, so that it has all that was written: in
    // place of one that was made before anything came in. It goes if nothing
    // changes.
    const copy = joining();
    try {
      if (copy) await copies.keep(copy, writing);
    } catch (error) {
      return isFull(error) ? full() : { is: "no-copy" };
    }
    // Without a copy in Trash nothing goes. While joining none does: what was
    // never in common stays.
    let copied: readonly string[] = [];
    try {
      if (batch.trash.length) copied = await bin.keep(batch.trash);
    } catch (error) {
      return isFull(error) ? full() : { is: "busy" };
    }
    try {
      const next = { batch: batch.progress.expecting!.batch, sum: sum! };
      const joined = before && { sum: before.sum, next };
      await store(() => batch.progress, { ...also, ...(joined && { joined }) });
    } catch (error) {
      if (copy) await copies.drop(copy);
      throw error;
    }
    spare(sparedVersions(batch.progress, now(), 0));
    const gone = new Set(batch.trash.map(({ doc }) => doc.id));
    const deleted = new Map(
      incoming.flatMap(({ unit }) =>
        unit.kind === "deleted" && gone.has(unit.file)
          ? [[unit.file, unit.deletion.device] as const]
          : [],
      ),
    );
    const id = { set: by.set, id: batch.progress.expecting!.batch };
    const how = await write(writing, batch.workspace, id, deleted);
    // It may still be stored: the next round finds out. Until then the copies
    // stay.
    if (how === "behind") return { is: how };
    if (how !== "stored") {
      // The files are still in the writing. Only a round makes copies with
      // these ids, and only one runs at a time, whatever the tab.
      for (const id of copied) await bin.remove(id).catch(() => {});
      if (copy) await copies.drop(copy);
      await store((p) => settle(p, docs, false), {
        joined: settleJoined(notes().joined, false),
      });
      return how === "no-room" ? full() : { is: how };
    }
    if (copy) {
      await copies.count(copy);
      round.joined();
    }
    await store((p) => finish(p, batch.workspace.docs), {
      joined: settleJoined(notes().joined, true),
    });
    missed = 0;
  }
}
