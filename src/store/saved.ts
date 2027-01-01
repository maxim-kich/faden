/**
 * The writing as stored in the browser: one IndexedDB key per record
 * (`records.ts`), the app still saving the whole workspace as one writer.
 *
 * A save converts the workspace to records (`fromV1`), compares each with
 * the record last read or written, and writes only those that changed, in
 * one transaction. The guard is the one the app had before records: a new
 * save id with every save that changes anything, and a tab saves only if
 * the stored id is still the one it last read or wrote. A save that
 * changes nothing writes nothing, so opening the writing never writes.
 * A load reads the format record first; only a format this version knows
 * is read further, and none other is ever written over. It reads every
 * record in one transaction, and opens them only if they are exactly the
 * records the writing they make up is saved as, so damage (a text without
 * its file, a folder in a loop, a record it can't read) is never opened;
 * otherwise it shows the recovery screen, with every record in its
 * download, and writes nothing. A save
 * removes only records the tab read into the writing it shows, or wrote:
 * anything else stored stays. The format record says whose the records
 * are, and is written with them whenever it doesn't say so already.
 *
 * The move: the first load that finds the writing stored as before (one
 * workspace, its history in records of its own) converts it in one
 * transaction: the records, the format record, the workspace kept as it
 * was (`MOVED_KEY`), and at the old key a stub that the builds from
 * before refuse to open or save over (`V1_STUB`). The history records
 * stay as they are. If the move can't be made (no room for both, or
 * writing that can't be opened), nothing is written, the writing stored
 * before stays the writing, and the app saves it as before for the rest of
 * that session; the next load tries the move again.
 *
 * The desktop app keeps the writing stored before outside this store, in
 * its files (`elsewhere`): the first load that finds this store empty
 * reads them and moves them in the same way, in one transaction, and
 * leaves the files as they are. The desktop builds from before never look
 * in this store, so it needs no stub.
 *
 * Version history is in the records: one record per version.
 *
 * What sync takes in is saved a batch at a time, and the save that stores one
 * stores its id as well (`asBatch`, `BATCH_KEY`): nothing else can tell for
 * sure whether a batch was stored before the page was closed.
 */
import {
  DAMAGED,
  HISTORY_PREFIX,
  NEWER_FORMAT_SAVED,
  SAVE_ID_KEY,
  SAVED_ELSEWHERE,
  WORKSPACE_KEY,
  isNewerFormat,
  referencedRefs,
  saveId,
  transaction,
  type Snapshot,
  type StorageBackend,
} from "../historyStorage";
import { uid } from "../id";
import type { Workspace, WritingDoc } from "../types";
import { canonical, fromV1, toV1 } from "./convert";
import {
  FORMAT,
  FORMAT_KEY,
  V1_STUB,
  inScope,
  keys,
  parseKey,
  prefixes,
  readMap,
  type BodyRecord,
  type DayRecord,
  type FormatRecord,
  type Records,
  type Scope,
  type VersionRecord,
} from "./records";

// Named before the rename to Faden and kept on purpose: browsers keep the
// writing from before the move under it. Never rename it;
// tests/kept-names.test.js pins it.
/** Where the workspace stored before the move is kept, as it was. */
export const MOVED_KEY = "margin.workspace.v1.beforeRecords";
/** Every record's key, and the format record's, starts with this. */
export const RECORDS_PREFIX = "faden.";
/** The id of the last batch of sync's that was stored, for each set of keys, as
 *  each has notes of its own. Every version opens the recovery screen for a
 *  record it doesn't know, so this isn't under RECORDS_PREFIX. Who doesn't know
 *  it leaves it alone, and it stays true. */
export const BATCH_KEY = "faden-batch";
const BATCH_FORMAT = 1;
type Batches = { format: number; last: Record<string, string> };
/** Read, or why it can't be. Then it isn't written over, and no batch comes in:
 *  nobody could tell whether it did. */
function batchesIn(value: unknown): Batches["last"] | "newer" | "damaged" {
  if (value === undefined) return {};
  const { format, last } = (value ?? {}) as Partial<Batches>;
  if (typeof format === "number" && format > BATCH_FORMAT) return "newer";
  return format === BATCH_FORMAT &&
    !!last &&
    typeof last === "object" &&
    Object.values(last).every((id) => typeof id === "string")
    ? last
    : "damaged";
}

/** One transaction's access to the store. A throw anywhere in it aborts
 *  the transaction: nothing it wrote stays. */
export type Kv = {
  /** Reads `keys`, and every record under `under`, then calls `then` in
   *  the same transaction. */
  read(
    keys: string[],
    under: string | null,
    then: (values: unknown[], records: [string, unknown][]) => void,
  ): void;
  /** Lists the keys under `under`, then calls `then` likewise. */
  keys(under: string, then: (keys: string[]) => void): void;
  put(key: string, value: unknown): void;
  delete(key: string): void;
};
export type Transact = <T>(
  mode: "readonly" | "readwrite",
  body: (kv: Kv, done: (value: T) => void) => void,
) => Promise<T>;

/** IndexedDB, through the transaction the app already uses. */
export const browserTransact: Transact = (mode, body) =>
  transaction(mode, (s, done, all) =>
    body(
      {
        read: (keys, under, then) => {
          const range =
            under === null ? null : IDBKeyRange.bound(under, `${under}￿`);
          all(
            [
              ...keys.map((k) => s.get(k)),
              ...(range ? [s.getAllKeys(range), s.getAll(range)] : []),
            ],
            (results) => {
              const found = (results[keys.length] ?? []) as IDBValidKey[];
              const values = (results[keys.length + 1] ?? []) as unknown[];
              then(
                results.slice(0, keys.length),
                found.map((k, i) => [String(k), values[i]]),
              );
            },
          );
        },
        keys: (under, then) =>
          all(
            [s.getAllKeys(IDBKeyRange.bound(under, `${under}\uffff`))],
            ([k]) => then((k as IDBValidKey[]).map(String)),
          ),
        put: (key, value) => s.put(value, key),
        delete: (key) => s.delete(key),
      },
      done,
    ),
  );

/** What a format record says: this format, a later one, or nothing this
 *  version can read. Only a later one is "saved by a newer version". */
function formatOf(v: unknown) {
  const f = (v as Partial<FormatRecord> | null)?.format;
  return !Number.isInteger(f) || f! < FORMAT
    ? "damaged"
    : f! > FORMAT
      ? "newer"
      : "ours";
}
/** The version a stub at the old key names, if it is one. */
const stubOf = (v: unknown) => {
  const stub = v as { version?: unknown; movedTo?: unknown } | null;
  return stub?.movedTo === FORMAT_KEY && Number.isInteger(stub.version)
    ? (stub.version as number)
    : null;
};
/** The stub this format leaves at the old key. */
const ourStub = (v: unknown) => stubOf(v) === FORMAT;
/** A stub a later format left: what is stored is that format's, even
 *  with its format record lost. */
const laterStub = (v: unknown) => (stubOf(v) ?? 0) > FORMAT;

const validScope = (v: unknown): v is Scope =>
  !!v &&
  typeof v === "object" &&
  ["workspace", "person", "device"].every(
    (k) => typeof (v as Record<string, unknown>)[k] === "string",
  );

/** What a read found. */
type Found =
  | {
      kind: "records";
      id: unknown;
      /** None if it is missing or can't be read: then the records are a
       *  damaged store of this format. */
      format: FormatRecord | null;
      records: Records;
    }
  | { kind: "newer"; id: unknown; format: number }
  | { kind: "before"; id: unknown }
  | { kind: "none"; id: unknown };

/** What a tab holds of what is stored: whose records (none if the format
 *  record didn't say), the records last read or written, each also as text
 *  to compare with, those it accounted for, the folder ids they give, and
 *  the documents they were last made from. */
type Held = {
  scope: Scope | null;
  records: Records;
  texts: Map<string, string>;
  /** The records a save may remove: those the tab read into the writing it
   *  shows, or wrote. Anything else stored is left as it is. */
  baseline: Set<string>;
  folderIds?: ReadonlyMap<string, string>;
  docs?: Map<string, WritingDoc>;
  /** Each stored file's text revision, as last read or written here. */
  revs: Map<string, string>;
  /** Each file's read: moves on with a restore. */
  reads: Map<string, number>;
  /** Files this tab stored first, from a document without a mark (READ): one
   *  brought back from the trash. Typing while that save was under way copied
   *  it, so such a copy is this tab's too. Until it is read again, or goes. */
  first?: ReadonlySet<string>;
  /** Each day's words of the other writing sessions, as read. */
  others: Map<string, number>;
};
/**
 * On each document object: the read from storage it descends from (copies
 * keep it, as the app copies a document by spreading it; JSON and backups
 * never see it). A file's text is written only from a document of the
 * tab's current read of it: one held from before a restore, or with no
 * mark while its text is stored (but by this tab, see `first`), is refused.
 */
export const READ = Symbol("read");
/** On a document a command changed whose save is the workspace's though it
 *  looks like typing (restoring a version): the command's number, while
 *  that save is still to be written. Copies keep it, as they keep READ. */
const COMMAND = Symbol("command");
const commands = new Set<number>();
let commanded = 0;
/** `d`, changed by a command that saves with the workspace. */
export function workspaceSave<D extends WritingDoc>(d: D): D {
  const n = ++commanded;
  commands.add(n);
  return Object.defineProperty(d, COMMAND, {
    value: n,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}
/** One batch of sync's. `set`: the keys whose notes expect it. */
export type BatchId = { set: string; id: string };
/** On a workspace with a batch in it: which. Copies keep it (`{...w}`), so what
 *  is typed before the batch is stored is stored with it. */
const BATCH = Symbol("batch");
/** Those not stored yet. */
const batches = new Set<BatchId>();
/** `w`, which has `batch` in it. The save that stores it stores all of the
 *  workspace or nothing, and the id with it. */
export function asBatch(w: Workspace, batch: BatchId): Workspace {
  batches.add(batch);
  return { ...w, [BATCH]: batch } as Workspace;
}
/** A stored text record's revision: a new id with every write, so one
 *  never comes back (a file deleted and restored has a new one); "" for a
 *  record written without. */
const revOf = (body: unknown) =>
  body === undefined
    ? undefined
    : typeof (body as { rev?: unknown }).rev === "string"
      ? (body as { rev: string }).rev
      : "";
const readOf = (d: WritingDoc | undefined) =>
  (d as { [READ]?: number } | undefined)?.[READ];
export const mark = <D extends WritingDoc>(d: D, read: number): D =>
  Object.defineProperty(d, READ, {
    value: read,
    enumerable: true,
    configurable: true,
    writable: true,
  });
/** The keys under each of `under`, in one transaction. */
function keysUnder(
  kv: Kv,
  under: string[],
  then: (keys: Set<string>) => void,
  found = new Set<string>(),
) {
  if (!under.length) return then(found);
  kv.keys(under[0], (keys) => {
    for (const k of keys) found.add(k);
    keysUnder(kv, under.slice(1), then, found);
  });
}
/** A document's own records: made from it alone. */
const OWN = new Set(["body", "mine", "file"]);

/** The records the app writes for `w`, keeping the ids and places of what
 *  is held, each with its text. A document, or a version, that is the very
 *  one the held records were made from (the app replaces them, never
 *  changes them in place) has the same records: their text is reused, so a
 *  save costs what changed. */
function recordsOf(
  w: Workspace,
  scope: Scope,
  held: Held | null,
  session: string,
  others: Map<string, number>,
) {
  const options = {
    stored: held ? readMap(held.records) : undefined,
    folderIds: held?.folderIds,
    session,
  };
  const made = fromV1(w, scope, options);
  // A day's words in memory are every session's: this one writes its own.
  for (const [key, value] of [...made.records]) {
    const k = parseKey(key);
    if (k?.kind !== "day") continue;
    const own = (value as DayRecord).words - (others.get(k.ids[0]) ?? 0);
    // Kept when it counts, was written, or is the day's only record.
    if (own || held?.records.has(key) || !others.has(k.ids[0]))
      made.records.set(key, { words: own });
    else made.records.delete(key);
  }
  const docs = new Map(w.docs.map((d) => [d.id, d]));
  const texts = new Map<string, string>();
  for (const [key, value] of made.records) {
    const k = parseKey(key);
    let same = false;
    if (k?.kind === "version") {
      const was = held?.records.get(key) as VersionRecord | undefined;
      const now = value as VersionRecord;
      same = was?.revision === now.revision && was.i === now.i;
    } else if (k && OWN.has(k.kind))
      same = docs.get(k.ids[0]) === held?.docs?.get(k.ids[0]);
    const kept = same ? held?.texts.get(key) : undefined;
    texts.set(key, kept ?? canonical(value));
  }
  return { records: made.records, texts, folderIds: made.folderIds, docs };
}

/**
 * `before`: the storage from before records. When the move can't be made
 * (no room for both, or anything else), what was stored before stays the
 * writing, and for the rest of that session the app saves it as before;
 * the next load tries the move again. `elsewhere`: `before` is not in this
 * store (the desktop app's files).
 */
export function recordsBackend(
  transact: Transact,
  validate: (value: unknown) => Workspace,
  before: StorageBackend,
  elsewhere = false,
): StorageBackend {
  /** The save id the tab last read or wrote. */
  let seen: string | undefined | typeof DAMAGED;
  /** Save ids this tab itself replaced in `hasBatch`: what was read under one
   *  of them may be taken over after that. */
  const replaced = new Set<typeof seen>();
  let held: Held | null = null;
  /** This session saves as before records: the move couldn't be made. */
  let asBefore = false;
  /** This tab's writing session: its own day counts. A new one once it
   *  takes over another tab's writing, whose days hold this tab's too. */
  let session = uid();
  /** A restore asked for and not yet written: the reading each restored
   *  file is marked with. Only a save of those files is the restore. */
  let restore: Map<string, number> | null = null;
  /** What the move needs, loaded only when there is one to make. */
  let preparing: typeof import("./prepare") | null = null;

  /** The writing stored before outside this store, while it is moved. */
  let outside: Snapshot | undefined;
  /** Reads what is stored: the format first, and the records only if it
   *  is this version's; moving writing stored as before if `move`. */
  function find(kv: Kv, done: (found: Found) => void, move: boolean) {
    /** Writing stored as before: moved, if `move` and it can be. Its
     *  history read here, or, from `outside`, already read. */
    const moveFrom = (
      old: unknown,
      id: unknown,
      history?: Snapshot["history"],
    ) => {
      if (!move) return done({ kind: "before", id });
      const write = (read: Snapshot["history"]) => {
        const records = preparing!.moved(old, read, validate);
        if (!records) return done({ kind: "before", id });
        for (const [key, value] of records.records) kv.put(key, value);
        const f: FormatRecord = { format: FORMAT, scope: records.scope };
        kv.put(FORMAT_KEY, f);
        if (!history) {
          kv.put(MOVED_KEY, old);
          kv.put(WORKSPACE_KEY, V1_STUB);
        }
        const next = uid();
        kv.put(SAVE_ID_KEY, next);
        done({
          kind: "records",
          id: next,
          format: f,
          records: records.records,
        });
      };
      if (history) return write(history);
      const refs = referencedRefs(old);
      kv.read(
        refs.map((ref) => HISTORY_PREFIX + ref),
        null,
        (values) => write(new Map(refs.map((ref, i) => [ref, values[i]]))),
      );
    };
    kv.read(
      [FORMAT_KEY, SAVE_ID_KEY, WORKSPACE_KEY],
      null,
      ([format, id, old]) => {
        const says = format === undefined ? null : formatOf(format);
        if (says === "newer" || laterStub(old))
          return done({
            kind: "newer",
            id,
            format:
              says === "newer" ? (format as FormatRecord).format : stubOf(old)!,
          });
        const records = () =>
          kv.read([], RECORDS_PREFIX, (_, entries) =>
            done({
              kind: "records",
              id,
              format: says === "ours" ? (format as FormatRecord) : null,
              records: new Map(entries.filter(([k]) => k !== FORMAT_KEY)),
            }),
          );
        if (says) return records();
        // No format record: records of this format, if any, are a damaged
        // store of it, never writing to move or to start afresh.
        kv.keys(RECORDS_PREFIX, (keys) => {
          if (keys.length || ourStub(old)) return records();
          if (old !== undefined) return moveFrom(old, id);
          if (outside) return moveFrom(outside.workspace, id, outside.history);
          done({ kind: "none", id });
        });
      },
    );
  }

  /** The writing the records make up, and those it accounts for; or, if
   *  the rules find damage or they make up no workspace, the recovery
   *  screen, with every record in its download. */
  function open(format: FormatRecord | null, records: Records) {
    const scope = validScope(format?.scope) ? format!.scope : null;
    // Each text's revision is the store's own: the writing doesn't see it.
    const revs = new Map<string, string>();
    for (const [k, v] of records) {
      const p = parseKey(k);
      if (p?.kind !== "body" || !v || typeof v !== "object") continue;
      const { rev: _, ...body } = v as BodyRecord & { rev?: unknown };
      revs.set(p.ids[0], revOf(v)!);
      records.set(k, body);
    }
    // A file's empty list of versions is no list.
    const all = new Map(
      [...records].map(([k, v]) => {
        const body = v as BodyRecord | null;
        return [
          k,
          canonical(
            parseKey(k)?.kind === "body" &&
              Array.isArray(body?.versions) &&
              !body.versions.length
              ? { ...body, versions: undefined }
              : v,
          ),
        ];
      }),
    );
    try {
      if (!scope) throw new Error("no scope");
      // Opened only if the records are exactly what saving the writing
      // they make up would write: then every one is understood, and none
      // is lost or rewritten. Damage the rules find (a text or version
      // without its file, a folder in a loop or without its parent, a
      // record of the wrong shape, a key that can't be read) never is.
      const stored = readMap(records);
      const back = toV1(stored, scope);
      const again = fromV1(back.workspace, scope, {
        stored,
        folderIds: back.folderIds,
        session,
      }).records;
      // Day counts are compared by their sum for each day: one record per
      // session is stored, the sum is what the writing holds.
      const day = (k: string) => parseKey(k)?.kind === "day";
      const ours = [...records.keys()].filter((k) => {
        const parsed = parseKey(k);
        return !parsed || inScope(parsed, scope);
      });
      const sums = (list: [string, unknown][]) => {
        const by = new Map<string, number>();
        for (const [k, v] of list)
          by.set(
            parseKey(k)!.ids[0],
            (by.get(parseKey(k)!.ids[0]) ?? 0) + (v as DayRecord).words,
          );
        return canonical([...by].sort());
      };
      const mine = ours.filter((k) => !day(k));
      if (
        mine.length !== [...again.keys()].filter((k) => !day(k)).length ||
        mine.some(
          (k) => !again.has(k) || canonical(again.get(k)) !== all.get(k),
        ) ||
        sums(ours.filter(day).map((k) => [k, records.get(k)])) !==
          sums([...again].filter(([k]) => day(k)))
      )
        throw new Error("records not as saved");
      const others = new Map<string, number>();
      for (const k of ours.filter(day))
        others.set(
          parseKey(k)!.ids[0],
          (others.get(parseKey(k)!.ids[0]) ?? 0) +
            (records.get(k) as DayRecord).words,
        );
      // And what the app opens: its own checks of the writing.
      const workspace = validate(back.workspace);
      for (const d of workspace.docs) mark(d, 0);
      return {
        workspace: workspace as unknown,
        held: {
          scope,
          records,
          texts: all,
          baseline: new Set([...again.keys()].filter((k) => !day(k))),
          folderIds: back.folderIds,
          docs: new Map(workspace.docs.map((d) => [d.id, d])),
          revs,
          reads: new Map(),
          others,
        } satisfies Held,
      };
    } catch {
      // A restore from the recovery screen replaces every record read here.
      return {
        workspace: {
          unreadableRecords: Object.fromEntries(records),
        } as unknown,
        held: {
          scope,
          records,
          texts: all,
          baseline: new Set(records.keys()),
          revs,
          reads: new Map(),
          others: new Map(),
        } satisfies Held,
      };
    }
  }

  return {
    get inline() {
      return !asBefore;
    },
    read: async () => {
      outside = undefined;
      let found = await transact<Found>("readonly", (kv, done) =>
        find(kv, done, false),
      );
      // The desktop's files, read when this store holds nothing.
      if (
        found.kind === "none" &&
        elsewhere &&
        (outside = await before.read()).workspace != null
      )
        found = { kind: "before", id: found.id };
      if (found.kind === "before") {
        // A move that fails writes nothing.
        preparing ??= await import("./prepare").catch(() => null);
        const tried = preparing
          ? await transact<Found>("readwrite", (kv, done) =>
              find(kv, done, true),
            ).catch(() => null)
          : null;
        if (!tried || tried.kind === "before") {
          const old = outside ?? (await before.read());
          if (outside || !ourStub(old.workspace)) {
            asBefore = true;
            return old;
          }
          // Moved meanwhile, by another tab of this version: its records.
          found = await transact<Found>("readonly", (kv, done) =>
            find(kv, done, false),
          );
        } else found = tried;
      }
      asBefore = false;
      // What was moved is in the records now.
      outside = undefined;
      const accept = (records: Held | null) => () => {
        seen = saveId(found.id);
        held = records;
      };
      switch (found.kind) {
        case "none":
          return {
            workspace: undefined,
            history: new Map(),
            accept: accept(null),
          };
        case "newer":
          return {
            workspace: { version: found.format },
            history: new Map(),
            accept: accept(null),
          };
        case "before":
          // Can't be: what moved it left the stub. Another tab saved.
          throw new Error(SAVED_ELSEWHERE);
      }
      const opened = open(found.format, found.records);
      return {
        workspace: opened.workspace,
        history: new Map(),
        accept: accept(opened.held),
      };
    },

    commit: async (commit) => {
      if (asBefore)
        return before.commit(commit).catch(async (e) => {
          // Not a newer version: another tab of this one has moved it.
          const moved = await transact<boolean>("readonly", (kv, done) =>
            kv.read([FORMAT_KEY], null, ([f]) => done(formatOf(f) === "ours")),
          );
          throw moved && e?.message === NEWER_FORMAT_SAVED
            ? new Error(SAVED_ELSEWHERE)
            : e;
        });
      const { workspace } = commit;
      // The workspace's own id, as before records: a restored backup's
      // records go under its id, and those of the writing it replaced go.
      const id = workspace.id ?? held?.scope?.workspace ?? uid();
      const scope: Scope =
        held?.scope?.workspace === id
          ? held.scope
          : {
              workspace: id,
              person: held?.scope?.person ?? uid(),
              device: held?.scope?.device ?? uid(),
            };
      const mine = held?.scope === scope ? held : null;
      // Day counts are the person's, whichever workspace: other sessions'
      // stay theirs after a restore of another workspace too.
      const others =
        (held?.scope?.person === scope.person ? held?.others : null) ??
        new Map<string, number>();
      // The documents as the app holds them, each with its read mark.
      const shown = new Map(workspace.docs.map((d) => [d.id, d]));
      let made;
      try {
        made = recordsOf(workspace, scope, mine, session, others);
      } catch {
        // Ids it can't keep (sources sharing one, a version without one)
        // are given once, the same way writing from outside gets them.
        const { prepare } = await import("./prepare");
        made = recordsOf(
          prepare(workspace) as Workspace,
          scope,
          mine,
          session,
          others,
        );
      }
      const { records, texts: next } = made;
      const changed = [...next.keys()].filter(
        (k) => held?.texts.get(k) !== next.get(k),
      );
      const gone = [...(held?.baseline ?? [])].filter((k) => !next.has(k));
      const asked = restore;
      const restoring =
        asked !== null &&
        workspace.docs.some((d) => asked.get(d.id) === readOf(d));
      const file = (k: string) => {
        const p = parseKey(k);
        return p && (p.kind === "body" || p.kind === "version")
          ? p.ids[0]
          : null;
      };
      const there = (m: Records | undefined, doc: string) =>
        !!m?.has(keys.node(scope, doc));
      const named = (v: unknown) =>
        !!(v as VersionRecord | undefined)?.revision.name;
      // A typing save: only files' texts (of files there before and after)
      // and the versions typing takes and drops, which are never named;
      // this session's words, days' goals, and the file open. Anything else
      // (a version named, renamed or deleted by the writer too) is the
      // workspace's: the save id guards it.
      const typing = (k: string) => {
        const doc = file(k);
        if (doc !== null) {
          const was = mine?.records.get(k);
          const now = records.get(k);
          return (
            there(mine?.records, doc) &&
            there(records, doc) &&
            (parseKey(k)!.kind === "body" ||
              (!named(was) && !named(now)) ||
              canonical((was as VersionRecord | undefined)?.revision) ===
                canonical((now as VersionRecord | undefined)?.revision))
          );
        }
        return ["day", "goal", "open"].includes(parseKey(k)?.kind ?? "");
      };
      const ordered = workspace.docs
        .map((d) => (d as { [COMMAND]?: number })[COMMAND])
        .filter((n): n is number => n !== undefined && commands.has(n));
      const marked = (workspace as { [BATCH]?: BatchId })[BATCH];
      const batch = marked && batches.has(marked) ? marked : null;
      const whole =
        batch !== null ||
        restoring ||
        !mine ||
        ordered.length > 0 ||
        [...changed, ...gone].some((k) => !typing(k));
      // The files whose text this save writes; a restore writes each file
      // it covers, so every one has a new revision.
      const texts = [
        ...new Set(
          [
            ...changed,
            ...gone,
            ...(restoring
              ? [...records.keys()].filter((k) => parseKey(k)?.kind === "body")
              : []),
          ]
            .map(file)
            .filter((d) => d !== null),
        ),
      ] as string[];
      const bodies = texts.map((doc) => keys.body(scope, doc));
      // The files whose text this save writes, each checked: their versions
      // lost are written again.
      const written = new Set(texts);
      const versionsOf = [...written].map((doc) =>
        prefixes.versionsOf(scope, doc),
      );
      // A restore replaces every file: this tab must hold each as stored.
      const current = restoring && held?.scope ? [...held.revs] : [];
      const currentKeys = current.map(([doc]) => keys.body(held!.scope!, doc));
      // The file open: chosen in a typing save, written only while it is
      // there. A workspace save keeps the one stored (another tab's choice)
      // while it is there, and writes this tab's otherwise.
      const openKey = keys.open(scope);
      const opens = records.get(openKey) as { doc?: unknown } | undefined;
      const chosen = changed.includes(openKey);
      const openRead = whole
        ? [openKey]
        : chosen && typeof opens?.doc === "string"
          ? [keys.node(scope, opens.doc)]
          : [];
      const result = await transact<{
        id: string | undefined;
        refused: Set<string>;
        revs: Map<string, string>;
      }>("readwrite", (kv, done) =>
        kv.read(
          [
            FORMAT_KEY,
            SAVE_ID_KEY,
            WORKSPACE_KEY,
            ...bodies,
            ...currentKeys,
            ...(batch ? [BATCH_KEY] : []),
            ...openRead,
          ],
          null,
          ([format, stored, old, ...rest]) => {
            const now = rest.slice(0, bodies.length);
            const stale = rest
              .slice(bodies.length, bodies.length + current.length)
              .some((body, i) => revOf(body) !== current[i][1]);
            const openFound = openRead.length ? rest.at(-1) : undefined;
            // A typing save's choice of a file another tab deleted.
            const unopened = !whole && chosen && openFound === undefined;
            // A workspace save over a stored choice of a file it leaves.
            const storedOpen = (openFound as { doc?: unknown } | undefined)
              ?.doc;
            const reopen =
              whole &&
              records.has(openKey) &&
              (restoring ||
                typeof storedOpen !== "string" ||
                !records.has(keys.node(scope, storedOpen)));
            // Nothing of this format stored before: what was there stays.
            const first = format === undefined && !ourStub(old);
            // Checked before anything is written; the throw ends the
            // transaction, so no other tab can save in between.
            if (
              laterStub(old) ||
              (format === undefined
                ? first && isNewerFormat(old)
                : formatOf(format) === "newer")
            )
              throw new Error(NEWER_FORMAT_SAVED);
            const savedId = saveId(stored);
            const ours =
              formatOf(format) === "ours" &&
              canonical((format as FormatRecord).scope) === canonical(scope);
            // A workspace save needs the workspace as this tab last read or
            // wrote it; a restore, every file too; a typing save, the
            // records still this tab's.
            if (whole ? savedId !== seen || stale : !ours)
              throw new Error(SAVED_ELSEWHERE);
            const last = batch
              ? batchesIn(rest[bodies.length + current.length])
              : {};
            if (typeof last === "string") throw new Error(NEWER_FORMAT_SAVED);
            // Each text as this tab last read or wrote it, from a document
            // of its current read: else that file isn't saved.
            const refused = new Set<string>();
            const revs = new Map<string, string>();
            texts.forEach((doc, i) => {
              const rev = revOf(now[i]);
              revs.set(doc, uid());
              if (restoring) return;
              const d = shown.get(doc);
              const read =
                !mine?.revs.has(doc) ||
                !d ||
                readOf(d) === (mine.reads.get(doc) ?? 0) ||
                (readOf(d) === undefined && mine.first?.has(doc));
              if (!read || rev !== mine?.revs.get(doc)) refused.add(doc);
            });
            if (whole && refused.size) throw new Error(SAVED_ELSEWHERE);
            const left = (k: string) =>
              !refused.has(file(k) ?? "") && !(unopened && k === openKey);
            // The format record says whose records these are: written with
            // them when that changes.
            const whose = !ours;
            keysUnder(kv, versionsOf, (have) => {
              const put = new Set(
                [
                  ...changed,
                  ...(reopen ? [openKey] : []),
                  // A file's text record carries its revision: written
                  // whenever any record of the file changes.
                  ...bodies.filter((k) => records.has(k)),
                  ...[...next.keys()].filter((k) => {
                    const p = parseKey(k)!;
                    return (
                      p.kind === "version" &&
                      written.has(p.ids[0]) &&
                      !have.has(k)
                    );
                  }),
                ].filter(left),
              );
              const removed = gone.filter(left);
              if (
                !whose &&
                !batch &&
                !put.size &&
                !removed.length &&
                (!whole || savedId !== DAMAGED)
              )
                return done({ id: savedId as string, refused, revs });
              if (first) {
                // The first records written here: what was stored before
                // stays, as it was, and the builds from before leave them.
                if (old !== undefined) kv.put(MOVED_KEY, old);
                kv.put(WORKSPACE_KEY, V1_STUB);
              }
              if (whose)
                kv.put(FORMAT_KEY, {
                  format: FORMAT,
                  scope,
                } satisfies FormatRecord);
              for (const key of put) {
                const doc = parseKey(key)?.kind === "body" ? file(key) : null;
                kv.put(
                  key,
                  doc === null
                    ? records.get(key)
                    : { ...(records.get(key) as object), rev: revs.get(doc) },
                );
              }
              for (const key of removed) kv.delete(key);
              // A typing save leaves the save id: it guards the workspace.
              const id = whole ? uid() : (savedId as string);
              if (whole) kv.put(SAVE_ID_KEY, id);
              if (batch)
                kv.put(BATCH_KEY, {
                  format: BATCH_FORMAT,
                  last: { ...last, [batch.set]: batch.id },
                } satisfies Batches);
              done({ id, refused, revs });
            });
          },
        ),
      );
      // A typing save leaves the tab as behind on the workspace as it was.
      if (whole) seen = result.id;
      for (const n of ordered) commands.delete(n);
      if (batch) batches.delete(batch);
      const reads = mine?.reads ?? new Map<string, number>();
      // The restored files are this tab's current reading of each.
      if (restoring) {
        for (const [id, read] of asked) reads.set(id, read);
        if (restore === asked) restore = null;
      }
      const first = new Set(restoring ? [] : mine?.first);
      for (const d of workspace.docs)
        if (!restoring && readOf(d) === undefined && !mine?.revs.has(d.id))
          first.add(d.id);
      // What this tab saved descends from its current read of each file.
      for (const d of workspace.docs)
        if (!result.refused.has(d.id) && (restoring || readOf(d) === undefined))
          mark(d, reads.get(d.id) ?? 0);
      const revs = new Map(mine?.revs ?? []);
      for (const doc of texts)
        if (!result.refused.has(doc))
          if (records.has(keys.body(scope, doc)))
            revs.set(doc, result.revs.get(doc)!);
          else {
            revs.delete(doc);
            first.delete(doc);
          }
      // What the tab now holds: what it wrote, and, of a file refused,
      // what it held before.
      const kept = (k: string) => result.refused.has(file(k) ?? "");
      const keep = <T>(was: Map<string, T> | undefined, now: Map<string, T>) =>
        new Map([
          ...[...now].filter(([k]) => !kept(k)),
          ...[...(was ?? [])].filter(([k]) => kept(k)),
        ]);
      held = {
        scope,
        records: keep(mine?.records, records),
        texts: keep(mine?.texts, next),
        baseline: new Set(
          [...next.keys()].filter(
            (k) => !kept(k) && parseKey(k)?.kind !== "day",
          ),
        ),
        folderIds: made.folderIds,
        docs: new Map([
          ...[...made.docs].filter(([id]) => !result.refused.has(id)),
          ...[...(mine?.docs ?? [])].filter(([id]) => result.refused.has(id)),
        ]),
        revs,
        reads,
        first,
        others,
      };
      for (const k of mine?.baseline ?? []) if (kept(k)) held.baseline.add(k);
      if (result.refused.size) throw new Error(SAVED_ELSEWHERE);
    },

    restoring: (w) => {
      restore = new Map(
        w.docs.map((d) => [d.id, (held?.reads.get(d.id) ?? 0) + 1]),
      );
      for (const d of w.docs) mark(d, restore.get(d.id)!);
    },

    newer: async () => {
      const h = held;
      if (asBefore || !h?.scope) throw new Error(SAVED_ELSEWHERE);
      const scope = h.scope;
      const texts = [...h.revs];
      // The texts alone first: the versions are most of what is stored.
      const behind = await transact<boolean>("readonly", (kv, done) =>
        kv.read(
          [SAVE_ID_KEY, ...texts.map(([doc]) => keys.body(scope, doc))],
          null,
          ([id, ...bodies]) =>
            done(
              saveId(id) !== seen ||
                bodies.some((body, i) => revOf(body) !== texts[i][1]),
            ),
        ),
      );
      if (!behind) return null;
      const found = await transact<Found>("readonly", (kv, done) =>
        find(kv, done, false),
      );
      if (found.kind !== "records") throw new Error(SAVED_ELSEWHERE);
      const { workspace, held: next } = open(found.format, found.records);
      return {
        workspace,
        accept: (w) => {
          // A new reading of every file: a document held from before is
          // refused, as after a restore.
          const reads = new Map(h.reads);
          for (const d of w.docs) {
            reads.set(d.id, (reads.get(d.id) ?? 0) + 1);
            mark(d, reads.get(d.id)!);
          }
          // The file this tab shows isn't a new choice: the one stored stays.
          const openKey = keys.open(next.scope!);
          const shown = { doc: w.activeId };
          next.records.set(openKey, shown);
          next.texts.set(openKey, canonical(shown));
          const id = saveId(found.id);
          if (!replaced.has(id)) seen = id;
          held = { ...next, reads };
          restore = null;
          session = uid();
        },
      };
    },

    hasBatch: async (set, id) => {
      // The storage from before records can't say.
      if (asBefore) throw new Error(SAVED_ELSEWHERE);
      const [has, next] = await transact<
        [boolean | "newer" | "damaged", string?]
      >(id ? "readwrite" : "readonly", (kv, done) =>
        kv.read([BATCH_KEY, SAVE_ID_KEY], null, ([value, stored]) => {
          const last = batchesIn(value);
          if (typeof last === "string") return done([last]);
          if (saveId(stored) !== seen) throw new Error(SAVED_ELSEWHERE);
          if (!id || last[set] === id) return done([!!id]);
          // A tab that still has it unsaved is behind from now on.
          const next = uid();
          kv.put(SAVE_ID_KEY, next);
          done([false, next]);
        }),
      );
      if (next) {
        replaced.add(seen);
        seen = next;
      }
      return has;
    },

    savedElsewhere: (doc) => {
      if (asBefore) return before.savedElsewhere?.() ?? Promise.resolve(false);
      // The workspace, or the text of the file shown.
      const h = held;
      const scope = h?.scope;
      const text = doc && scope && h!.revs.has(doc) ? doc : null;
      return transact<boolean>("readonly", (kv, done) =>
        kv.read(
          [SAVE_ID_KEY, ...(text ? [keys.body(scope!, text)] : [])],
          null,
          ([id, body]) =>
            done(
              saveId(id) !== seen ||
                (!!text && revOf(body) !== h!.revs.get(text)),
            ),
        ),
      );
    },
  };
}
