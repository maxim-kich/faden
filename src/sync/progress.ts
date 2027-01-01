// What a device notes about sync, apart from the writing: what it last had in
// common with the server, how far it has read, and what it is in the middle
// of. The writing and these notes can't be saved in one go, so each function
// here says when its result has to be stored.
import { DAY, KEEP_VERSIONS_DAYS, RETENTION_DAYS } from "../history";
import type { WritingDoc } from "../types";
import type { ListUnit } from "./folders";
import type { Clash } from "./files";
import { openChoices, type Choice } from "./merge";
import type { SettingsUnit } from "./settings";
import {
  fingerprint,
  type CommonFile,
  type Known,
  type SentFile,
} from "./units";

/** No writer keeps versions for longer, in days. */
const LONGEST = Math.max(...KEEP_VERSIONS_DAYS);

/** A deleted file, and what was in common of it before: each part, as any of
 *  them may have been changed here and not sent. Only fingerprints, so that no
 *  words stay behind once Trash is emptied. */
export type DeletedFile = {
  rev: number;
  deleted: true;
  /** The last sends whoever deleted it knew. */
  sends: string[];
  was?: CommonFile;
  /** Whether it went to Trash here with this deletion. If it had gone by
   *  itself before, an entry there is an older one. */
  trashed: boolean;
};
export type VersionProgress = {
  rev: number;
  /** The version's fingerprint; empty once its name was cleared, or if it came
   *  while its file wasn't here. */
  print: string;
  /** Named on the server. Only a named one is fetched again if it is missing. */
  named: boolean;
  /** The server has it, and the list of changes hasn't told of it yet: it may
   *  have come after a deletion of its file. */
  untold?: true;
  /** The server knows by now which file it belongs to. Naming it again would
   *  count towards what the account may do. */
  filed?: true;
};
/** Changes to `Progress` once the writing they belong to is stored. */
export type Expecting = {
  /** When it was worked out. */
  at: string;
  cursor: number;
  files: Map<string, CommonFile | DeletedFile>;
  versions: Map<string, VersionProgress>;
  /** Versions this batch adds: once one is there, all of it was stored. */
  proof: { file: string; version: string }[];
  /** Versions whose name was cleared here before, and which come with a new
   *  one from another device: that name stays. */
  anew: Set<string>;
  /** Versions whose name was cleared on another device. */
  cleared: Set<string>;
  /** Files it adds, with their text: once one is there, it was stored. Not
   *  those in Trash here, which the writer may have brought back instead. */
  added: Map<string, string>;
  titles: TitleGaveWay[];
  clashes: Map<string, Clash[]>;
  keptAt: Map<string, string>;
  list?: ListProgress;
  settings?: SettingsProgress;
  /** `Progress.unplaced` from then on. */
  unplaced: Set<string>;
  /** Files that got their name or place from another device. */
  namedThere: Set<string>;
};
/** A title from this device that gave way to one from another. */
export type TitleGaveWay = { file: string; gaveWay: string; stands: string };

/** The folder list, and its version number on the server. */
export type ListProgress = { rev: number; unit: ListUnit };
/** The settings, likewise. */
export type SettingsProgress = { rev: number; unit: SettingsUnit };
/** What the writer answered when other devices had deleted so many files that
 *  they are asked (`ManyDeleted`, core/sync/sending.ts). It goes for all that
 *  the list of changes has up to this place, and for nothing deleted later.
 *  `back`: those files stay, and are sent again. */
export type Answered = { upTo: number; is: "delete" | "back" };
export type Progress = {
  /** The server's number of the last change read. */
  cursor: number;
  /** Until all it goes for was read. */
  answered?: Answered;
  /** The server's own number of the backup it was last restored from, as far
   *  as this device knows (`afterRestore`). */
  restored: number;
  files: Map<string, CommonFile | DeletedFile>;
  versions: Map<string, VersionProgress>;
  /** Each file as sent, until its fate is known: the answer may get lost. The
   *  number is that of the version it builds on. */
  sent: Map<string, SentFile[]>;
  /** The fingerprints of each version as sent, likewise. */
  sentVersions: Map<string, string[]>;
  /** Files the writer deleted, not told the server yet, and when. */
  deleting: Map<string, string>;
  /** Versions whose name the writer cleared, likewise. */
  clearing: Map<string, string>;
  /** Versions whose name was cleared on any device, and when this one learned
   *  of it (`sparedVersions`). */
  cleared: Map<string, string>;
  list?: ListProgress;
  /** The list as sent, until its fate is known. */
  sentLists: ListUnit[];
  settings?: SettingsProgress;
  sentSettings: SettingsUnit[];
  /** Files from another device whose place no list has told yet. */
  unplaced: Set<string>;
  /** Files that have their name and place from this device. */
  namedHere: Set<string>;
  expecting?: Expecting;
  /** To be told to the writer. */
  titles: TitleGaveWay[];
  /** What the writer has to choose in a file, the oldest first. Only on the
   *  device where the two texts met: others have the versions. */
  clashes: Map<string, Clash[]>;
  /** When both texts of a file were kept last (`Met.keptAt`). */
  keptAt: Map<string, string>;
};
export const noProgress = (): Progress => ({
  cursor: 0,
  restored: 0,
  files: new Map(),
  versions: new Map(),
  sent: new Map(),
  sentVersions: new Map(),
  deleting: new Map(),
  clearing: new Map(),
  cleared: new Map(),
  sentLists: [],
  sentSettings: [],
  unplaced: new Set(),
  namedHere: new Set(),
  titles: [],
  clashes: new Map(),
  keptAt: new Map(),
});

/** The notes to go on with once the server says that it was restored from a
 *  backup. Its version numbers may stand for something else than before, so
 *  nothing is in common: what is here and what is there are compared by what
 *  they say and joined, as on a device that is new to the account. Nothing is
 *  deleted by it, and what was deleted since the backup comes back, with what
 *  Trash has here. */
export function afterRestore(
  p: Progress,
  restored: number,
  now: string,
): Progress {
  const deleting = new Map(p.deleting);
  for (const [id, file] of p.files)
    if (isDeleted(file) && file.trashed) deleting.set(id, now);
  const { titles, namedHere, clashes, keptAt, cleared } = p;
  return {
    ...noProgress(),
    restored,
    deleting,
    namedHere,
    titles,
    clashes,
    keptAt,
    cleared,
  };
}

/** The ids of versions that stay whole (`setSparedVersions`, history.ts): one
 *  whose name was cleared is there for 30 days from when this device learned
 *  of it, or for as long as it keeps versions (`days`). Where it was cleared,
 *  its text may still have been on the page, and on another device not any
 *  more. What proves an unfinished batch (`Expecting.proof`) stays until that
 *  is finished. To be set at the start, once the notes of a batch are stored
 *  and before its writing is, after each batch, and with `noteCleared`; not to
 *  be dropped when the writer signs out. */
export function sparedVersions(
  { cleared, expecting: e }: Progress,
  now: number,
  days: number,
): string[] {
  const since = now - Math.max(days, RETENTION_DAYS) * DAY;
  const keys = [
    ...[...cleared].filter(([, at]) => Date.parse(at) > since).map(([k]) => k),
    // Its writing may be stored already.
    ...(e?.cleared ?? []),
  ];
  return [
    ...keys.map((key) => readVersionKey(key)[1]),
    // Without it, `settle` can't tell that the writing was stored.
    ...(e?.proof ?? []).map((v) => v.version),
  ];
}

export const isDeleted = (
  file: CommonFile | DeletedFile | undefined,
): file is DeletedFile => !!file && "deleted" in file;

export const deletedFile = (
  rev: number,
  was: CommonFile | SentFile | undefined,
  trashed: boolean,
  sends = was?.sends ?? [],
): DeletedFile => ({
  rev,
  deleted: true,
  sends,
  trashed,
  ...(was && {
    was: {
      ...was,
      title: fingerprint(was.title),
      markdown: "print" in was ? was.print : fingerprint(was.markdown),
    },
  }),
});
/** What was in common of a deleted file. Its title and its text are known only
 *  if one of `files` still has them. */
export function beforeDeletion(
  { was }: DeletedFile,
  files: readonly { title: string; markdown: string }[],
): Known | null {
  if (!was) return null;
  const find = (words: string[], print: string) =>
    words.find((x) => fingerprint(x) === print);
  return {
    ...was,
    title: find(
      files.map((f) => f.title),
      was.title,
    ),
    markdown: find(
      files.map((f) => f.markdown),
      was.markdown,
    ),
  };
}

/** A deleted file that was brought back and deleted again before the server
 *  knew: what is in Trash now needn't come from what was in common. */
export const deletedAgain = ({ was: _, ...rest }: DeletedFile): DeletedFile =>
  rest;

/** The key of a file on the server. */
export const fileKey = (file: string) => JSON.stringify([file]);
/** A version's key: ids are only sure to differ within a file. */
export const versionKey = (file: string, version: string) =>
  JSON.stringify([file, version]);
export const readVersionKey = (key: string) =>
  JSON.parse(key) as [file: string, version: string];
export const versionIn = (docs: readonly WritingDoc[], key: string) => {
  const [file, version] = readVersionKey(key);
  return docs
    .find((d) => d.id === file)
    ?.revisions?.find((v) => v.id === version);
};

/** The writer deletes a file. Stored before the file leaves the writing. */
export const noteDeletion = (
  p: Progress,
  file: string,
  now: string,
): Progress => ({
  ...p,
  deleting: new Map(p.deleting).set(file, now),
});
/** The writer clears a version's name. Stored, and the version spared, before
 *  the name goes. */
export const noteCleared = (
  p: Progress,
  file: string,
  version: string,
  now: string,
): Progress => {
  const key = versionKey(file, version);
  const clearing = new Map(p.clearing).set(key, now);
  const cleared = new Map(p.cleared).set(key, now);
  const { expecting: e } = p;
  if (!e?.anew.has(key)) return { ...p, clearing, cleared };
  // Its new name came just now, and is what the writer clears.
  const anew = new Set([...e.anew].filter((x) => x !== key));
  return { ...p, clearing, cleared, expecting: { ...e, anew } };
};

/** The server was told that these versions belong to their file. */
export function filed(p: Progress, keys: readonly string[]): Progress {
  const versions = new Map(p.versions);
  for (const key of keys) {
    const noted = versions.get(key);
    if (noted) versions.set(key, { ...noted, filed: true });
  }
  return { ...p, versions };
}

/** `p` without the deletion of a file that is there (again), and the clearing
 *  of a name that is. Left over, they would count later. The deletion may have
 *  reached the server all the same, its answer lost: so the file counts as
 *  brought back and is sent again, or it would go once more. */
function withoutLeftovers(p: Progress, docs: readonly WritingDoc[]): Progress {
  const here = new Set(docs.map((d) => d.id));
  const deleting = new Map([...p.deleting].filter(([id]) => !here.has(id)));
  const clearing = new Map(
    [...p.clearing].filter(([key]) => !versionIn(docs, key)?.name),
  );
  if (deleting.size === p.deleting.size && clearing.size === p.clearing.size)
    return p;
  const files = new Map(p.files);
  const sent = new Map(p.sent);
  for (const id of p.deleting.keys()) {
    const noted = files.get(id);
    if (!deleting.has(id) && noted && !isDeleted(noted))
      files.set(id, deletedFile(noted.rev, noted, false));
    // Sent, and not known to have arrived: nothing is in common for now.
    if (!deleting.has(id) && (!noted || isDeleted(noted))) sent.delete(id);
  }
  return { ...p, files, sent, deleting, clearing };
}

/** `p` once the writing of the batch it expects is stored: `docs`. */
export function finish(p: Progress, docs: readonly WritingDoc[]): Progress {
  const { expecting: e, answered, ...rest } = p;
  if (!e) return p;
  const cursor = Math.max(p.cursor, e.cursor);
  const next: Progress = {
    ...rest,
    cursor,
    ...(answered && cursor < answered.upTo && { answered }),
    files: new Map([...p.files, ...e.files]),
    versions: new Map([...p.versions, ...e.versions]),
    sent: new Map(p.sent),
    sentVersions: new Map(p.sentVersions),
    deleting: new Map(p.deleting),
    clearing: new Map(p.clearing),
    cleared: new Map([
      ...[...p.cleared].filter(
        ([, at]) => Date.parse(e.at) - Date.parse(at) < LONGEST * DAY,
      ),
      // The writer may have cleared it here since, long after a stop.
      ...[...e.cleared]
        .filter((key) => !(p.cleared.get(key)! > e.at))
        .map((key) => [key, e.at] as const),
    ]),
    titles: [...p.titles, ...e.titles],
    clashes: new Map([...p.clashes, ...e.clashes]),
    keptAt: new Map([...p.keptAt, ...e.keptAt]),
    ...(e.list && { list: e.list, sentLists: [] }),
    ...(e.settings && { settings: e.settings, sentSettings: [] }),
    unplaced: e.unplaced,
    namedHere: new Set([...p.namedHere].filter((id) => !e.namedThere.has(id))),
  };
  for (const key of e.anew) next.clearing.delete(key);
  for (const key of e.versions.keys()) next.sentVersions.delete(key);
  const here = new Set(docs.map((d) => d.id));
  for (const [id, file] of e.files) {
    next.sent.delete(id);
    // The words in the notes go with it.
    if (isDeleted(file) && !here.has(id)) {
      next.clashes.delete(id);
      next.keptAt.delete(id);
    }
    // Told the server, or it came back.
    if (isDeleted(file) || here.has(id)) next.deleting.delete(id);
  }
  return withoutLeftovers(next, docs);
}

/**
 * The notes as they are true for the writing as stored. To be done at every
 * start and whenever a tab has taken over what is stored, before anything is
 * typed, deleted or synced; the result is stored first.
 *
 * What never happened goes. And if a batch was being saved, it is found out
 * whether its writing was stored: then it is in common, and what was written
 * since isn't taken for a clash.
 */
export function settle(p: Progress, docs: readonly WritingDoc[]): Progress {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const settled = withoutLeftovers(p, docs);
  const e = p.expecting;
  if (!e) return settled;
  if (e.proof.some((v) => versionIn(docs, versionKey(v.file, v.version))))
    return finish(settled, docs);
  // Not proven, or it changed nothing that proves it: what isn't noted is
  // fetched and done again. A new file proves only itself, and so does one
  // that went to Trash.
  const gone = [...e.files].filter(
    ([id, f]) => isDeleted(f) && f.trashed && !byId.has(id),
  );
  const added = [...e.added].filter(([id, markdown]) => {
    const doc = byId.get(id);
    return (
      doc &&
      (doc.markdown === markdown || Date.parse(doc.updated) >= Date.parse(e.at))
    );
  });
  const expecting: Expecting = {
    ...e,
    cursor: p.cursor,
    files: new Map([
      ...gone,
      ...added.map(([id]) => [id, e.files.get(id)!] as const),
    ]),
    versions: new Map(),
    anew: new Set(),
    // Where the old title still is, doing it again finds the clash again.
    titles: e.titles.filter((t) => byId.get(t.file)?.title !== t.gaveWay),
    clashes: new Map(),
    keptAt: new Map(),
    list: undefined,
    // They are joined once more. One that was changed back meanwhile on another
    // device may return: a nuisance, but no writing.
    settings: undefined,
    unplaced: new Set([
      ...p.unplaced,
      ...[...e.unplaced].filter((id) => byId.has(id)),
    ]),
    namedThere: new Set(),
  };
  return finish({ ...settled, expecting }, docs);
}

/** What the writer can still choose in a file. */
export const openClashes = (p: Progress, doc: WritingDoc): Clash[] =>
  (p.clashes.get(doc.id) ?? []).flatMap((clash) => {
    if (!clash.choices) return [clash];
    const choices = openChoices(doc.markdown, clash.choices);
    return choices.length ? [{ ...clash, choices }] : [];
  });
/** The writer chose: `left` are the choices left of `clash` (`choose`), none if
 *  it was between the whole texts. Stored after the text. */
export function noteChoice(
  p: Progress,
  doc: WritingDoc,
  clash: Clash,
  left: Choice[] = [],
): Progress {
  const isIt = (x: Clash) =>
    x.stands.version === clash.stands.version &&
    x.other.version === clash.other.version;
  const answered = (clashes: Clash[]) =>
    clashes.flatMap((x) =>
      !isIt(x) ? [x] : left.length ? [{ ...x, choices: left }] : [],
    );
  const clashes = new Map(p.clashes).set(doc.id, answered(openClashes(p, doc)));
  // A batch saved just now has the choices from before as well.
  const { expecting: e } = p;
  const next = e?.clashes.get(doc.id);
  if (!e || !next) return { ...p, clashes };
  const expected = new Map(e.clashes).set(doc.id, answered(next));
  return { ...p, clashes, expecting: { ...e, clashes: expected } };
}
