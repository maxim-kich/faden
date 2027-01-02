// What a round of sending goes by (platform/sync/round.ts), as plain rules:
// what the writer deleted, what is left out for now, and what the server says
// it has already.
import {
  afterRestore,
  isDeleted,
  noteCleared,
  noteDeletion,
  readVersionKey,
  versionIn,
  versionKey,
  type Progress,
} from "../../sync/progress";
import { isOwnSend, unitKey, type Outgoing, type Unit } from "../../sync/round";
import type { WritingDoc } from "../../types";

/** What the writer is asked before many files go that other devices deleted.
 *  The answer (`answerDeletions`, platform/sync/notes.ts) goes for all of
 *  them, so it needs `upTo`: what is deleted later is another question. And
 *  `restored`, the server's number at that time: once it was put back, its
 *  places stand for something else. */
export type ManyDeleted = {
  is: "many-deleted";
  upTo: number;
  restored: number;
  /** By their ids. `device`: the name of the one it was deleted on, if that can
   *  be read. */
  files: { file: string; device?: string }[];
};
/** What the writer is asked before writing from here is joined with that of the
 *  account: `answerJoin` (platform/sync/notes.ts) says yes. Files that nobody
 *  wrote in don't count. */
export type Join = {
  is: "join";
  here: number;
  /** In the account, and how many of them are here too. Missing while the device
   *  that has them is still sending. */
  there?: number;
  same?: number;
};
/** The account has no room for something new. */
type Full = { is: "full"; used: number; limit: number };
/** How a round ended. */
export type End =
  /** The server has all that is here, but for what can't go (`Left`). */
  | { is: "done" }
  /** There is more to send, or to look at once more: at once. */
  | { is: "again" }
  | { is: "off" }
  /** Another tab is sending. */
  | { is: "elsewhere" }
  /** Another tab saved newer writing that this one hasn't taken over. */
  | { is: "behind" }
  /** The sign-in, the keys or the notes changed: from the beginning. */
  | { is: "changed" }
  | { is: "nobody" | "signed-out" | "unconfirmed" | "needed" }
  /** The account has other keys, or the proof was wrong: `checkKeys`. */
  | { is: "other-keys" }
  | { is: "no-crypto" | "not-kept" }
  | { is: "no-answer" | "not-available" }
  | { is: "wait"; seconds: number }
  | Full
  /** This device has no room for the notes. `toTake`: only what came in finds
   *  none, and sending goes on. `toJoin`: there is none for joining, also for
   *  the copy from before. Nothing was changed or sent. */
  | { is: "no-room"; toTake?: true; toJoin?: true }
  /** The copy of the writing from before can't be made, and not for lack of
   *  room. Nothing was changed or sent. */
  | { is: "no-copy" }
  /** The writing here couldn't be moved to records, and the storage from before
   *  them can't say what became of a batch. Each start tries it again. */
  | { is: "old-storage" }
  /** So many files here were deleted on other devices that the writer has to be
   *  asked first. Nothing is taken in or sent until then. */
  | ManyDeleted
  /** Something came in and has to wait a moment: the writer is in the middle of
   *  something, or Trash can't be read. */
  | { is: "busy" }
  /** Something is from a newer Faden. */
  | { is: "newer" }
  /** Notes, keys or an item can't be read. */
  | { is: "damaged" }
  /** There was something on the server before anything was sent from here, and
   *  this app takes nothing in. */
  | { is: "not-empty" }
  /** The same where it does. Nothing is taken in or sent without an answer. */
  | Join
  | { is: "another-device" }
  /** The server was put back to an older state, and has this number since. A
   *  device that takes in goes on by itself; it ends so only if the number isn't
   *  higher than the one it knew. */
  | { is: "restored"; restored: number };

// ---- What the writer deleted ----

/** What a round has to know of a file in Trash, or that was deleted for good
 *  since: of that only a `trace` is left, by its id. */
export type InTrash = { deletedAt: number } & (
  | { doc: WritingDoc; trace?: undefined }
  | { doc: Pick<WritingDoc, "id" | "updated">; trace: string }
);
/** The entries of files in Trash that aren't in the writing. */
function goneToTrash(docs: readonly WritingDoc[], trash: readonly InTrash[]) {
  const here = new Set(docs.map((doc) => doc.id));
  return trash.filter(({ doc }) => !here.has(doc.id));
}
/** Files that were sent without an answer and deleted since. Whether the
 *  server has them has to be asked before a deletion can be sent: if what it
 *  has isn't from here (`ownOf`), the deletion is noted at once, if there was
 *  one (`isDeletedSince`). Then a file that another device changed comes back
 *  with the last words from here, which are in Trash, and any other stays
 *  deleted. */
export const unsureDeleted = (
  p: Progress,
  docs: readonly WritingDoc[],
  trash: readonly InTrash[],
) => {
  const gone = new Set(goneToTrash(docs, trash).map(({ doc }) => doc.id));
  return [...p.sent.keys()].filter((id) => {
    const noted = p.files.get(id);
    return gone.has(id) && (!noted || isDeleted(noted));
  });
};
/** Whether the writer deleted `file` since it was last sent, without an answer.
 *  An entry with an older text is of an earlier deletion: then the file is only
 *  missing, and comes back whole. */
export function isDeletedSince(
  p: Progress,
  file: string,
  trash: readonly InTrash[],
) {
  const since = Date.parse(p.sent.get(file)?.at(-1)?.updated ?? "");
  return trash.some(
    ({ doc }) => doc.id === file && Date.parse(doc.updated) >= since,
  );
}
/** `p` with the deletions the writer made. One is known by what is in Trash: a
 *  file that is only missing was not deleted by anybody. The entry has to have
 *  the text that is on the server or a later one: else it is of an earlier
 *  deletion. When it was made says nothing, as clocks are put back.
 *
 *  Also one that was deleted, here or elsewhere, and was here again before it
 *  was deleted once more, and the server was sent nothing of that. One
 *  that this device only ever had in Trash looks the same and counts too: if it
 *  comes back from elsewhere, it has the text from Trash as a version. That is
 *  one too many, but else the last words of one that was back would be missing.
 *
 *  `isAnew`: the server was put back, and not all is joined again. Then nothing
 *  is in common with it, and it may have any file in Trash, with an older text.
 *  Of one it doesn't have it is told nothing. */
export function withDeletions(
  p: Progress,
  docs: readonly WritingDoc[],
  trash: readonly InTrash[],
  isAnew = false,
): Progress {
  for (const { doc, deletedAt, trace } of goneToTrash(docs, trash)) {
    const noted = p.files.get(doc.id);
    const common = !isDeleted(noted)
      ? (noted ?? (isAnew && !trace && doc))
      : // If it was sent, the server is asked first (`unsureDeleted`).
        !noted.trashed && !p.sent.has(doc.id) && (noted.was ?? doc);
    if (
      common &&
      !p.deleting.has(doc.id) &&
      Date.parse(doc.updated) >= Date.parse(common.updated)
    )
      p = noteDeletion(p, doc.id, new Date(deletedAt).toISOString());
  }
  return p;
}

/** `p` with the names the writer cleared: of versions that are here without
 *  one, while the server has them with one, or may have. Until this is stored, they stay
 *  whole (`namedThere`), so that none is gone before it is noted. Not of one
 *  that got its name elsewhere while the file was deleted here: this device
 *  asks for it first (`missing`). */
export function withCleared(
  p: Progress,
  docs: readonly WritingDoc[],
  now: string,
): Progress {
  for (const doc of docs)
    for (const { id, name } of doc.revisions ?? []) {
      const key = versionKey(doc.id, id);
      if (name || p.clearing.has(key)) continue;
      const noted = p.versions.get(key);
      if (noted?.named ? noted.print : p.sentVersions.has(key))
        p = noteCleared(p, doc.id, id, now);
    }
  return p;
}

/** The notes to go on with once the server says that it was put back to an
 *  older state (`afterRestore`): first all is noted that only the old ones can
 *  tell. Every file in Trash that the server may have is one the writer
 *  deleted, whatever the notes say of it: one sent without an answer, or
 *  brought back and deleted again in between. Else its older text would come
 *  back in place of the one in Trash. And the names they cleared, so that those
 *  versions stay whole. `p` is settled, and Trash was read. */
export function notesAfterRestore(
  p: Progress,
  docs: readonly WritingDoc[],
  trash: readonly InTrash[],
  restored: number,
  now: string,
): Progress {
  p = withCleared(p, docs, now);
  for (const { doc } of goneToTrash(docs, trash))
    if (p.files.has(doc.id) || p.sent.has(doc.id))
      p = noteDeletion(p, doc.id, now);
  return afterRestore(p, restored, now);
}

/** The traces the server needn't be told of any more. */
export const doneTraces = (p: Progress, trash: readonly InTrash[]) =>
  trash.flatMap(({ doc: { id }, trace }) =>
    !trace || p.deleting.has(id) || p.sent.has(id) ? [] : [trace],
  );

// ---- What the server has already ----

/**
 * What to note for `unit`, which the server has in place of `out`, if it came
 * from here and only its answer got lost; else null.
 *
 * A deletion did if this device deleted the file, and whoever sent it knew no
 * more of the file than is noted here. Also if the writer brought the file
 * back since: it is sent over the deletion.
 */
export function ownOf(p: Progress, out: Outgoing["unit"], unit: Unit) {
  if (unit.kind === "deleted") {
    const noted = p.files.get(unit.file);
    const deletedHere = isDeleted(noted) || p.deleting.has(unit.file);
    const same =
      JSON.stringify(noted?.sends) === JSON.stringify(unit.deletion.sends);
    return deletedHere && same ? unit : null;
  }
  // Long after its file was deleted, the server let go of its text. If the
  // file is back, it is sent anew.
  if (unit.kind === "emptied") {
    if (out.kind !== "version") return null;
    const { file, revision } = out;
    const deletion = { sends: [], at: "", device: "" };
    return { kind: "cleared", file, version: revision.id, deletion } as const;
  }
  // A name that was cleared here, likewise.
  if (unit.kind === "cleared") {
    const key = unitKey(unit);
    const noted = p.versions.get(key);
    return p.clearing.has(key) || (noted && !noted.print) ? unit : null;
  }
  return isOwnSend(p, unit) ? unit : null;
}

// ---- What is left out ----

const LIST_KEY = unitKey({ kind: "list" } as Outgoing["unit"]);
/** For how long new items wait once the account is full. */
const FULL_LASTS = 10 * 60_000;
/** How often the server may fail with something, while other things go. */
const TRIES = 3;

export type Why = "too-large" | "refused" | "unreadable" | "full";
/** What this tab doesn't send for now, by the keys of the rules. Each only as
 *  long as it is as it was. Nothing of this is stored: after a reload each is
 *  tried once more. */
export function leftOut() {
  type Thing = object | undefined;
  const left = new Map<string, { why: Why; thing: Thing; until: number }>();
  const failed = new Map<string, { thing: Thing; times: number }>();
  let fullUntil = 0;
  let space: Full | null = null;
  let docs: readonly WritingDoc[] = [];
  const thingOf = (key: string): Thing => {
    const [file, version] = readVersionKey(key);
    return version ? versionIn(docs, key) : docs.find((doc) => doc.id === file);
  };
  /** Also once the clock was put back: nothing waits longer than it was to. */
  const isOver = (until: number, at: number) =>
    at >= until || (until < Infinity && until - at > FULL_LASTS);
  return {
    /** The writing as it is now, and the time. */
    look(now: readonly WritingDoc[], at: number) {
      docs = now;
      for (const [key, { thing, until }] of left)
        if (thingOf(key) !== thing || isOver(until, at)) left.delete(key);
      for (const [key, { thing }] of failed)
        if (thingOf(key) !== thing) failed.delete(key);
      if (isOver(fullUntil, at)) fullUntil = 0;
    },
    add(key: string, why: Exclude<Why, "full">) {
      left.set(key, { why, thing: thingOf(key), until: Infinity });
    },
    /** The account has no room for this one. What is new there waits. */
    full(key: string, at: number, said: Full) {
      space = said;
      fullUntil = at + FULL_LASTS;
      left.set(key, { why: "full", thing: thingOf(key), until: fullUntil });
    },
    /** Something was deleted there. Whether anything waited for that. */
    hasRoom() {
      const waited = fullUntil > 0;
      fullUntil = 0;
      for (const [key, { why }] of left) if (why === "full") left.delete(key);
      return waited;
    },
    /** While what is new waits: then the server doesn't have all yet. */
    isFull: () => (fullUntil > 0 ? space : null),
    /** The server failed with this one, though it took others. */
    failed(key: string) {
      const thing = thingOf(key);
      const times = (failed.get(key)?.times ?? 0) + 1;
      failed.set(key, { thing, times });
      if (times >= TRIES) this.add(key, "refused");
    },
    /** The server took it, or has it. */
    went(key: string) {
      left.delete(key);
      failed.delete(key);
    },
    has(key: string, p: Progress) {
      const [file, version] = readVersionKey(key);
      // The folder list may always go: it takes hardly any room.
      const isNew =
        key !== LIST_KEY &&
        (version ? !p.versions.has(key) : !p.files.has(file));
      return left.has(key) || (fullUntil > 0 && isNew);
    },
    /** To be shown. */
    all: (): ReadonlyMap<string, Why> =>
      new Map([...left].map(([key, { why }]) => [key, why])),
  };
}
export type LeftOut = ReturnType<typeof leftOut>;
