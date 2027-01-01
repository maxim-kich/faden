// One round of sync, as plain rules. What came in is worked out against the
// writing here and what both last had in common (`planBatch`), saved here, and
// what the server lacks is sent (`planSends`).
//
// The order of a round, each step stored before the next:
//   1. `settle` the notes.
//   2. For each batch of what came in, and of what is missing (`missing`):
//      a. what is about to be taken away goes to Trash (`trash`);
//      b. the notes say what is expected (`progress`);
//      c. the writing (`workspace`), by the app's ordinary save;
//      d. `finish` the notes.
//      If the save in c is refused, another window was faster: drop the
//      expectation, take over what is stored and work it out again.
//   3. `planSends`: its notes, then the sends in their order; `accepted` for
//      each the server took, with the version number it has there. It refuses
//      one that builds on an older version than it has. That one comes in with
//      the changes, or else `missing` asks for it: they may have told of it
//      long ago, when this device had no use for it. If it is what this device
//      sent itself, the answer got lost (`isOwnSend`): then `accepted` with
//      what the server has does as well.
//   Again from 2, until nothing came in, is missing or was sent.
// Stopping between any two steps is harmless: the same is done again.
//
// Files travel without their place: that is in the one folder list
// (folders.ts), which may come later than a new file. Until then the file is
// at the top level, and this device doesn't say that this is its place
// (`unplaced`). Of two files of one name one is renamed (names.ts).
//
// Each file and each deletion says which sends its device had seen. So a
// deletion takes along only what whoever deleted the file knew of it.
import { derivedId } from "../id";
import type { Deletion } from "../keys";
import type { TrashEntry } from "../core/trash";
import { allFolders } from "../treeOrder";
import type { Revision, Workspace, WritingDoc } from "../types";
import { WELCOME_TITLE, welcomeMarkdown } from "../welcome";
import {
  meet,
  meetVersion,
  newDoc,
  versionFingerprint,
  type NameOf,
} from "./files";
import { readContent, versionUnit, type Content } from "./format";
import {
  NO_LIST,
  joinLists,
  listHere,
  listUnit,
  readList,
  sameList,
  withList,
  type FolderList,
  type ListUnit,
  type Writing,
} from "./folders";
import { namesake, withTitle } from "./names";
import {
  beforeDeletion,
  deletedAgain,
  deletedFile,
  fileKey,
  filed,
  isDeleted,
  openClashes,
  readVersionKey,
  versionKey,
  type DeletedFile,
  type Expecting,
  type Progress,
} from "./progress";
import {
  joinSettings,
  readSettings,
  sameSettings,
  settingsHere,
  settingsUnit,
  withSettings,
  type SettingsUnit,
  type Settled,
} from "./settings";
import {
  SENDS,
  commonFile,
  fileUnit,
  fingerprint,
  lacksLast,
  sentFile,
  unchanged,
  unwritten,
  withText,
  writtenAt,
  type CommonFile,
  type FileUnit,
  type Known,
  type SentFile,
  type VersionUnit,
} from "./units";

/** What travels. A deletion takes the place of its file on the server. */
export type Unit = Sent | Emptied;
type Sent =
  | ({ kind: "file" } & { file: FileUnit })
  | { kind: "deleted"; file: string; deletion: Deletion }
  | ({ kind: "version" } & VersionUnit)
  /** The name of a version was cleared; its text may be gone by now. */
  | { kind: "cleared"; file: string; version: string; deletion: Deletion }
  /** The one folder list. */
  | ({ kind: "list" } & ListUnit)
  /** The settings of the account. */
  | ({ kind: "settings" } & SettingsUnit);
/** The server threw away the text of a version, long after its file was
 *  deleted. It keeps the version's number and says so like any change: who
 *  still has the version, as the file came back, sends it again. The server
 *  knows only its own id of it (`BatchInput.keyOf`). */
type Emptied = { kind: "emptied"; id: string };
/** What of a unit is locked and sent. A deletion is locked as it is. */
export function contentOf(
  unit: Extract<Sent, { kind: keyof Content }>,
): Content[keyof Content] {
  if (unit.kind === "file") return unit.file;
  const { kind: _, ...content } = unit;
  return content;
}
/** The unit of a content that was opened. Throws `UnitError` for one that a
 *  newer app made, or that no app makes. */
export const unitOf = (kind: keyof Content, content: unknown): Unit =>
  kind === "file"
    ? { kind, file: readContent(kind, content) }
    : ({ kind, ...readContent(kind, content) } as Unit);
const LIST_KEY = "[]";
const SETTINGS_KEY = "{}";
/** What the unit's id on the server is made of. */
export function unitKey(unit: Sent): string {
  if (unit.kind === "list") return LIST_KEY;
  if (unit.kind === "settings") return SETTINGS_KEY;
  if (unit.kind === "file") return fileKey(unit.file.id);
  if (unit.kind === "deleted") return fileKey(unit.file);
  return versionKey(
    unit.file,
    unit.kind === "version" ? unit.revision.id : unit.version,
  );
}
/** Something in the list of changes that wasn't fetched, as it `isKnown`. */
type Skipped = { kind: "skipped"; key: string };
export type Incoming = {
  unit: Unit | Skipped;
  /** Its version number. */
  rev: number;
  /** The entry in the list of changes that told of it; none if it was asked
   *  for by its key. What is fetched for an entry may be newer than that. Only
   *  the entry says how far this device has read: with a later number, the
   *  changes in between would never be. */
  listed?: { seq: number; rev: number };
};
export type Outgoing = {
  unit: Sent;
  /** The version it builds on; 0 for none. The server takes it if it has that
   *  version, or nothing under this id. It gets a higher number, not always
   *  the next one. */
  base: number;
  /** With the deletion of a file: the keys of its versions there, as far as
   *  this device knows and the server wasn't told. It throws away only the
   *  texts of those it was told of. If they are too many for one request, some
   *  go before the deletion (`filed`). */
  versions?: string[];
};

const versionKeys = (docs: readonly WritingDoc[]) =>
  new Set(
    docs.flatMap((d) => (d.revisions ?? []).map((v) => versionKey(d.id, v.id))),
  );

/** The keys of all versions this device has or has notes of. */
export const versionsKnown = (docs: readonly WritingDoc[], p: Progress) => [
  ...new Set([...versionKeys(docs), ...p.versions.keys()]),
];

/** What is to be asked for by its key: files and named versions that sync
 *  knows and that are gone without the writer having deleted them, or that
 *  came while their file wasn't here. And what the server `refused` to replace,
 *  by the version number it has, unless that one came in since. */
export function missing(
  docs: readonly WritingDoc[],
  p: Progress,
  refused: ReadonlyMap<string, number> = new Map(),
): string[] {
  const here = new Set(docs.map((d) => d.id));
  const versions = versionKeys(docs);
  const revOf = (key: string) => {
    if (key === LIST_KEY) return p.list?.rev;
    if (key === SETTINGS_KEY) return p.settings?.rev;
    const [file, version] = readVersionKey(key);
    return (version ? p.versions.get(key) : p.files.get(file))?.rev;
  };
  const keys = [
    ...[...p.files]
      .filter(
        ([id, f]) => !isDeleted(f) && !here.has(id) && !p.deleting.has(id),
      )
      .map(([id]) => fileKey(id)),
    ...[...p.versions]
      .filter(
        ([key, v]) =>
          v.named &&
          here.has(readVersionKey(key)[0]) &&
          (!versions.has(key) || !v.print) &&
          !p.clearing.has(key),
      )
      .map(([key]) => key),
    ...[...refused]
      .filter(([key, rev]) => rev > (revOf(key) ?? 0))
      .map(([key]) => key),
  ];
  return [...new Set(keys)];
}

/** Whether taking in what the list tells of `key`, in version `rev`, would
 *  change nothing: this device sent it, or had it before. Then it needn't be
 *  fetched, and is given to `planBatch` as "skipped", for the notes have to
 *  know that the list told of it. `doc`: the file it is or belongs to, as in the
 *  writing the batch is worked out from. Not to be asked of what was emptied:
 *  that keeps its number. */
export function isKnown(
  p: Progress,
  key: string,
  rev: number,
  doc: WritingDoc | undefined,
): boolean {
  if (key === LIST_KEY) return rev <= (p.list?.rev ?? 0);
  if (key === SETTINGS_KEY) return rev <= (p.settings?.rev ?? 0);
  const [file, version] = readVersionKey(key);
  if (!version) {
    const noted = p.files.get(file);
    return !!noted && rev <= noted.rev && (!!doc || isDeleted(noted));
  }
  const noted = p.versions.get(key);
  return (
    !!noted &&
    rev <= noted.rev &&
    (!noted.named ||
      (!!noted.print && !!doc?.revisions?.some((v) => v.id === version)))
  );
}

/** What this device and the server last had in common of a file that came in
 *  as `there` (null: its deletion): the last one this device sent that `there`
 *  goes on from, or what is noted, also from before a deletion. Nothing, if
 *  `there` was sent over a deletion by a device that never had that, or lacks
 *  what the server had taken. If the writer brought it back here too
 *  (`isBack`), nothing is either: neither side changed what was deleted, each
 *  chose an entry in Trash. */
function commonWith(
  p: Progress,
  id: string,
  there: FileUnit | null,
  here: WritingDoc | undefined,
  isBack = false,
): Known | null {
  const files = [here, there].filter(isThere);
  const arrived = arrivedIn(p, id, there?.sends);
  const noted = p.files.get(id);
  const common =
    (arrived && withText(arrived, files)) ??
    (isDeleted(noted) ? beforeDeletion(noted, files) : noted);
  if (!common) return null;
  if (common.rev >= (there?.back ?? 0))
    return there && lacksLast(common, there.sends) ? null : common;
  if (isBack && !arrived && isDeleted(noted)) return null;
  return there!.sends.includes(common.sends.at(-1)!) ? common : null;
}

/** The last state of a file this device sent that is among `sends`: it
 *  arrived, though the answer got lost. */
const arrivedIn = (p: Progress, id: string, sends: string[] = []) =>
  p.sent
    .get(id)
    ?.filter((s) => sends.includes(s.sends.at(-1)!))
    .at(-1);

/** Whether something the server has is what this device sent itself, and only
 *  the answer got lost. The ids and fingerprints in the notes are enough to
 *  tell. A version is, if it says the same: two devices may make the same
 *  copy. A deletion never is: it isn't asked for. */
export function isOwnSend(p: Progress, unit: Unit): boolean {
  const isLast = (sent: readonly { sends: string[] }[], sends: string[]) =>
    sent.some((s) => s.sends.at(-1) === sends.at(-1));
  if (unit.kind === "file")
    return isLast(p.sent.get(unit.file.id) ?? [], unit.file.sends);
  if (unit.kind === "list") return isLast(p.sentLists, unit.sends);
  if (unit.kind === "version")
    return wasSent(p, unitKey(unit), versionFingerprint(unit.revision));
  return (
    unit.kind === "settings" &&
    p.sentSettings.some((s) =>
      sameSettings(readSettings(s), readSettings(unit)),
    )
  );
}
const wasSent = (p: Progress, key: string, print: string) =>
  !!p.sentVersions.get(key)?.includes(print);

const isThere = <T>(x: T | null | undefined): x is T => !!x;

/** The folder list last in common, and the one that came in as `unit`. */
function listsOf(p: Progress, unit?: ListUnit) {
  const noted = p.list ? readList(p.list.unit) : NO_LIST;
  const arrived = p.sentLists
    .filter((s) => unit?.sends.includes(s.sends.at(-1)!))
    .at(-1);
  return {
    common: arrived ? readList(arrived) : noted,
    there: unit ? readList(unit) : noted,
  };
}
/** Files that aren't in this device's list: nobody has written in them, or
 *  they lie at the top level only until their place is told. */
function unlisted(
  docs: readonly WritingDoc[],
  p: Progress,
  common: FolderList,
) {
  const ids = docs
    .filter((d) =>
      p.files.has(d.id) ? !d.folder && p.unplaced.has(d.id) : isUntouched(d),
    )
    .map((d) => d.id);
  const found = new Set(ids);
  return (id: string) => found.has(id);
}

export type BatchInput = {
  workspace: Workspace;
  progress: Progress;
  /** None of them twice. All from one page of the list of changes, or all
   *  asked for by their keys. */
  incoming: readonly Incoming[];
  /** The key of a version by the server's id, if it is one of
   *  `versionsKnown`. This device has nothing to lose of any other. */
  keyOf: (id: string) => string | undefined;
  /** The newest entry of a file in Trash. */
  trashed: (file: string) => WritingDoc | undefined;
  device: string;
  now: string;
  nameOf: NameOf;
  /** Whether the app reads a text and writes it again as it is. */
  isKept: (markdown: string) => boolean;
  /** An empty file, for when the last one goes. */
  blank: () => WritingDoc;
  /** Whether settings travel (`planSends`). If not, what came in of them is
   *  passed over: once they do, the server has it still. */
  hasSettings?: boolean;
  /** Whether the writer can choose between passages (`Meeting`). */
  hasChoices?: boolean;
};
export type Batch = {
  /** To be kept in Trash first. */
  trash: TrashEntry[];
  /** The notes to store next, with what is expected. */
  progress: Progress;
  /** The writing to store then; the same object if nothing changes. */
  workspace: Workspace;
};

/** Works out a batch. The same input gives the same again. `renamed`: files
 *  this made give way to a namesake, with the title they had. */
export function planBatch(
  input: BatchInput,
  renamed: ReadonlyMap<string, string> = new Map(),
): Batch {
  const { workspace, progress: p, incoming, trashed } = input;
  const { device, now, nameOf, isKept, blank } = input;
  const docs = new Map(workspace.docs.map((d) => [d.id, d]));
  const trash: TrashEntry[] = [];
  /** Files back from Trash whose folder is gone here. Whoever sent them has it
   *  still, and tells their place. */
  const homeless = new Set<string>();
  /** Files that come from another device. */
  const arrived = new Set<string>();
  const e: Expecting = {
    at: now,
    cursor: incoming.reduce(
      (n, i) => Math.max(n, i.listed?.seq ?? 0),
      p.cursor,
    ),
    files: new Map(),
    versions: new Map(),
    proof: [],
    anew: new Set(),
    cleared: new Set(),
    added: new Map(),
    titles: [],
    clashes: new Map(),
    keptAt: new Map(),
    unplaced: new Set(),
    namedThere: new Set(),
  };

  /** Whether a version of a file that was deleted here got a name on another
   *  device, or a new one. */
  const isNamedThere = (id: string) =>
    [...p.versions].some(
      ([key, v]) => v.named && !v.print && readVersionKey(key)[0] === id,
    ) ||
    incoming.some(
      ({ unit }) =>
        unit.kind === "version" &&
        unit.file === id &&
        !!unit.revision.name &&
        !isSent(p, id, unit.revision) &&
        !isOwnSend(p, unit),
    );
  const takeFile = (there: FileUnit, rev: number) => {
    const { id } = there;
    const noted = p.files.get(id);
    let doc = docs.get(id);
    // Not if the file is missing here.
    if (isKnown(p, fileKey(id), rev, doc)) return;
    if (!doc && p.deleting.has(id) && !isDeleted(noted)) {
      const common = commonWith(p, id, there, undefined);
      if (common && unwritten(there, common) && !isNamedThere(id)) {
        // Deleted here, and nothing new there: it stays deleted.
        e.files.set(id, commonFile(there, rev));
        return;
      }
    }
    if (!doc && (p.deleting.has(id) || (isDeleted(noted) && noted.trashed))) {
      // Deleted, and changed on another device: it comes back, with what was
      // written here and never sent.
      const kept = trashed(id);
      const hasFolder = !!kept && allFolders(workspace).includes(kept.folder);
      if (kept) doc = { ...kept, folder: hasFolder ? kept.folder : "" };
      if (kept?.folder && !hasFolder) homeless.add(id);
    }
    e.files.set(id, commonFile(there, rev));
    if (!doc) {
      docs.set(id, newDoc(there));
      arrived.add(id);
      // One in Trash may be back from there by the time it is looked for.
      if (!trashed(id)) e.added.set(id, there.markdown);
      return;
    }
    // Brought back here, and maybe deleted once more.
    const isBack = docs.has(id) || p.deleting.has(id);
    const common = commonWith(p, id, there, doc, isBack);
    const met = meet({
      doc,
      common,
      there,
      rev,
      device,
      now,
      nameOf,
      isKept,
      hasChoices: input.hasChoices,
      keptAt: p.keptAt.get(id),
    });
    if (renamed.get(id) === there.title) {
      // Also if nothing is in common: that name is no clash.
      met.doc = { ...met.doc, title: doc.title };
      met.titleGaveWay = undefined;
    }
    docs.set(id, met.doc);
    if (met.keptAt) e.keptAt.set(id, met.keptAt);
    if (met.clash)
      // Between the whole texts: what was open in the one before is no more.
      e.clashes.set(id, [
        ...(met.clash.choices ? openClashes(p, met.doc) : []),
        met.clash,
      ]);
    const had = new Set(doc.revisions?.map((v) => v.id));
    for (const v of met.doc.revisions ?? [])
      if (!had.has(v.id)) e.proof.push({ file: id, version: v.id });
    if (met.titleGaveWay !== undefined)
      e.titles.push({
        file: id,
        gaveWay: met.titleGaveWay,
        stands: met.doc.title,
      });
  };

  const takeDeletion = (
    id: string,
    { sends }: Deletion,
    rev: number,
    listed: Incoming["listed"],
  ) => {
    const noted = p.files.get(id);
    const doc = docs.get(id);
    if (isKnown(p, fileKey(id), rev, doc)) return;
    const trashed = !!doc || p.deleting.has(id);
    const arrived = arrivedIn(p, id, sends);
    // Once it was brought back here, only what was sent since is in common.
    const common = isDeleted(noted)
      ? arrived?.back === noted.rev
        ? arrived
        : undefined
      : (arrived ?? noted);
    e.files.set(
      id,
      !common && isDeleted(noted)
        ? {
            ...(p.deleting.has(id) ? deletedAgain(noted) : noted),
            rev,
            sends,
            trashed: noted.trashed || trashed,
          }
        : deletedFile(rev, common, trashed, sends),
    );
    // One newer than its entry came after all that was listed with it.
    const seq = !listed ? 0 : listed.rev < rev ? Infinity : listed.seq;
    /** Whether the server had a version by then, also if the answer got lost. */
    const cameBefore = (v: Revision) => {
      const key = versionKey(id, v.id);
      const taken = isSent(p, id, v) ? p.versions.get(key)! : undefined;
      if (taken && !taken.untold) return true;
      return incoming.some(
        (i) =>
          !!i.listed &&
          i.listed.seq < seq &&
          keyIn(i.unit) === key &&
          (i.listed.rev >= (taken?.rev ?? Infinity) ||
            (i.listed.rev === i.rev &&
              i.unit.kind === "version" &&
              versionFingerprint(i.unit.revision) === versionFingerprint(v))),
      );
    };
    // Without room for it, the notes don't have the text that was sent.
    const known =
      common && "print" in common && doc ? withText(common, [doc]) : common;
    const { answered } = p;
    const isWanted =
      answered?.is === "back" && (listed?.seq ?? 0) <= answered.upTo;
    // Changed or brought back here since, never in common, or deleted by who
    // didn't know what is, or the writer wants it back: it stays, and is sent
    // again.
    if (
      !doc ||
      isWanted ||
      !known ||
      lacksLast(known, sends) ||
      !unwritten(fileUnit(doc, known, device), known) ||
      doc.revisions?.some((v) => v.name && !cameBefore(v))
    )
      return;
    trash.push({
      version: 1,
      id: derivedId("trash", id, String(rev)),
      deletedAt: Date.parse(now),
      doc,
    });
    docs.delete(id);
  };

  const takeVersion = (
    unit: Extract<
      Incoming["unit"],
      { kind: "version" | "cleared" | "emptied" | "skipped" }
    >,
    rev: number,
    listed: Incoming["listed"],
  ) => {
    const key = keyIn(unit);
    if (key === undefined) return;
    const noted = p.versions.get(key);
    // The list tells of a version only with an entry of its own number: one that
    // was fetched for an older entry may have come after a deletion since.
    if (noted?.untold && listed && listed.rev >= noted.rev) {
      const { untold: _, ...told } = noted;
      e.versions.set(key, told);
    }
    if (unit.kind === "skipped") return;
    if (unit.kind === "emptied") {
      if (!noted || rev >= noted.rev)
        e.versions.set(key, { rev, print: "", named: false });
      return;
    }
    const doc = docs.get(unit.file);
    const versions = doc?.revisions ?? [];
    const [, id] = readVersionKey(key);
    const here = versions.find((v) => v.id === id);
    if (isKnown(p, key, rev, doc)) return;
    const put = (changed: Revision[]) => {
      const ids = new Set(changed.map((v) => v.id));
      docs.set(unit.file, {
        ...doc!,
        revisions: [...versions.filter((v) => !ids.has(v.id)), ...changed].sort(
          (a, b) => Date.parse(a.at) - Date.parse(b.at),
        ),
      });
    };
    if (unit.kind === "cleared" || !unit.revision.name) e.cleared.add(key);
    if (unit.kind === "cleared") {
      e.versions.set(key, { rev, print: "", named: false });
      // Named anew here since: it keeps its name, and is sent again.
      if (here?.name && noted?.print === versionFingerprint(here)) {
        const { name: _, description: __, ...rest } = here;
        put([rest]);
      }
      return;
    }
    const said = versionFingerprint(unit.revision);
    // One this device sent is no change of another one.
    const common = wasSent(p, key, said) ? said : noted?.print;
    // One whose file isn't here is only noted. Once the file is, maybe with an
    // earlier state of the version from Trash, it is asked for. If it is as it
    // was here, nobody contradicts that the file was deleted.
    const print = doc || said === common ? said : "";
    e.versions.set(key, {
      rev,
      print,
      named: !!unit.revision.name,
      ...(listed?.rev !== rev &&
        (!noted || noted.untold || rev > noted.rev) && { untold: true }),
    });
    if (unit.revision.name && p.clearing.has(key) && said !== common)
      e.anew.add(key);
    if (!doc) return;
    if (here) {
      const mine = versionUnit(unit.file, here);
      const kept = meetVersion(common, mine, unit, versions, rev).map((v) =>
        v === mine ? here : v.revision,
      );
      if (kept.length > 1 || kept[0] !== here) put(kept);
    } else if (unit.revision.name && !(p.clearing.has(key) && common === said))
      put([unit.revision]);
  };

  const keyIn = (unit: Incoming["unit"]) =>
    unit.kind === "skipped"
      ? unit.key
      : unit.kind === "emptied"
        ? input.keyOf(unit.id)
        : unitKey(unit);
  // Files first, so that a version finds the file it came with. The list last:
  // what is deleted by then has no place any more.
  let list: ListUnit | undefined;
  for (const { unit, rev, listed } of incoming)
    if (unit.kind === "file") takeFile(unit.file, rev);
    else if (unit.kind === "deleted")
      takeDeletion(unit.file, unit.deletion, rev, listed);
    else if (unit.kind === "list" && rev > (p.list?.rev ?? 0)) {
      list = unit;
      e.list = { rev, unit };
    } else if (
      unit.kind === "settings" &&
      input.hasSettings &&
      rev > (p.settings?.rev ?? 0)
    )
      e.settings = { rev, unit };
  for (const { unit, rev, listed } of incoming)
    if (
      unit.kind === "version" ||
      unit.kind === "cleared" ||
      unit.kind === "emptied" ||
      unit.kind === "skipped"
    )
      takeVersion(unit, rev, listed);

  const { common, there } = listsOf(p, list);
  const isGone = (id: string) =>
    !docs.has(id) &&
    (p.deleting.has(id) || isDeleted(e.files.get(id) ?? p.files.get(id)));
  const here = listHere(workspace, common, {
    isGone,
    unlisted: unlisted(workspace.docs, p, common),
    newId: (path) => `new ${path}`,
  });
  const met = joinLists(common, here.list, there, isGone);
  const before = new Map(workspace.docs.map((d) => [d.id, d]));
  let next = withList(withDocs(workspace, [...docs.values()], blank), {
    ...met,
    ids: here.ids,
    here: here.list,
    had: before,
  });

  /** Whether a file has the name and the place it had here, also if it was
   *  gone for a while. */
  const stayed = ({ id, title }: WritingDoc) => {
    const noted = p.files.get(id);
    const place = here.list.places.get(id);
    const was = before.get(id);
    const isSame = was
      ? was.title === title
      : isDeleted(noted)
        ? noted.was?.title === fingerprint(title)
        : (noted ?? p.sent.get(id)?.at(-1))?.title === title;
    return (
      isSame &&
      (place === undefined ||
        (met.joined.get(place) ?? place) === met.list.places.get(id))
    );
  };
  e.unplaced = new Set([...p.unplaced].filter((id) => !docs.has(id)));
  for (const d of next.docs) {
    const { id } = d;
    if (!stayed(d)) e.namedThere.add(id);
    // One that comes back from Trash is where it was, if that was known.
    const unknown = arrived.has(id) || homeless.has(id) || p.unplaced.has(id);
    if (unknown && !d.folder && !met.list.places.has(id)) e.unplaced.add(id);
  }
  for (;;) {
    const twin = namesake({
      before: workspace.docs,
      after: next.docs.filter((d) => !e.unplaced.has(d.id)),
      isUntouched,
      wasPlaced: (id) => here.list.places.has(id) && !p.unplaced.has(id),
      isOurs: (id) => {
        const doc = next.docs.find((d) => d.id === id)!;
        const noted = e.files.get(id) ?? p.files.get(id);
        return (
          (p.namedHere.has(id) && !(before.has(id) && e.namedThere.has(id))) ||
          isRenamed(doc, noted, there, met.list)
        );
      },
    });
    if (!twin) break;
    const { file, title } = twin;
    const was = before.get(file)?.title;
    if (
      was !== undefined &&
      was === next.docs.find((d) => d.id === file)!.title
    ) {
      const docs = withTitle(workspace.docs, file, title, now);
      return planBatch(
        { ...input, workspace: { ...workspace, docs } },
        new Map([[file, was], ...renamed]),
      );
    }
    // It has that name only now: no link here means it.
    next = {
      ...next,
      docs: next.docs.map((d) => (d.id === file ? { ...d, title } : d)),
    };
  }

  if (e.settings) {
    const common = p.settings && readSettings(p.settings.unit);
    const settings = joinSettings({
      common,
      sent: p.sentSettings.map(readSettings),
      here: settingsHere(workspace, common ?? new Map()),
      there: readSettings(e.settings.unit),
      isKeeping: workspace.docs.some((d) => d.revisions?.some((v) => !v.name)),
    });
    next = withSettings(next, settings);
  }
  return { trash, progress: { ...p, expecting: e }, workspace: next };
}

/** Whether a file has a name or a place that the server doesn't know, as it was
 *  `noted` and in the list `common`. */
function isRenamed(
  doc: WritingDoc,
  noted: CommonFile | DeletedFile | undefined,
  common: FolderList,
  here: FolderList,
) {
  const place = here.places.get(doc.id);
  return (
    !noted ||
    isDeleted(noted) ||
    noted.title !== doc.title ||
    (place !== undefined && place !== common.places.get(doc.id))
  );
}

function withDocs(
  w: Workspace,
  docs: WritingDoc[],
  blank: () => WritingDoc,
): Workspace {
  if (docs.length === w.docs.length && docs.every((d, i) => d === w.docs[i]))
    return w;
  if (!docs.length) docs = [blank()];
  return {
    ...w,
    docs,
    activeId: docs.some((d) => d.id === w.activeId) ? w.activeId : docs[0].id,
  };
}

const isSent = (p: Progress, file: string, v: Revision) =>
  p.versions.get(versionKey(file, v.id))?.print === versionFingerprint(v);

/** A file nobody has written in: the Welcome, or an empty "Untitled". */
export const isUntouched = (doc: WritingDoc) =>
  !doc.comments.length &&
  !doc.revisions?.some((v) => v.name) &&
  (doc.markdown.trim()
    ? doc.title === WELCOME_TITLE &&
      [true, false].some((desktop) => doc.markdown === welcomeMarkdown(desktop))
    : /^Untitled( \d+)?$/.test(doc.title));

/**
 * What the server lacks, in the order it is to be sent: the newest file first,
 * as another device may be waiting for it. Its named versions go before it, so
 * that a text is safe there before the file that replaces it. The folder list
 * comes after them: a folder whose files were deleted goes only once they have.
 * Settings are sent only with `hasSettings`: an app that doesn't take them in
 * has nothing to say about them. Then also if there are none, so that a device
 * that joins later can tell.
 * `newId` gives each send and each new folder an id. `progress` is stored
 * before anything is sent.
 *
 * It covers `limit` files at most. If there are `more`, they are all it covers,
 * and the next plan follows once these are answered. What was sent before and
 * is as it was goes again under its old id. What was sent and then taken back
 * goes too, though it is as last in common: the server may have it by now.
 * `leaveOut`: files and versions, by
 * their keys, that can't be sent, as they are too large. They don't count, and
 * nothing waits for them.
 *
 * Whoever sends has one send of an item under way at a time, and takes in its
 * answer (`accepted`), or gives it up, before the next plan. An answer
 * settles every try of its item: one that came later than that would take away
 * what tells a newer send as this device's own, and set the notes back.
 */
export function planSends(
  writing: Writing & Settled,
  p: Progress,
  device: string,
  newId: () => string,
  {
    limit = Infinity,
    leaveOut = () => false,
    hasSettings = false,
  }: {
    limit?: number;
    leaveOut?: (key: string) => boolean;
    hasSettings?: boolean;
  } = {},
): { sends: Outgoing[]; progress: Progress; more: boolean } {
  const { docs } = writing;
  const sends: Outgoing[] = [];
  const sent = new Map(p.sent);
  const sentVersions = new Map(p.sentVersions);
  let files = 0;
  let more = false;
  const newestFirst = [...docs].sort(
    (a, b) => Date.parse(b.updated) - Date.parse(a.updated),
  );
  for (const doc of newestFirst) {
    const noted = p.files.get(doc.id);
    if (!noted && !p.sent.has(doc.id) && isUntouched(doc)) continue;
    const before = sends.length;
    for (const revision of doc.revisions ?? []) {
      const key = versionKey(doc.id, revision.id);
      const known = p.versions.get(key);
      if (leaveOut(key)) continue;
      // To be asked for first (`missing`).
      if (known?.named && !known.print && !p.clearing.has(key)) continue;
      // The server may have it otherwise, as an answer got lost.
      const isUnsure = p.sentVersions.has(key);
      const isSame = revision.name
        ? isSent(p, doc.id, revision)
        : !known?.named;
      if (isUnsure || !isSame)
        sends.push({
          unit: { kind: "version", ...versionUnit(doc.id, revision) },
          base: known?.rev ?? 0,
        });
    }
    const common = noted && !isDeleted(noted) ? noted : null;
    const known = isDeleted(noted) ? beforeDeletion(noted, [doc]) : common;
    const file = fileUnit(doc, known, device);
    const base = noted?.rev ?? 0;
    if (noted && isDeleted(noted)) file.back = noted.rev;
    const isNew =
      !leaveOut(fileKey(doc.id)) &&
      (!common || p.sent.has(doc.id) || !unchanged(file, common));
    if (isNew) sends.push({ unit: { kind: "file", file }, base });
    if (sends.length === before) continue;
    if (++files > limit) {
      sends.length = before;
      more = true;
      break;
    }
    for (const { unit } of sends.slice(before)) {
      if (unit.kind !== "version") continue;
      const key = unitKey(unit);
      const print = versionFingerprint(unit.revision);
      if (!wasSent(p, key, print))
        sentVersions.set(key, [...(sentVersions.get(key) ?? []), print]);
    }
    if (!isNew) continue;
    file.updated = writtenAt(doc, known);
    const tries = sent.get(doc.id) ?? [];
    const again = tries.find(
      (s) =>
        s.rev === base &&
        s.back === file.back &&
        s.print === fingerprint(doc.markdown) &&
        unchanged(file, { ...s, markdown: doc.markdown }),
    );
    file.sends = again?.sends ?? [...file.sends, newId()].slice(-SENDS);
    // Its number isn't known before the answer, but that it builds on this one.
    sent.set(doc.id, [
      ...tries.filter((s) => s !== again).map(withoutText),
      sentFile(file, base),
    ]);
  }
  const here = new Set(docs.map((d) => d.id));
  const versionsHere = versionKeys(docs);
  for (const [key, at] of more ? [] : p.clearing) {
    const [file, version] = readVersionKey(key);
    const known = p.versions.get(key);
    if (known?.named && here.has(file) && !versionsHere.has(key))
      sends.push({
        unit: {
          kind: "cleared",
          file,
          version,
          // Versions don't carry their sends.
          deletion: { sends: [], at, device },
        },
        base: known.rev,
      });
  }
  for (const [file, at] of more ? [] : p.deleting) {
    const noted = p.files.get(file);
    if (!noted || here.has(file)) continue;
    const deletion = { sends: noted.sends, at, device };
    sends.push({
      unit: { kind: "deleted", file, deletion },
      base: noted.rev,
      versions: [...p.versions]
        .filter(
          ([key, v]) =>
            !v.filed &&
            readVersionKey(key)[0] === file &&
            (v.named || !!v.print),
        )
        .map(([key]) => key),
    });
  }

  const { common } = listsOf(p);
  const isGone = (id: string) =>
    !here.has(id) && (p.deleting.has(id) || isDeleted(p.files.get(id)));
  const said = listHere(writing, common, {
    isGone,
    unlisted: unlisted(docs, p, common),
    newId,
  }).list;
  // With itself: a folder that is gone stays if something missing is in it.
  const { list } = joinLists(common, said, common, isGone);
  const sentLists = [...p.sentLists];
  if (!more && (sentLists.length || !sameList(list, common))) {
    const again = sentLists.find((s) => sameList(readList(s), list));
    const unit =
      again ??
      listUnit(list, [...(p.list?.unit.sends ?? []), newId()].slice(-SENDS));
    sends.push({ unit: { kind: "list", ...unit }, base: p.list?.rev ?? 0 });
    if (!again) sentLists.push(unit);
  }
  const known = readSettings(p.settings?.unit);
  const settings = settingsHere(writing, known);
  const sentSettings = [...p.sentSettings];
  if (
    hasSettings &&
    !more &&
    (sentSettings.length || !p.settings || !sameSettings(settings, known))
  ) {
    const unit = settingsUnit(settings);
    sends.push({
      unit: { kind: "settings", ...unit },
      base: p.settings?.rev ?? 0,
    });
    if (!sentSettings.some((s) => sameSettings(readSettings(s), settings)))
      sentSettings.push(unit);
  }
  if (
    !files &&
    sentLists.length === p.sentLists.length &&
    sentSettings.length === p.sentSettings.length
  )
    return { sends, progress: p, more };
  const namedHere = new Set(p.namedHere);
  for (const doc of docs)
    if (
      list.places.has(doc.id) &&
      isRenamed(doc, p.files.get(doc.id), common, list)
    )
      namedHere.add(doc.id);
  return {
    sends,
    progress: { ...p, sent, sentVersions, sentLists, sentSettings, namedHere },
    more,
  };
}
const withoutText = ({ markdown: _, ...sent }: SentFile): SentFile => sent;

/** The notes once the server took a send, as version `rev`. Not for an answer
 *  that comes after a later send of the same item (`planSends`). */
export function accepted(
  p: Progress,
  { unit, versions: told = [] }: Outgoing,
  rev: number,
): Progress {
  p = filed(p, told);
  if (unit.kind === "list") return { ...p, list: { rev, unit }, sentLists: [] };
  if (unit.kind === "settings")
    return { ...p, settings: { rev, unit }, sentSettings: [] };
  const files = new Map(p.files);
  const versions = new Map(p.versions);
  const sent = new Map(p.sent);
  const sentVersions = new Map(p.sentVersions);
  const deleting = new Map(p.deleting);
  const clearing = new Map(p.clearing);
  const clashes = new Map(p.clashes);
  const keptAt = new Map(p.keptAt);
  const key = unitKey(unit);
  if (unit.kind === "file") {
    files.set(unit.file.id, commonFile(unit.file, rev));
    sent.delete(unit.file.id);
  } else if (unit.kind === "deleted") {
    const was = files.get(unit.file);
    files.set(
      unit.file,
      isDeleted(was)
        ? { ...deletedAgain(was), rev, trashed: true }
        : deletedFile(rev, was, true),
    );
    deleting.delete(unit.file);
    clashes.delete(unit.file);
    keptAt.delete(unit.file);
  } else {
    sentVersions.delete(key);
    versions.set(key, {
      rev,
      print: unit.kind === "version" ? versionFingerprint(unit.revision) : "",
      named: unit.kind === "version" && !!unit.revision.name,
      untold: true,
    });
    if (unit.kind === "cleared" || !unit.revision.name) clearing.delete(key);
  }
  return {
    ...p,
    files,
    versions,
    sent,
    sentVersions,
    deleting,
    clearing,
    clashes,
    keptAt,
  };
}
