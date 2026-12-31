// One round of sending what the server lacks. The rules are in src/sync/, what
// a round goes by in core/sync/sending.ts; here is the order in which things
// are read, stored and sent. A round only reads the writing: it writes nothing
// but its own notes, and each before what relies on it is sent. Stopping
// anywhere is harmless: the next round finds out what arrived.
//
// Files, folders, named versions and deletions go. The settings don't yet.
//
// Not used by the app yet.
import { ownOf, unsureDeleted, withDeletions } from "../../core/sync/sending";
import type { End, LeftOut } from "../../core/sync/sending";
import { newItemKey, openUnit, serverId } from "../../core/sync/items";
import type { Refusal } from "../../core/sync/answers";
import type { Notes } from "../../core/sync/notes";
import type { TrashEntry } from "../../core/trash";
import { KeysError } from "../../keys/index";
import {
  fileKey,
  filed,
  readVersionKey,
  settle,
  type Progress,
} from "../../sync/progress";
import { accepted, planSends, unitKey, type Outgoing } from "../../sync/round";
import type { Workspace } from "../../types";
import {
  connection,
  type Connection,
  type Unsaid,
} from "../account/connection";
import { openAbout, openNotes, roomForFiles, saveNotes } from "./notes";
import {
  askChanges,
  fetchItem,
  NAMES,
  nameVersions,
  saveUnit,
} from "./requests";

/** Held by the tab that sends, for one round. */
const LOCK = "faden-sync";
/** How many files are sent at the same time. */
const AT_ONCE = 4;
/** Behind the end of every list of changes: asks only whether the server
 *  answers. */
const NOTHING_NEW = Number.MAX_SAFE_INTEGER;

/** What a round reads on this device. */
export type Here = {
  /** Whether another tab saved writing that this one doesn't have. */
  isBehind(): Promise<boolean>;
  /** The writing as it was last saved. */
  stored(): Workspace | null;
  /** Everything in Trash. */
  trash(): Promise<readonly TrashEntry[]>;
  /** The name of this device. */
  device: string;
  newId(): string;
  now(): number;
};
/** What a tab remembers from one round to the next. */
export type Memory = {
  left: LeftOut;
  notes?: Notes;
  /** The last round had no answer: what it sent may have arrived. */
  unanswered?: boolean;
};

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
    return await navigator.locks.request(LOCK, { ifAvailable: true }, (lock) =>
      lock ? round(by, here, memory) : { is: "elsewhere" as const },
    );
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

async function round(by: Connection, here: Here, memory: Memory): Promise<End> {
  const { left } = memory;
  let notes = await notesNow(by, memory.notes).catch((error) =>
    error instanceof Over ? over(error.end) : over({ is: "not-kept" }),
  );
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
    p = { ...p, restored: page.restored };
  } else if (memory.unanswered) {
    // Each plan may note another send of a file that was changed: none is made
    // while nobody answers.
    const page = await askChanges(by, NOTHING_NEW, p.restored);
    if (page.is !== "ok") return endOf(page);
  }
  memory.unanswered = false;

  // ---- What the server has already ----

  /** Fetches what the server has for `out`, in place of version `than`, and
   *  notes it if it came from here. Else the round is over, as another device
   *  is sending. The number of a version whose text the server lost. */
  async function takeOwn(
    out: Outgoing["unit"],
    { least = 0, size }: { least?: number; size?: number } = {},
  ): Promise<{ is: "taken" | "gone" } | { is: "lost"; version: number }> {
    const id = await serverId(by.key, out);
    const got = await fetchItem(by, id, p.restored, size);
    if (got.is === "gone" || got.is === "lost") return got;
    if (got.is !== "ok") return over(endOf(got));
    if (got.version < least) return over({ is: "damaged" });
    const unit = await openUnit(by.key, id, got).catch((error) =>
      over({ is: whyNot(error) }),
    );
    const own = ownOf(p, out, unit);
    if (!own) return over({ is: "another-device" });
    // The key it was locked with: it opened the item.
    if (got.state !== "emptied") keys.set(id, got.key);
    await store((p) => accepted(p, { unit: own, base: 0 }, got.version));
    return { is: "taken" };
  }

  const trash = await here.trash().catch(() => []);
  for (const file of unsureDeleted(p, docs, trash)) {
    const deletion = { sends: [], at: "", device: "" };
    await takeOwn({ kind: "deleted", file, deletion });
  }

  // ---- The plan ----

  const noted = withDeletions(p, docs, trash);
  const texts = docs.flatMap((doc) => [doc, ...(doc.revisions ?? [])]);
  const size = texts.reduce((sum, { markdown }) => sum + markdown.length, 0);
  const limit = await roomForFiles(2 * size);
  const plan = planSends(writing, noted, here.device, here.newId, {
    limit,
    leaveOut: (key) => left.has(key, noted),
  });
  const sends = plan.sends.filter(({ unit }) => unit.kind !== "settings");
  if (!sends.length) {
    // Nothing to rely on: the next round works it out again.
    if (plan.more) return { is: "no-room" };
    return { is: "done" };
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
  let went = 0;
  let space: End | null = null;
  const failed: string[] = [];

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
          if (found.is !== "taken") return missed(key);
          left.went(key);
          // Sent on it in the next round, if it was changed since.
          again = true;
          return true;
        }
        case "full":
          left.full(key, here.now());
          space = said;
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
          memory.unanswered = true;
          missed(key);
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
  return space ?? { is: "done" };
}

/** Why something couldn't be locked or opened. */
const whyNot = (error: unknown) => {
  const reason = error instanceof KeysError ? error.reason : "failed";
  if (reason === "newer-format") return "newer" as const;
  if (reason === "not-available" || reason === "failed")
    return "no-crypto" as const;
  return "damaged" as const;
};
