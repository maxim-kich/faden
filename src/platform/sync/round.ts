// One round of sending what the server lacks. The rules are in src/sync/, what
// a round goes by in core/sync/sending.ts; here is the order in which things
// are read, stored and sent. A round only reads the writing: it writes nothing
// but its own notes, and each before what relies on it is sent. Stopping
// anywhere is harmless: the next round finds out what arrived.
//
// Files, folders, named versions and deletions go. The settings don't yet.
import {
  doneTraces,
  leftOut,
  ownOf,
  unsureDeleted,
  withCleared,
  withDeletions,
} from "../../core/sync/sending";
import type { End, InTrash, LeftOut } from "../../core/sync/sending";
import { newItemKey, openUnit, serverId } from "../../core/sync/items";
import type { Refusal } from "../../core/sync/answers";
import { namedThere, type Notes } from "../../core/sync/notes";
import { KeysError } from "../../keys/index";
import {
  fileKey,
  filed,
  readVersionKey,
  settle,
  versionKey,
  type Progress,
} from "../../sync/progress";
import { accepted, planSends, unitKey, type Outgoing } from "../../sync/round";
import { versionFingerprint } from "../../sync/files";
import type { Revision, Workspace } from "../../types";
import {
  connection,
  type Connection,
  type Unsaid,
} from "../account/connection";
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
};
/** What a tab remembers from one round to the next. */
export type Memory = {
  left: LeftOut;
  /** The fingerprints of versions, which take long to work out. */
  prints: WeakMap<Revision, string>;
  notes?: Notes;
  /** The last round had no answer: what it sent may have arrived. */
  unanswered?: boolean;
};
export const begin = (): Memory => ({ left: leftOut(), prints: new WeakMap() });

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
  try {
    // Two that send at once would each take the other for another device.
    return (await alone(() => round(by, here, memory))) ?? { is: "elsewhere" };
  } catch (error) {
    if (error instanceof Over) return error.end;
    throw error;
  } finally {
    by.end();
  }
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

/** What an answer means for the round, if nothing was done and it is not about
 *  one item. */
function endOf(said: Refusal | Unsaid): End {
  switch (said.is) {
    case "too-many":
      return { is: "wait", seconds: 60 };
    case "later":
    case "today":
      return { is: "wait", seconds: said.seconds };
    case "full":
      return said;
    case "restored":
      return { is: "restored" };
    case "newer":
      // Of what is kept here: written by a newer Faden.
      return { is: "newer" };
    case "gone":
    case "lost":
    case "too-large":
    case "bad-request":
      return { is: "not-available" };
    default:
      return { is: said.is };
  }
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

async function round(by: Connection, here: Here, memory: Memory): Promise<End> {
  const { left } = memory;
  let notes = await notesNow(by, memory.notes).catch((error) =>
    error instanceof Over ? over(error.end) : over({ is: "not-kept" }),
  );
  await lookAtVersions(here.stored(), notes.progress, memory.prints);
  if (await here.isBehind().catch(() => true)) return { is: "behind" };
  const writing = here.stored();
  if (!writing) return { is: "behind" };
  const { docs } = writing;
  left.look(docs, here.now());
  let p = settle(notes.progress, docs);
  const keys = new Map(notes.keys);

  /** Stores `next`, one after the other. */
  let storing: Promise<void> = Promise.resolve();
  const store = (next: (p: Progress) => Progress) => {
    storing = storing.then(async () => {
      const progress = next(p);
      const saved = await saveNotes(notes, {
        progress,
        keys: new Map(keys),
      }).catch((error) =>
        over({
          is: error?.name === "QuotaExceededError" ? "no-room" : "not-kept",
        }),
      );
      if (saved === "changed") return over({ is: "changed" });
      memory.notes = notes = saved;
      p = progress;
    });
    return storing;
  };

  // ---- Is anybody there? ----

  if (!notes.about.started) {
    // What was there before came from somewhere else: this app can't take it in
    // yet. Nothing at all is stored before that is known.
    const page = await askChanges(by, 0, null);
    if (page.is !== "ok") return endOf(page);
    if (page.changes.length || page.more) return { is: "not-empty" };
    // The first notes of new keys go on sparing what the earlier ones did.
    const cleared = await clearedBefore(by.account).catch(() => p.cleared);
    p = { ...p, restored: page.restored, cleared };
  } else if (memory.unanswered) {
    // Each plan may note another send of a file that was changed: none is made
    // while nobody answers.
    const page = await askChanges(by, NOTHING_NEW, p.restored);
    if (page.is !== "ok") return endOf(page);
  }
  memory.unanswered = false;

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
   *  Else the round is over, as another device is sending. `lost`: the number
   *  of a version whose text the server lost; `failed`: not now;
   *  `unreadable`: what is there can't be opened, so it is left alone. */
  async function takeOwn(
    out: Outgoing["unit"],
    { least = 0, size }: { least?: number; size?: number } = {},
  ): Promise<
    | { is: "taken" | "gone" | "failed" | "unreadable" }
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
    if (!own) return over({ is: "another-device" });
    // The key it was locked with: it opened the item.
    if (got.state !== "emptied") keys.set(id, got.key);
    await store((p) => accepted(p, { unit: own, base: 0 }, got.version));
    return { is: "taken" };
  }

  const trash = await here.trash().catch(() => []);
  for (const file of unsureDeleted(p, docs, trash)) {
    const key = fileKey(file);
    if (left.has(key, p)) continue;
    const deletion = { sends: [], at: "", device: "" };
    const found = await takeOwn({ kind: "deleted", file, deletion });
    if (found.is === "failed") failed.push(key);
  }

  // ---- The plan ----

  const noted = withCleared(
    withDeletions(p, docs, trash),
    docs,
    new Date(here.now()).toISOString(),
  );
  for (const trace of doneTraces(noted, trash))
    void here.forgetTrace(trace).catch(() => {});
  const texts = docs.flatMap((doc) => [doc, ...(doc.revisions ?? [])]);
  const size = texts.reduce((sum, { markdown }) => sum + markdown.length, 0);
  const limit = await roomForFiles(2 * size);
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
  const sends = plan.sends.filter(({ unit }) => unit.kind !== "settings");
  if (!sends.length) {
    // Nothing to rely on: the next round works it out again.
    if (plan.more) return { is: "no-room" };
    return failed.length
      ? { is: "not-available" }
      : (left.isFull() ?? { is: "done" });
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
  await store(() => ({ ...plan.progress, sentSettings: p.sentSettings }));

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
  if (again) return { is: "again" };
  return left.isFull() ?? { is: "done" };
}

/** Why something couldn't be locked or opened. */
const whyNot = (error: unknown) => {
  const reason = error instanceof KeysError ? error.reason : "failed";
  if (reason === "newer-format") return "newer" as const;
  if (reason === "not-available" || reason === "failed")
    return "no-crypto" as const;
  return "damaged" as const;
};
