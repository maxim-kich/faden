// One round: what other devices sent is taken in (taking.ts), then what the
// server lacks is sent. The rules are in src/sync/, what a round goes by in
// core/sync/sending.ts; here is the order in which things are read, stored and
// sent. Sending only reads the writing: it writes nothing but its own notes,
// and each before what relies on it is sent. Stopping anywhere is harmless: the
// next round finds out what arrived.
//
// Files, folders, named versions and deletions go. The settings don't yet.
import {
  doneTraces,
  leftOut,
  notesAfterRestore,
  ownOf,
  isDeletedSince,
  unsureDeleted,
  withCleared,
  withDeletions,
} from "../../core/sync/sending";
import type { End, InTrash, Join, LeftOut } from "../../core/sync/sending";
import type { Page } from "../../core/sync/answers";
import { allJoined, settleJoined } from "../../core/sync/joined";
import { newItemKey, openUnit, serverId } from "../../core/sync/items";
import { isAgreed, namedThere, type Notes } from "../../core/sync/notes";
import { KeysError } from "../../keys/index";
import {
  fileKey,
  filed,
  readVersionKey,
  noteDeletion,
  settle,
  versionKey,
  type Progress,
} from "../../sync/progress";
import {
  accepted,
  isUntouched,
  planSends,
  unitKey,
  type Outgoing,
} from "../../sync/round";
import { versionFingerprint } from "../../sync/files";
import type { Revision, Workspace, WritingDoc } from "../../types";
import { connection, type Connection } from "../account/connection";
import { endOf, whyNot } from "./ends";
import {
  noRoom,
  nothingTaken,
  takeIn,
  takenAgain,
  type Taken,
  type Taking,
} from "./taking";
import {
  clearedBefore,
  openAbout,
  openNotes,
  roomForFiles,
  saveNotes,
} from "./notes";
import {
  askChanges,
  fetchItem,
  NAMES,
  nameVersions,
  saveUnit,
} from "./requests";

/** Held by the tab that sends, for one round. */
const LOCK = "faden-sync";
/** Runs `run` while no tab sends, or gives null at once. */
export const alone = async <T>(run: () => Promise<T>): Promise<T | null> =>
  navigator.locks.request(LOCK, { ifAvailable: true }, (lock) =>
    lock ? run() : null,
  );
/** True once no tab sends any more, whoever asked before had its turn. */
export const nobodySends = (signal: AbortSignal): Promise<boolean> =>
  navigator.locks.request(LOCK, { signal }, () => true);
/** How many files are sent at the same time. */
const AT_ONCE = 4;
/** For how many ms the page's own thread is kept at once. */
const AT_A_TIME = 10;
/** Behind the end of every list of changes: asks only whether the server
 *  answers. */
const NOTHING_NEW = Number.MAX_SAFE_INTEGER;

/** What a round reads on this device. */
export type Here = {
  /** Whether another tab saved writing that this one doesn't have. */
  isBehind(): Promise<boolean>;
  /** The writing as it was last saved. */
  stored(): Workspace | null;
  /** Everything in Trash, and the traces of what was deleted for good. */
  trash(): Promise<readonly InTrash[]>;
  forgetTrace(trace: string): Promise<void>;
  /** These versions stay whole from now on, by their ids. */
  spare(ids: readonly string[]): void;
  /** The name of this device. */
  device: string;
  newId(): string;
  now(): number;
  /** What taking in needs. Without it a round only sends, and stops if another
   *  device did. */
  taking?: Taking;
  /** This round only takes in: what is written here goes with a later one. */
  holds?: boolean;
};
/** A sign-in and the keys it has. */
export type Sender = Pick<Connection, "set" | "device">;
/** What a tab remembers from one round to the next. */
export type Memory = {
  /** Whose writing the last round was about. */
  by?: Sender;
  left: LeftOut;
  /** The fingerprints of versions, which take long to work out. */
  prints: WeakMap<Revision, string>;
  notes?: Notes;
  /** The last round had no answer: what it sent may have arrived. */
  unanswered?: boolean;
  taken: Taken;
  /** The server's number that all of this goes by. */
  restored?: number;
  /** A higher one that the server said since: it was put back. */
  putBack?: number;
};
export const begin = (): Memory => ({
  left: leftOut(),
  prints: new WeakMap(),
  taken: nothingTaken(),
});

/** Ends the round. */
class Over {
  constructor(readonly end: End) {}
}
const over = (end: End): never => {
  throw new Over(end);
};

/** Sends once. Never throws because of the server, the network or what is
 *  stored. */
export async function sendRound(here: Here, memory: Memory): Promise<End> {
  const got = await connection();
  if (got.is !== "ok") return got;
  const by = got.connection;
  memory.by = { set: by.set, device: by.device };
  try {
    // Two that send at once would each take the other for another device.
    const end = await alone(() =>
      round(by, here, memory).catch((error): End => {
        if (error instanceof Over) return error.end;
        throw error;
      }),
    );
    if (end?.is !== "restored" || !here.taking)
      return end ?? { is: "elsewhere" };
    // By no lower number can anything be told from what was before.
    if (end.restored <= (memory.restored ?? 0)) return end;
    memory.putBack = end.restored;
    return { is: "again" };
  } finally {
    by.end();
  }
}
/** Goes by the server's number `restored` from now on. What the tab knows of the
 *  server from before another one doesn't hold. */
function goBy(memory: Memory, restored: number) {
  if (memory.restored !== undefined && memory.restored !== restored) {
    memory.left = leftOut();
    memory.taken = takenAgain(memory.taken);
  }
  memory.restored = restored;
}

/** The notes as they are stored, read again only if they changed. */
async function notesNow({ set, account }: Connection, before?: Notes) {
  const about = await openAbout(set);
  if (about === "nothing") return over({ is: "off" });
  if (typeof about === "string") return over({ is: about });
  if (about.account !== account) return over({ is: "damaged" });
  if (!about.on) return over({ is: "off" });
  if (before?.set === set && before.about.counter === about.counter)
    return before;
  const notes = await openNotes(set);
  if (notes === "nothing") return over({ is: "changed" });
  return typeof notes === "string" ? over({ is: notes }) : notes;
}

/** Works out what the versions here are, a few at a time: they are most of the
 *  writing, and typing goes on meanwhile. The plan then leaves out those that
 *  the server has as they are here. */
async function lookAtVersions(
  writing: Workspace | null,
  { versions }: Progress,
  prints: Memory["prints"],
) {
  let since = performance.now();
  for (const doc of writing?.docs ?? [])
    for (const revision of doc.revisions ?? []) {
      const print = versions.get(versionKey(doc.id, revision.id))?.print;
      if (!print || prints.has(revision)) continue;
      prints.set(revision, versionFingerprint(revision));
      if (performance.now() - since < AT_A_TIME) continue;
      await new Promise((resolve) => setTimeout(resolve));
      since = performance.now();
    }
}

/** The question to the writer; null if the account has neither files nor
 *  folders. The folder list alone says which files it has: it is sent last.
 *  `page`: the first of what the server lists. */
async function askToJoin(
  by: Connection,
  { restored, changes, more }: Page,
  docs: readonly WritingDoc[],
): Promise<End | null> {
  const here = docs.filter((doc) => !isUntouched(doc));
  const question: Join = { is: "join", here: here.length };
  const list = { kind: "list", folders: [], places: [], sends: [] } as const;
  const id = await serverId(by.key, list as unknown as Outgoing["unit"]);
  const got = await fetchItem(by, id, restored);
  if (got.is === "gone" || got.is === "lost") return question;
  if (got.is !== "ok") return endOf(got);
  try {
    const unit = await openUnit(by.key, id, got);
    if (unit.kind !== "list") return question;
    // Another device may have sent files since, and not the list yet.
    const isMore =
      more || changes.some((c) => c.state === "there" && c.id !== id);
    // The one without a name is the top level.
    const hasFolder = unit.folders.some(({ name }) => name);
    if (!isMore && !unit.places.length && !hasFolder) return null;
    const there = new Set(unit.places.map(([file]) => file));
    const same = here.filter((doc) => there.has(doc.id)).length;
    return { ...question, there: there.size, same };
  } catch (error) {
    const is = whyNot(error);
    return is === "damaged" ? question : { is };
  }
}

async function round(by: Connection, here: Here, memory: Memory): Promise<End> {
  let notes = await notesNow(by, memory.notes).catch((error) =>
    error instanceof Over ? over(error.end) : over({ is: "not-kept" }),
  );
  memory.notes = notes;
  const { taking } = here;
  const { joins } = notes.about;
  // What came in may be on the page and not stored yet: until it is, nothing
  // can tell what becomes of it, or of the writer's yes.
  const isOpen =
    !!taking && !!(joins || notes.progress.expecting || memory.putBack);
  if (isOpen && !(await taking.quiet())) return { is: "busy" };
  await lookAtVersions(here.stored(), notes.progress, memory.prints);
  if (isOpen && taking.isUnsaved()) return { is: "busy" };
  /** Whether the batch that `p` expects is stored. If nobody can tell, now or
   *  of the next one, the round is over. */
  const hasCome = async ({ expecting }: Progress) => {
    const has = await taking
      ?.hasBatch(by.set, expecting?.batch)
      .catch(() => over({ is: "behind" }));
    return typeof has === "string" ? over({ is: has }) : !!has;
  };
  // First this: what another tab stores after it is newer writing.
  const isStored = await hasCome(notes.progress);
  if (await here.isBehind().catch(() => true)) return { is: "behind" };
  let writing = here.stored();
  if (!writing) return { is: "behind" };
  let { docs } = writing;
  let p = settle(notes.progress, docs, isStored);
  let joined = settleJoined(notes.joined, isStored);
  const keys = new Map(notes.keys);

  /** Stores `next`, one after the other. */
  let storing: Promise<void> = Promise.resolve();
  /** Nothing is left to do of the writer's yes. */
  let isJoined = false;
  const store = (
    next: (p: Progress) => Progress,
    also: Partial<Pick<Notes, "keys" | "unread" | "joined">> = {},
  ) => {
    storing = storing.then(async () => {
      const progress = next(p);
      for (const [id, key] of also.keys ?? []) keys.set(id, key);
      const now = "joined" in also ? also.joined : joined;
      const to = {
        progress,
        joined: now,
        unread: also.unread ?? notes.unread,
        keys: new Map(keys),
      };
      const saved = await saveNotes(notes, to, isJoined).catch((error) =>
        over({
          is: error?.name === "QuotaExceededError" ? "no-room" : "not-kept",
        }),
      );
      if (saved === "changed") return over({ is: "changed" });
      memory.notes = notes = saved;
      p = progress;
      joined = now;
    });
    return storing;
  };

  // ---- What became of the writer's yes? ----

  const agree = (copy: string) => {
    const joins = { copy, device: by.device };
    notes = { ...notes, about: { ...notes.about, joins } };
  };
  let isOver = false;
  const copies = taking?.copies;
  if (joins && copies) {
    isOver = !isAgreed(notes.about, by.device);
    // Something came in just before the last round was stopped.
    if (isStored) {
      await copies.count(joins.copy);
      isJoined = true;
      isOver = false;
    } else if (isOver) await copies.drop(joins.copy);
  }
  // Asked once, and then it is noted.
  if (notes.progress.expecting) await store((p) => p);

  const isEmpty = docs.every(isUntouched) && !writing.folders.length;

  // ---- Was the server put back? ----

  // Another tab may have heard of it first. What never was on the server needs
  // nothing.
  const { putBack } = memory;
  if (putBack && notes.about.started && putBack > p.restored) {
    // What is in there would come back with an older text.
    const trash = await here.trash().catch(() => null);
    if (!trash) return { is: "busy" };
    // All of it is joined anew, with a copy from before. Nobody is asked: it was
    // joined once. But for a yes that was over before it came to that. Without
    // writing here there is nothing to join.
    if (!isOver && (notes.about.joins || !isEmpty)) {
      const { joins = { copy: copies!.newId(), device: by.device } } =
        notes.about;
      const about = {
        ...notes.about,
        joins: { ...joins, again: true as const },
      };
      notes = { ...notes, about };
      isJoined = false;
    }
    const at = new Date(here.now()).toISOString();
    await store((p) => notesAfterRestore(p, docs, trash, putBack, at));
  }
  delete memory.putBack;
  goBy(memory, p.restored);

  // ---- Is anybody there? ----

  if (!notes.about.started || isOver) {
    // What was there before came from somewhere else, and is joined with what is
    // here only if the writer agrees. Nothing at all is stored before that.
    const { started } = notes.about;
    const page = await askChanges(by, 0, started ? p.restored : null);
    if (page.is !== "ok") return endOf(page);
    const isNew = !page.changes.length && !page.more;
    if (!isNew && !here.taking) return { is: "not-empty" };
    if (!isNew && !isEmpty && (!joins || isOver)) {
      const question = await askToJoin(by, page, docs);
      if (question) return question;
      // A copy of the writing from before is made all the same.
      agree(joins?.copy ?? copies!.newId());
    }
    isJoined = isNew || isEmpty;
    if (isJoined && joins && !isOver) await copies?.drop(joins.copy);
    // The first notes of new keys go on sparing what the earlier ones did.
    const cleared = await clearedBefore(by.account).catch(() => p.cleared);
    p = { ...p, restored: page.restored, cleared };
    goBy(memory, p.restored);
  } else if (memory.unanswered) {
    // Each plan may note another send of a file that was changed: none is made
    // while nobody answers.
    const page = await askChanges(by, NOTHING_NEW, p.restored);
    if (page.is !== "ok") return endOf(page);
  }
  memory.unanswered = false;

  const { left } = memory;
  left.look(docs, here.now());

  // ---- What the server has already ----

  let went = 0;
  let unread = 0;
  /** What didn't go or come though the server is there. The rest goes on. */
  const failed: string[] = [];
  /** After no answer for one item: whether there is one for anything. */
  const isAnswering = async () => {
    const page = await askChanges(by, NOTHING_NEW, p.restored);
    return page.is === "ok";
  };

  /** Fetches what the server has for `out`, and notes it if it came from here.
   *  Else another device sent it: without taking in, the round is over.
   *  `lost`: the number of a version whose text the server lost; `failed`: not
   *  now; `unreadable`: what is there can't be opened, so it is left alone. */
  async function takeOwn(
    out: Outgoing["unit"],
    { least = 0, size }: { least?: number; size?: number } = {},
  ): Promise<
    | { is: "taken" | "gone" | "failed" | "unreadable" | "theirs" }
    | { is: "lost"; version: number }
  > {
    const id = await serverId(by.key, out);
    const got = await fetchItem(by, id, p.restored, size);
    if (got.is === "gone" || got.is === "lost") return got;
    if (got.is === "not-available") return { is: "failed" };
    if (got.is === "no-answer" && (await isAnswering()))
      return { is: "failed" };
    if (got.is !== "ok") return over(endOf(got));
    if (got.version < least) return over({ is: "damaged" });
    const unit = await openUnit(by.key, id, got).catch((error) => {
      const is = whyNot(error);
      // If nothing can be read, it isn't the items.
      if (is !== "damaged" || (!went && ++unread >= AT_ONCE)) over({ is });
      return null;
    });
    if (!unit) {
      left.add(unitKey(out), "unreadable");
      return { is: "unreadable" };
    }
    const own = ownOf(p, out, unit);
    if (!own) {
      if (!here.taking) return over({ is: "another-device" });
      // The next round takes it in.
      memory.taken.refused.set(unitKey(out), got.version);
      return { is: "theirs" };
    }
    // The key it was locked with: it opened the item.
    if (got.state !== "emptied") keys.set(id, got.key);
    await store((p) => accepted(p, { unit: own, base: 0 }, got.version));
    return { is: "taken" };
  }

  let trash = await here.trash().catch(() => []);
  const asked = new Set<string>();
  for (const file of unsureDeleted(p, docs, trash)) {
    asked.add(file);
    const key = fileKey(file);
    if (left.has(key, p)) continue;
    const deletion = { sends: [], at: "", device: "" };
    const found = await takeOwn({ kind: "deleted", file, deletion });
    if (found.is === "failed") failed.push(key);
    if (found.is === "theirs" && isDeletedSince(p, file, trash)) {
      const now = new Date(here.now()).toISOString();
      await store((p) => noteDeletion(p, file, now));
    }
  }

  // ---- What came in ----

  const room = (docs: readonly WritingDoc[]) => {
    const texts = docs.flatMap((doc) => [doc, ...(doc.revisions ?? [])]);
    const size = texts.reduce((sum, { markdown }) => sum + markdown.length, 0);
    return roomForFiles(2 * size);
  };
  /** Why not all of it was taken in. Sending goes on. */
  let late: End | null = failed.length ? { is: "not-available" } : null;
  const joining = () => (isJoined ? undefined : notes.about.joins?.copy);
  // A file that was sent and deleted without an answer would come back.
  if (here.taking && !late) {
    const { stored, spare, device, newId, now } = here;
    late = await takeIn(
      {
        by,
        joining,
        joined: () => void (isJoined = true),
        stored,
        trash: here.trash,
        isUnsure: (...now) => unsureDeleted(...now).some((x) => !asked.has(x)),
        spare,
        device,
        newId,
        now,
        store,
        room,
        notes: () => ({ ...notes, progress: p, joined }),
      },
      here.taking,
      memory.taken,
    ).catch((error) => {
      if (!(error instanceof Over) || error.end.is !== "no-room") throw error;
      // The notes of what is sent take less.
      storing = Promise.resolve();
      if (joining()) return { is: "no-room", toJoin: true } as const;
      return noRoom(memory.taken, now());
    });
    if (late && !/^(busy|no-room|not-available)$/.test(late.is)) return late;
    // Until something is joined, all that is here would be sent as if the
    // account had nothing.
    if (late && joining()) return late;
    const isStored = await hasCome(p);
    writing = here.stored();
    if (!writing) return { is: "behind" };
    ({ docs } = writing);
    p = settle(p, docs, isStored);
    joined = settleJoined(joined, isStored);
    // All has come in, and the writer can be told.
    if (!late && joined && !joined.done)
      await store((p) => p, { joined: allJoined(joined) });
    // Something may have been deleted meanwhile.
    trash = await here.trash().catch(() => trash);
  }

  if (here.holds) return left.isFull() ?? late ?? { is: "done" };

  // ---- The plan ----

  const noted = withCleared(
    withDeletions(p, docs, trash),
    docs,
    new Date(here.now()).toISOString(),
  );
  for (const trace of doneTraces(noted, trash))
    void here.forgetTrace(trace).catch(() => {});
  const limit = await room(docs);
  const isThere = new Set<string>();
  for (const doc of docs)
    for (const revision of doc.revisions ?? []) {
      const key = versionKey(doc.id, revision.id);
      const print = noted.versions.get(key)?.print;
      if (!print || !revision.name || noted.sentVersions.has(key)) continue;
      if (memory.prints.get(revision) === print) isThere.add(key);
    }
  const plan = planSends(writing, noted, here.device, here.newId, {
    limit,
    leaveOut: (key) => left.has(key, noted) || isThere.has(key),
  });
  here.spare(namedThere(plan.progress));
  const { sends } = plan;
  if (!sends.length) {
    // Nothing to rely on: the next round works it out again.
    if (plan.more) return { is: "no-room" };
    if (failed.length) return { is: "not-available" };
    return left.isFull() ?? late ?? { is: "done" };
  }
  const ids = new Map<Outgoing, string>();
  try {
    for (const out of sends) {
      const id = await serverId(by.key, out.unit);
      ids.set(out, id);
      if (!keys.has(id)) keys.set(id, await newItemKey(by.key, id));
    }
  } catch (error) {
    return { is: whyNot(error) };
  }
  await store(() => plan.progress);

  // ---- Sending ----

  let end: End | null = null;
  let again = plan.more;

  /** Whether what comes after it, of the same file, may go. */
  async function send(out: Outgoing): Promise<boolean> {
    const { unit } = out;
    const key = unitKey(unit);
    const id = ids.get(out)!;
    const isDeletion = unit.kind === "deleted";
    if (!isDeletion && left.has(key, p)) return true;
    const on = { base: out.base, restored: p.restored, key: keys.get(id)! };
    const versions = isDeletion ? await toldOf(out, id) : [];
    if (!versions) return false;
    for (;;) {
      const said = await saveUnit(by, unit, on, versions);
      switch (said.is) {
        case "ok":
          went++;
          left.went(key);
          await store((p) => accepted(p, out, said.version));
          if (isDeletion && left.hasRoom()) again = true;
          return true;
        case "newer": {
          if (!("version" in said)) return over(endOf(said));
          // Not higher than what it was sent on: the server forgot something.
          if (said.version <= on.base) return over({ is: "damaged" });
          const { version: least, size } = said;
          const found = await takeOwn(unit, { least, size });
          if (found.is === "lost" && found.version > on.base) {
            on.base = found.version;
            continue;
          }
          if (found.is === "unreadable") return true;
          if (found.is === "theirs") {
            again = true;
            // A version before its file: that one isn't replaced yet.
            return false;
          }
          if (found.is !== "taken") return missed(key);
          left.went(key);
          // Sent on it in the next round, if it was changed since.
          again = true;
          return true;
        }
        case "full":
          left.full(key, here.now(), said);
          return true;
        case "too-large":
        case "bad-request":
          left.add(key, said.is === "too-large" ? "too-large" : "refused");
          return true;
        case "not-locked":
          if (said.reason !== "too-large")
            return over({ is: whyNot(new KeysError(said.reason)) });
          left.add(key, "too-large");
          return true;
        case "no-answer":
          if (await isAnswering()) return missed(key);
          memory.unanswered = true;
          return over({ is: "no-answer" });
        case "not-available":
        case "gone":
        case "lost":
          return missed(key);
        default:
          return over(endOf(said));
      }
    }
  }
  /** The server couldn't do it. Once is nothing; if it never takes anything,
   *  it isn't there. */
  function missed(key: string) {
    failed.push(key);
    if (!went && failed.length >= AT_ONCE) over({ is: "not-available" });
    return false;
  }
  /** The ids of the versions to name with a deletion, once the server was told
   *  of those that are too many for it. */
  async function toldOf(out: Outgoing, id: string) {
    const all: [key: string, id: string][] = [];
    for (const key of out.versions ?? []) {
      const [file, version] = readVersionKey(key);
      const deletion = { sends: [], at: "", device: "" };
      const unit = { kind: "cleared", file, version, deletion } as const;
      all.push([key, await serverId(by.key, unit)]);
    }
    while (all.length > NAMES) {
      const some = all.splice(0, NAMES);
      const named = some.map(([, id]) => id);
      const said = await nameVersions(by, id, named, p.restored);
      if (said.is === "not-available") {
        missed(unitKey(out.unit));
        return null;
      }
      if (said.is !== "ok") {
        memory.unanswered = said.is === "no-answer";
        return over(endOf(said));
      }
      const told = some.map(([key]) => key);
      await store((p) => filed(p, told));
    }
    return all.map(([, id]) => id);
  }

  /** Runs one after the other, `lanes` at the same time. What ends the round
   *  lets the others end what they are doing. */
  async function run(all: Outgoing[][], lanes: number) {
    const turns = all.values();
    const lane = async () => {
      for (const outs of turns)
        for (const out of outs) {
          if (end) return;
          if (!(await send(out))) break;
        }
    };
    const stop = (error: unknown) => {
      if (!(error instanceof Over)) throw error;
      end ??= error.end;
    };
    await Promise.all(Array.from({ length: lanes }, () => lane().catch(stop)));
  }
  const files = new Map<string, Outgoing[]>();
  const rest: Outgoing[] = [];
  for (const out of sends) {
    const { unit } = out;
    if (unit.kind !== "file" && unit.kind !== "version") rest.push(out);
    else {
      const [file] = readVersionKey(unitKey(unit));
      files.set(file, [...(files.get(file) ?? []), out]);
    }
  }
  await run([...files.values()], AT_ONCE);
  const isList = ({ unit }: Outgoing) => unit.kind === "list";
  const others = rest.filter((out) => !isList(out));
  await run(
    others.map((out) => [out]),
    1,
  );
  // A folder goes only once the files that were in it have.
  if (!others.some(({ unit }) => failed.includes(unitKey(unit))))
    await run([rest.filter(isList)], 1);

  // Others went, so it isn't the server that is away.
  if (went) for (const key of failed) left.failed(key);
  if (end) return end;
  if (failed.length) return { is: "not-available" };
  // What waits to be taken in would be refused again.
  if (again) return late ?? { is: "again" };
  return left.isFull() ?? late ?? { is: "done" };
}
