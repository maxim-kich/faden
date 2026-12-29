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
//      each the server took. It refuses one that builds on an older version
//      than it has.
//   Again from 2, until nothing came in, is missing or was sent.
// Stopping between any two steps is harmless: the same is done again.
import { derivedId } from "../id";
import type { TrashEntry } from "../core/trash";
import { allFolders } from "../treeOrder";
import type { Revision, Workspace, WritingDoc } from "../types";
import { WELCOME_TITLE, welcomeMarkdown } from "../welcome";
import {
  meet,
  meetVersion,
  newDoc,
  versionFingerprint,
  type KeptText,
} from "./files";
import {
  beforeDeletion,
  deletedFile,
  fileKey,
  isDeleted,
  readVersionKey,
  versionKey,
  type Expecting,
  type Progress,
} from "./progress";
import {
  SENDS,
  commonFile,
  fileUnit,
  unchanged,
  type CommonFile,
  type FileUnit,
  type Known,
  type VersionUnit,
} from "./units";

/** What travels. A deletion takes the place of its file on the server. */
export type Unit = Sent | Emptied;
type Sent =
  | ({ kind: "file" } & { file: FileUnit })
  | { kind: "deleted"; file: string }
  | ({ kind: "version" } & VersionUnit)
  /** The name of a version was cleared; its text may be gone by now. */
  | { kind: "cleared"; file: string; version: string };
/** The server threw away the text of a version, long after its file was
 *  deleted. It keeps the version's number and says so like any change: who
 *  still has the version, as the file came back, sends it again. */
type Emptied = { kind: "emptied"; file: string; version: string };
/** The unit's id on the server. */
export function unitKey(unit: Unit): string {
  if (unit.kind === "file") return fileKey(unit.file.id);
  if (unit.kind === "deleted") return fileKey(unit.file);
  return versionKey(
    unit.file,
    unit.kind === "version" ? unit.revision.id : unit.version,
  );
}
export type Incoming = {
  unit: Unit;
  /** Its version number. */
  rev: number;
  /** The server's number of the change; none for one asked for by its id. */
  seq?: number;
};
export type Outgoing = {
  unit: Sent;
  /** The version it builds on; 0 for none. The server takes it as the next one
   *  if it has that version, or nothing under this id. */
  base: number;
};

const versionKeys = (docs: readonly WritingDoc[]) =>
  new Set(
    docs.flatMap((d) => (d.revisions ?? []).map((v) => versionKey(d.id, v.id))),
  );

/** Files and named versions that sync knows and that are gone without the
 *  writer having deleted them, or that came while their file wasn't here: to
 *  be asked for by their keys. */
export function missing(docs: readonly WritingDoc[], p: Progress): string[] {
  const here = new Set(docs.map((d) => d.id));
  const versions = versionKeys(docs);
  return [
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
  ];
}

/** What this device and the server last had in common of a file that came in
 *  as `there` (null: its deletion): the last one this device sent that `there`
 *  goes on from, or what is noted, also from before a deletion. Nothing, if
 *  `there` was sent over a deletion by a device that never had that. */
function commonWith(
  p: Progress,
  id: string,
  there: FileUnit | null,
  here: WritingDoc | undefined,
): Known | null {
  const arrived = p.sent
    .get(id)
    ?.filter((s) => there?.sends.includes(s.common.sends.at(-1)!))
    .at(-1);
  const noted = p.files.get(id);
  const common =
    arrived?.common ??
    (isDeleted(noted)
      ? beforeDeletion(noted, [here, there].filter(isThere))
      : noted);
  if (!common) return null;
  return common.rev >= (there?.back ?? 0) ||
    there!.sends.includes(common.sends.at(-1)!)
    ? common
    : null;
}

const isThere = <T>(x: T | null | undefined): x is T => !!x;

export type BatchInput = {
  workspace: Workspace;
  progress: Progress;
  incoming: readonly Incoming[];
  /** The newest entry of a file in Trash. */
  trashed: (file: string) => WritingDoc | undefined;
  device: string;
  now: string;
  nameOf: (kept: KeptText) => string;
  /** An empty file, for when the last one goes. */
  blank: () => WritingDoc;
};
export type Batch = {
  /** To be kept in Trash first. */
  trash: TrashEntry[];
  /** The notes to store next, with what is expected. */
  progress: Progress;
  /** The writing to store then; the same object if nothing changes. */
  workspace: Workspace;
};

/** Works out a batch. The same input gives the same again. */
export function planBatch({
  workspace,
  progress: p,
  incoming,
  trashed,
  device,
  now,
  nameOf,
  blank,
}: BatchInput): Batch {
  const docs = new Map(workspace.docs.map((d) => [d.id, d]));
  const trash: TrashEntry[] = [];
  const e: Expecting = {
    at: now,
    cursor: incoming.reduce((n, i) => Math.max(n, i.seq ?? 0), p.cursor),
    files: new Map(),
    versions: new Map(),
    proof: [],
    anew: new Set(),
    added: new Map(),
    titles: [],
  };

  const takeFile = (there: FileUnit, rev: number) => {
    const { id } = there;
    const noted = p.files.get(id);
    let doc = docs.get(id);
    // Known already, unless the file is missing here.
    if (noted && rev <= noted.rev && (doc || isDeleted(noted))) return;
    if (!doc && p.deleting.has(id) && !isDeleted(noted)) {
      const common = commonWith(p, id, there, undefined);
      if (common && unchanged(there, common)) {
        // Deleted here, and nothing new there: it stays deleted.
        e.files.set(id, commonFile(there, rev));
        return;
      }
    }
    if (!doc && (p.deleting.has(id) || (isDeleted(noted) && noted.trashed))) {
      // Deleted, and changed on another device: it comes back, with what was
      // written here and never sent.
      const kept = trashed(id);
      if (kept)
        doc = {
          ...kept,
          folder: allFolders(workspace).includes(kept.folder)
            ? kept.folder
            : "",
        };
    }
    e.files.set(id, commonFile(there, rev));
    if (!doc) {
      docs.set(id, newDoc(there));
      e.added.set(id, there.markdown);
      return;
    }
    const common = commonWith(p, id, there, doc);
    const met = meet({ doc, common, there, rev, device, now, nameOf });
    docs.set(id, met.doc);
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

  const takeDeletion = (id: string, rev: number) => {
    const noted = p.files.get(id);
    if (noted && rev <= noted.rev && (docs.has(id) || isDeleted(noted))) return;
    const doc = docs.get(id);
    const trashed = !!doc || p.deleting.has(id);
    e.files.set(
      id,
      isDeleted(noted)
        ? { ...noted, rev, trashed: noted.trashed || trashed }
        : deletedFile(rev, noted, trashed),
    );
    // Changed or brought back here since, or never in common: it stays, and
    // is sent again.
    if (
      !doc ||
      !noted ||
      isDeleted(noted) ||
      !unchanged(fileUnit(doc, noted, device), noted) ||
      doc.revisions?.some((v) => v.name && !isSent(p, id, v))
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
    unit: Extract<Unit, { kind: "version" | "cleared" | "emptied" }>,
    rev: number,
  ) => {
    const key = unitKey(unit);
    const noted = p.versions.get(key);
    if (unit.kind === "emptied") {
      if (!noted || rev >= noted.rev)
        e.versions.set(key, { rev, print: "", named: false });
      return;
    }
    const doc = docs.get(unit.file);
    const versions = doc?.revisions ?? [];
    const [, id] = readVersionKey(key);
    const here = versions.find((v) => v.id === id);
    if (noted && rev <= noted.rev && (noted.named ? here && noted.print : true))
      return;
    const put = (changed: Revision[]) => {
      const ids = new Set(changed.map((v) => v.id));
      docs.set(unit.file, {
        ...doc!,
        revisions: [...versions.filter((v) => !ids.has(v.id)), ...changed].sort(
          (a, b) => Date.parse(a.at) - Date.parse(b.at),
        ),
      });
    };
    if (unit.kind === "cleared") {
      e.versions.set(key, { rev, print: "", named: false });
      // Named anew here since: it keeps its name, and is sent again.
      if (here?.name && noted?.print === versionFingerprint(here)) {
        const { name: _, description: __, ...rest } = here;
        put([rest]);
      }
      return;
    }
    // One whose file isn't here is only noted. Once the file is, maybe with an
    // earlier state of the version from Trash, it is asked for.
    const print = doc ? versionFingerprint(unit.revision) : "";
    e.versions.set(key, { rev, print, named: !!unit.revision.name });
    if (
      unit.revision.name &&
      p.clearing.has(key) &&
      versionFingerprint(unit.revision) !== noted?.print
    )
      e.anew.add(key);
    if (!doc) return;
    if (here) {
      const kept = meetVersion(
        noted?.print,
        { file: unit.file, revision: here },
        unit,
        versions,
        rev,
      ).map((v) => v.revision);
      if (kept.length > 1 || kept[0] !== here) put(kept);
    } else if (
      unit.revision.name &&
      !(p.clearing.has(key) && noted?.print === print)
    )
      put([unit.revision]);
  };

  // Files first, so that a version finds the file it came with.
  for (const { unit, rev } of incoming)
    if (unit.kind === "file") takeFile(unit.file, rev);
    else if (unit.kind === "deleted") takeDeletion(unit.file, rev);
  for (const { unit, rev } of incoming)
    if (unit.kind !== "file" && unit.kind !== "deleted") takeVersion(unit, rev);

  return {
    trash,
    progress: { ...p, expecting: e },
    workspace: withDocs(workspace, [...docs.values()], blank),
  };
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
 * What the server lacks, in the order it is to be sent: named versions first,
 * so that a text is safe there before the file that replaces it. `sendId` gives
 * each file that is sent an id of its own. `progress` is stored before anything
 * is sent.
 */
export function planSends(
  docs: readonly WritingDoc[],
  p: Progress,
  device: string,
  sendId: () => string,
): { sends: Outgoing[]; progress: Progress } {
  const versions: Outgoing[] = [];
  const files: Outgoing[] = [];
  const sent = new Map(p.sent);
  for (const doc of docs) {
    const noted = p.files.get(doc.id);
    if (!noted && isUntouched(doc)) continue;
    for (const revision of doc.revisions ?? []) {
      const key = versionKey(doc.id, revision.id);
      const known = p.versions.get(key);
      // To be asked for first (`missing`).
      if (known?.named && !known.print && !p.clearing.has(key)) continue;
      if (revision.name ? !isSent(p, doc.id, revision) : known?.named)
        versions.push({
          unit: { kind: "version", file: doc.id, revision },
          base: known?.rev ?? 0,
        });
    }
    const common = noted && !isDeleted(noted) ? noted : null;
    const file = fileUnit(
      doc,
      isDeleted(noted) ? beforeDeletion(noted, [doc]) : common,
      device,
    );
    if (common && unchanged(file, common)) continue;
    file.sends = [...file.sends, sendId()].slice(-SENDS);
    const base = noted?.rev ?? 0;
    if (noted && isDeleted(noted)) file.back = noted.rev;
    files.push({ unit: { kind: "file", file }, base });
    sent.set(doc.id, [
      ...(sent.get(doc.id) ?? []),
      { base, common: commonFile(file, base + 1) },
    ]);
  }
  const here = new Set(docs.map((d) => d.id));
  const versionsHere = versionKeys(docs);
  for (const key of p.clearing) {
    const [file, version] = readVersionKey(key);
    const known = p.versions.get(key);
    if (known?.named && here.has(file) && !versionsHere.has(key))
      versions.push({
        unit: { kind: "cleared", file, version },
        base: known.rev,
      });
  }
  const deletions = [...p.deleting].flatMap((file): Outgoing[] => {
    const noted = p.files.get(file);
    return noted && !here.has(file)
      ? [{ unit: { kind: "deleted", file }, base: noted.rev }]
      : [];
  });
  return {
    sends: [...versions, ...files, ...deletions],
    progress: files.length ? { ...p, sent } : p,
  };
}

/** The notes once the server took `send`. */
export function accepted(p: Progress, { unit, base }: Outgoing): Progress {
  const rev = base + 1;
  const files = new Map(p.files);
  const versions = new Map(p.versions);
  const sent = new Map(p.sent);
  const deleting = new Set(p.deleting);
  const clearing = new Set(p.clearing);
  const key = unitKey(unit);
  if (unit.kind === "file") {
    files.set(unit.file.id, commonFile(unit.file, rev));
    sent.delete(unit.file.id);
  } else if (unit.kind === "deleted") {
    const was = files.get(unit.file);
    files.set(
      unit.file,
      isDeleted(was)
        ? { ...was, rev, trashed: true }
        : deletedFile(rev, was, true),
    );
    deleting.delete(unit.file);
  } else {
    versions.set(key, {
      rev,
      print: unit.kind === "version" ? versionFingerprint(unit.revision) : "",
      named: unit.kind === "version" && !!unit.revision.name,
    });
    if (unit.kind === "cleared" || !unit.revision.name) clearing.delete(key);
  }
  return { ...p, files, versions, sent, deleting, clearing };
}
