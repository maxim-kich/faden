// What the screens are told of sync (src/syncNews.ts), worked out from how the
// last round ended and from what is stored. Everything that the writer put off
// or still has to be told is stored, so a reload changes nothing of it.
import type { Answered } from "../../sync/progress";
import type { WritingDoc } from "../../types";
import type { Joined } from "./joined";
import { isAgreed, isUndecided, type About, type Unread } from "./notes";
import { leftIn, type Left, type Round } from "./rounds";
import type { End, Join, ManyDeleted, Why } from "./sending";

/** A file as it is named here now. One that is gone since isn't listed. */
export type FileHere = { id: string; title: string; folder: string };
/** What sync waits for, or that it is off. One at a time. */
export type Standing =
  /** `restored`: because a backup was restored. "new": nobody closed the window
   *  that says so yet, in any tab; "told": only the account menu says it. */
  | { is: "off"; restored?: Restored }
  /** Files here and in the account. `there` is missing if it can't be had.
   *  `same`: how many of them are on both sides. `later`: the writer put it
   *  off. */
  | { is: "join"; here: number; there?: number; same?: number; later: boolean }
  /** The writer agreed, and not all has come in yet. */
  | { is: "joining" }
  | { is: "many-deleted"; files: FileHere[]; later: boolean }
  /** No sync until something helps. The writing here is as it was. */
  | {
      is: "stopped";
      why: "no-copy" | "no-room-to-join" | "no-room" | "old-storage";
    }
  /** On, and nothing to ask. */
  | { is: "on" };
/** What came in after joining. Only once all of it has. */
export type JoinedNews = {
  /** Files that weren't here before. */
  came: number;
  /** `was`: the title it had here. */
  renamed: (FileHere & { was: string })[];
  /** Different here and in the account: both texts are in the version
   *  history. */
  differed: FileHere[];
  /** Deleted in the account, still here: back on all devices. */
  back: FileHere[];
};
export type SyncNews = {
  standing: Standing;
  joined?: JoinedNews;
  /** Only while sync is on and doesn't wait for an answer. None until a round
   *  has said something. */
  round?: Round;
  /** What can't go, each file once. All else does. Missing if there is none. */
  left?: (FileHere & Left)[];
};
/** Each is done once it is stored, in all tabs. False: that isn't asked any
 *  more, and the news are what is now. Throws if it can't be stored: then
 *  nothing has changed. */
export type Answers = {
  join(): Promise<boolean>;
  deletions(is: Answered["is"]): Promise<boolean>;
  /** Puts the question off: `later` is true from then on, as long as it is the
   *  same question. */
  later(): Promise<boolean>;
  /** What came in after joining was read: gone for good. */
  closeJoined(): Promise<boolean>;
  /** Sync stays off after a restore: "new" becomes "told". */
  leaveOff(): Promise<boolean>;
  switchOn(): Promise<boolean>;
  switchOff(): Promise<boolean>;
  /** A round starts at once. */
  tryAgain(): void;
};

// ---- As stored ----

export type Restored = "new" | "told";
/** Why sync is off for an account: a restore, or the writer. */
export type Off = Restored | "writer";
/** What the writer put off, and the sign-in that it was asked in. */
export type Later = { question: Join | ManyDeleted; device: string };
/** All that is stored of it here. */
export type Kept = {
  about: About | Unread | "nothing";
  /** How far it has read, and what was answered of many deletions. */
  cursor: number;
  answered?: Answered;
  /** The server's number, as it is known here. */
  restored: number;
  joined?: Joined;
  later?: Later;
  off?: Off;
};

// ---- What is told ----

/** Whether an end says how it stands. After any other, the one before still
 *  does: another tab had its turn, or the server didn't answer. */
export const says = ({ is }: End | { is: "sending" }) =>
  /^(done|full|join|many-deleted|no-copy|no-room|old-storage)$/.test(is);

/** The question that is open, as it was last asked. After a reload that is the
 *  one that was put off, until a round ends. */
export function questionOf(
  { about, cursor, answered, restored, later }: Kept,
  device: string,
  end: End | null,
): Join | ManyDeleted | null {
  if (typeof about === "string" || !about.on) return null;
  const last = end ?? later?.question;
  if (last?.is === "many-deleted") {
    const isOver =
      last.restored !== restored ||
      Math.max(cursor, answered?.upTo ?? 0) >= last.upTo;
    return isOver ? null : last;
  }
  if (last?.is !== "join" || isAgreed(about, device)) return null;
  // That of another sign-in: this one is asked anew.
  if (!end && later?.device !== device) return null;
  return about.started && !about.joins ? null : last;
}
/** Whether the writer put `question` off. Not if more was deleted since. */
function isLater(
  question: Join | ManyDeleted,
  later: Later | undefined,
  device: string,
) {
  const before = later?.question;
  if (question.is === "join")
    return before?.is === "join" && later!.device === device;
  if (before?.is !== "many-deleted") return false;
  const known = new Set(before.files.map(({ file }) => file));
  return question.files.every(({ file }) => known.has(file));
}

/** `end`: the last one of this tab that `says` how it stands. Null until sync
 *  goes on by itself. `round`, `left`: as this tab's rounds have it. */
export function newsOf(
  kept: Kept,
  device: string,
  end: End | null,
  docs: readonly WritingDoc[],
  round: Round | null = null,
  left: ReadonlyMap<string, Why> = new Map(),
): SyncNews | null {
  if (isUndecided(kept)) return null;
  const here = ({ id, title, folder }: WritingDoc) => ({ id, title, folder });
  const filesOf = (ids: Iterable<string>): FileHere[] => {
    const all = new Set(ids);
    return docs.filter(({ id }) => all.has(id)).map(here);
  };
  const standing = (): Standing => {
    const { about, later, off } = kept;
    if (about === "nothing" || (typeof about === "object" && !about.on))
      return { is: "off", ...(off && off !== "writer" && { restored: off }) };
    const question = questionOf(kept, device, end);
    if (question) {
      const put = { later: isLater(question, later, device) };
      if (question.is === "join") return { ...question, ...put };
      const files = filesOf(question.files.map(({ file }) => file));
      // All of them were deleted here too: the next round has no question.
      if (!files.length) return { is: "on" };
      return { is: question.is, files, ...put };
    }
    if (end?.is === "no-copy" || end?.is === "old-storage")
      return { is: "stopped", why: end.is };
    if (end?.is === "no-room")
      return { is: "stopped", why: end.toJoin ? "no-room-to-join" : end.is };
    const isJoining =
      (typeof about === "object" && isAgreed(about, device)) ||
      (kept.joined && !kept.joined.done);
    return { is: isJoining ? "joining" : "on" };
  };
  const now: SyncNews = { standing: standing() };
  if (/^(on|joining|stopped)$/.test(now.standing.is)) {
    if (round) now.round = round;
    const all = leftIn(docs, left);
    if (all.length)
      now.left = all.map(({ doc, ...why }) => ({ ...here(doc), ...why }));
  }
  if (!kept.joined?.done) return now;
  const { came, renamed, differed, back } = kept.joined.sum;
  return {
    ...now,
    joined: {
      came: came.size,
      renamed: filesOf(renamed.keys()).flatMap((file) => {
        const was = renamed.get(file.id)!;
        return was === file.title ? [] : [{ ...file, was }];
      }),
      differed: filesOf(differed),
      back: filesOf(back),
    },
  };
}
